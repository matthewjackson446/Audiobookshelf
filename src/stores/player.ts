import { defineStore } from 'pinia'
import { computed, ref, shallowRef } from 'vue'
import type Hls from 'hls.js'
import { abs } from '@/api/abs'
import type { PlaybackSession } from '@/api/types'
import { useAuth } from './auth'

const RATE_KEY = 'shelf.playbackRate'
const PLAY_METHOD_DIRECT = 0

/**
 * Plays an Audiobookshelf playback session in an <audio> element.
 *
 * Direct play: the item's files are played one by one, and the "book time" is
 * track.startOffset + audio.currentTime. Transcoded sessions are one HLS stream.
 * Progress is synced like the official client: first after 20 s of listening, then every 10 s.
 */
export const usePlayer = defineStore('player', () => {
  const session = shallowRef<PlaybackSession | null>(null)
  const playing = ref(false)
  const loading = ref(false)
  const currentTime = ref(0)
  const rate = ref(Number(localStorage.getItem(RATE_KEY)) || 1)
  const error = ref<string | null>(null)

  const audio = new Audio()
  audio.preload = 'auto'
  let hls: Hls | null = null
  let trackIndex = 0
  let isHls = false
  let pendingSeek: number | null = null

  let tick: number | undefined
  let lastTick = 0
  let listenedSinceSync = 0
  let lastSyncTime = 0

  const duration = computed(() => session.value?.duration ?? 0)
  const chapters = computed(() => session.value?.chapters ?? [])
  const currentChapter = computed(() => chapters.value.find((c) => currentTime.value >= c.start && currentTime.value < c.end) ?? null)
  const track = () => session.value?.audioTracks[trackIndex]

  function bookTime() {
    if (!session.value) return 0
    return isHls ? audio.currentTime : (track()?.startOffset ?? 0) + audio.currentTime
  }

  function trackUrl(index: number) {
    const s = session.value!
    const t = s.audioTracks[index]
    return t.contentUrl.startsWith('/hls') ? t.contentUrl : `/public/session/${s.id}/track/${t.index}`
  }

  function loadTrackAt(time: number, autoplay: boolean) {
    const s = session.value!
    const idx = s.audioTracks.findIndex((t) => time >= t.startOffset && time < t.startOffset + t.duration)
    trackIndex = idx >= 0 ? idx : 0
    pendingSeek = Math.max(0, time - s.audioTracks[trackIndex].startOffset)
    audio.src = trackUrl(trackIndex)
    audio.load()
    if (autoplay) audio.play().catch(() => {})
  }

  // hls.js is only needed for transcoded sessions, so it is loaded on demand.
  async function loadHls(time: number, autoplay: boolean) {
    const url = trackUrl(0)
    const { default: Hls } = await import('hls.js')
    if (!Hls.isSupported()) {
      audio.src = url
      pendingSeek = time
      if (autoplay) audio.play().catch(() => {})
      return
    }
    const auth = useAuth()
    hls = new Hls({
      startPosition: time,
      xhrSetup: (xhr) => {
        if (auth.token) xhr.setRequestHeader('Authorization', `Bearer ${auth.token}`)
      }
    })
    hls.attachMedia(audio)
    hls.on(Hls.Events.MEDIA_ATTACHED, () => hls?.loadSource(url))
    hls.on(Hls.Events.MANIFEST_PARSED, () => {
      if (autoplay) audio.play().catch(() => {})
    })
  }

  async function play(itemId: string, episodeId?: string | null) {
    if (session.value?.libraryItemId === itemId && (session.value.episodeId ?? null) === (episodeId ?? null)) {
      return toggle()
    }
    await stop()
    loading.value = true
    error.value = null
    try {
      const s = await abs.play(itemId, episodeId)
      session.value = s
      currentTime.value = s.currentTime
      isHls = s.playMethod !== PLAY_METHOD_DIRECT
      lastSyncTime = 0
      listenedSinceSync = 0
      if (isHls) await loadHls(s.currentTime, true)
      else loadTrackAt(s.currentTime, true)
      setMediaSession()
    } catch (e) {
      error.value = e instanceof Error ? e.message : String(e)
      session.value = null
    } finally {
      loading.value = false
    }
  }

  function toggle() {
    if (!session.value) return
    if (audio.paused) audio.play().catch(() => {})
    else audio.pause()
  }

  function seek(time: number) {
    if (!session.value) return
    const t = Math.min(Math.max(0, time), duration.value - 0.5)
    currentTime.value = t
    if (isHls) {
      audio.currentTime = t
      return
    }
    const cur = track()
    if (cur && t >= cur.startOffset && t < cur.startOffset + cur.duration) {
      // Before the track's metadata has loaded, setting currentTime is lost; apply it on load instead.
      if (audio.readyState < HTMLMediaElement.HAVE_METADATA) pendingSeek = t - cur.startOffset
      else audio.currentTime = t - cur.startOffset
    } else {
      loadTrackAt(t, !audio.paused)
    }
  }

  const jump = (seconds: number) => seek(bookTime() + seconds)

  function setRate(r: number) {
    rate.value = r
    audio.playbackRate = r
    localStorage.setItem(RATE_KEY, String(r))
  }

  function sync(force = false) {
    const s = session.value
    if (!s) return
    const time = bookTime()
    if (!force && Math.abs(time - lastSyncTime) < 1) return
    const listened = Math.floor(listenedSinceSync)
    lastSyncTime = time
    listenedSinceSync -= listened
    abs.syncSession(s.id, time, listened).catch((e) => console.warn('Progress sync failed', e))
  }

  function startTick() {
    clearInterval(tick)
    lastTick = Date.now()
    tick = window.setInterval(() => {
      const now = Date.now()
      listenedSinceSync += ((now - lastTick) / 1000) * (audio.paused ? 0 : 1)
      lastTick = now
      currentTime.value = bookTime()
      if (listenedSinceSync >= (lastSyncTime > 0 ? 10 : 20)) sync()
    }, 1000)
  }

  async function stop() {
    const s = session.value
    clearInterval(tick)
    audio.pause()
    hls?.destroy()
    hls = null
    audio.removeAttribute('src')
    audio.load()
    playing.value = false
    if (s) {
      const listened = Math.floor(listenedSinceSync)
      session.value = null
      await abs.closeSession(s.id, listened > 0 ? { currentTime: currentTime.value, timeListened: listened } : undefined).catch(() => {})
    }
    if ('mediaSession' in navigator) navigator.mediaSession.metadata = null
  }

  // <audio> events
  audio.addEventListener('loadedmetadata', () => {
    audio.playbackRate = rate.value
    if (pendingSeek !== null) {
      audio.currentTime = pendingSeek
      pendingSeek = null
    }
  })
  audio.addEventListener('play', () => {
    playing.value = true
    startTick()
  })
  audio.addEventListener('pause', () => {
    playing.value = false
    clearInterval(tick)
    sync(true)
  })
  audio.addEventListener('waiting', () => (loading.value = true))
  audio.addEventListener('playing', () => (loading.value = false))
  audio.addEventListener('ratechange', () => {
    if (audio.playbackRate !== rate.value) audio.playbackRate = rate.value
  })
  audio.addEventListener('ended', () => {
    const s = session.value
    if (!s) return
    if (!isHls && trackIndex < s.audioTracks.length - 1) {
      trackIndex++
      pendingSeek = 0
      audio.src = trackUrl(trackIndex)
      audio.play().catch(() => {})
    } else {
      currentTime.value = s.duration
      sync(true)
    }
  })
  audio.addEventListener('error', () => {
    if (session.value) error.value = 'The audio could not be played.'
  })

  // Save progress when the tab is closed.
  window.addEventListener('pagehide', () => {
    if (session.value) sync(true)
  })

  function setMediaSession() {
    if (!('mediaSession' in navigator) || !session.value) return
    const s = session.value
    const cover = abs.coverUrl(s.libraryItem, 512)
    navigator.mediaSession.metadata = new MediaMetadata({
      title: s.displayTitle,
      artist: s.displayAuthor,
      artwork: cover ? [{ src: cover, sizes: '512x512' }] : []
    })
    const ms = navigator.mediaSession
    ms.setActionHandler('play', () => audio.play())
    ms.setActionHandler('pause', () => audio.pause())
    ms.setActionHandler('seekbackward', () => jump(-10))
    ms.setActionHandler('seekforward', () => jump(30))
    ms.setActionHandler('previoustrack', () => jump(-10))
    ms.setActionHandler('nexttrack', () => jump(30))
    ms.setActionHandler('seekto', (d) => d.seekTime != null && seek(d.seekTime))
  }

  return { session, playing, loading, currentTime, duration, rate, error, chapters, currentChapter, play, toggle, seek, jump, setRate, stop }
})
