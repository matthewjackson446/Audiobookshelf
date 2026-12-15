import { defineStore } from 'pinia'
import { computed, ref, shallowRef } from 'vue'
import type Hls from 'hls.js'
import { abs, deviceId } from '@/api/abs'
import { isNetworkError } from '@/api/client'
import type { LibraryItem, PlaybackSession } from '@/api/types'
import { hasAudio } from '@/lib/media'
import { nativeAudio, nativeReady, playerCommand, type NativeState } from '@/lib/nativeBridge'
import { useAuth } from './auth'
import { useDownloads, type Download } from './downloads'
import { usePendingProgress } from './pendingProgress'
import { useQueue, type QueueEntry } from './queue'
import { useSettings } from './settings'

const RATE_KEY = 'shelf.playbackRate'
const VOLUME_KEY = 'shelf.volume'
const MUTED_KEY = 'shelf.muted'
const PAUSED_KEY = 'shelf.pausedAt'
const BOOST_KEY = 'shelf.boost'
/** Volume boost levels: off, +50%, +100%. */
export const BOOSTS = [1, 1.5, 2] as const

/** Seconds to go back when resuming after a pause this many seconds long, as audiobook players do. */
export function resumeRewind(pausedFor: number) {
  if (pausedFor < 10) return 0
  if (pausedFor < 5 * 60) return 3
  if (pausedFor < 60 * 60) return 10
  return 30
}

/** False on iPhone and iPad, where audio volume follows the hardware buttons and can't be set by the page. */
export const volumeAdjustable = (() => {
  const probe = new Audio()
  probe.volume = 0.5
  return probe.volume === 0.5
})()
const PLAY_METHOD_DIRECT = 0
const LOCAL_PREFIX = 'local:'

/**
 * Plays an Audiobookshelf playback session in an <audio> element.
 *
 * Direct play: the item's files are played one by one, and the "book time" is
 * track.startOffset + audio.currentTime. Transcoded sessions are one HLS stream.
 * Downloaded items play from Cache Storage. When the server can't be reached they get a
 * local session, and their progress is saved for upload later.
 * Progress is synced like the official client: first after 20 s of listening, then every 10 s.
 *
 * In the Android app the app's own player (ShelfPlayer.kt) plays instead, and owns the session, the sync and the sleep
 * timer: this store sends it commands and mirrors what it reports (applyNativeState), so the page can be closed.
 */
export const usePlayer = defineStore('player', () => {
  const auth = useAuth()
  const downloads = useDownloads()
  const pending = usePendingProgress()
  const queue = useQueue()
  const { settings } = useSettings()

  const session = shallowRef<PlaybackSession | null>(null)
  const playing = ref(false)
  /**
   * Paused by the phone (a call or a notification sound took the audio) rather than by Talevault. The system plays it
   * again when the interruption ends, so the Android app keeps itself running meanwhile.
   */
  const interrupted = ref(false)
  let pausedByShelf = false
  const loading = ref(false)
  const currentTime = ref(0)
  const rate = ref(Number(localStorage.getItem(RATE_KEY)) || 1)
  // Volume (0–1) and mute, saved per device. The sleep timer's fade-out scales the volume down without changing it.
  const savedVolume = Number(localStorage.getItem(VOLUME_KEY) ?? 1)
  const volume = ref(Number.isFinite(savedVolume) ? Math.min(1, Math.max(0, savedVolume)) : 1)
  const muted = ref(localStorage.getItem(MUTED_KEY) === '1')
  let fade = 1
  const error = ref<string | null>(null)
  /** Full-screen player open (phones always use it; desktop opens it from the bar). */
  const expanded = ref(false)
  /** Playing from a download rather than streaming. */
  const fromDownload = ref(false)
  /** Offered when a series book finishes and nothing is queued. */
  const upNext = shallowRef<LibraryItem | null>(null)

  // Sleep timer: minutes left (counted only while playing), or the end of the chapter it was set in.
  const sleep = ref<{ kind: 'time'; left: number } | { kind: 'chapter'; at: number } | null>(null)
  const sleepRemaining = ref(0)
  /** The length the sleep timer was set to, in seconds, so a shake can start it again. */
  let sleepLength = 0

  const audio = new Audio()
  /** Every pause Talevault makes goes through here, so a pause that didn't is known to be an interruption. */
  function pauseAudio() {
    if (!audio.paused) pausedByShelf = true
    audio.pause()
  }
  /** Set when headphones are unplugged during an interruption: the system's own resume is undone. */
  let stayPaused = false
  /** Every play Talevault starts goes through here, so a play that didn't is the system resuming. */
  function playAudio() {
    stayPaused = false
    if (boostGraph?.ctx.state === 'suspended') void boostGraph.ctx.resume()
    return audio.play().catch(() => {})
  }
  /** Headphones unplugged: pause, as players do, rather than carry on through the phone's speaker. */
  function unplugged() {
    if (native()) return // the app's player pauses itself
    if (!audio.paused) pauseAudio()
    else if (interrupted.value) {
      interrupted.value = false
      stayPaused = true
    }
  }
  audio.preload = 'auto'
  function applyVolume() {
    audio.volume = Math.min(1, Math.max(0, volume.value * fade))
    audio.muted = muted.value
  }
  applyVolume()

  // Volume boost, per book: the audio goes through Web Audio with a gain and a limiter, so loud parts don't clip.
  // The graph is only built once a boost is first chosen; after that the audio always goes through it.
  const boost = ref(1)
  let boostGraph: { ctx: AudioContext; gain: GainNode } | null = null
  const boosts = (): Record<string, number> => {
    try {
      return JSON.parse(localStorage.getItem(BOOST_KEY) ?? '{}')
    } catch {
      return {}
    }
  }
  function applyBoost() {
    if (boost.value === 1 && !boostGraph) return
    if (!boostGraph) {
      try {
        const ctx = new AudioContext()
        const gain = ctx.createGain()
        const limiter = ctx.createDynamicsCompressor()
        limiter.threshold.value = -2
        limiter.knee.value = 0
        limiter.ratio.value = 20
        limiter.attack.value = 0.003
        limiter.release.value = 0.25
        ctx.createMediaElementSource(audio).connect(gain).connect(limiter).connect(ctx.destination)
        boostGraph = { ctx, gain }
      } catch (e) {
        console.warn('Volume boost is not available', e)
        boost.value = 1
        return
      }
    }
    boostGraph.gain.gain.value = boost.value
    if (boostGraph.ctx.state === 'suspended' && !audio.paused) void boostGraph.ctx.resume()
  }
  function setBoost(level: number) {
    const s = session.value
    if (!s) return
    boost.value = level
    const all = boosts()
    if (level === 1) delete all[s.libraryItemId]
    else all[s.libraryItemId] = level
    localStorage.setItem(BOOST_KEY, JSON.stringify(all))
    if (native()) return void command('boost', { level })
    applyBoost()
  }

  let hls: Hls | null = null
  let trackIndex = 0
  let isHls = false
  let pendingSeek: number | null = null
  let objectUrl: string | null = null
  let download: Download | null = null

  let tick: number | undefined
  let lastTick = 0
  let listenedSinceSync = 0
  let lastSyncTime = 0

  const duration = computed(() => session.value?.duration ?? 0)
  const chapters = computed(() => session.value?.chapters ?? [])
  const currentChapter = computed(() => chapters.value.find((c) => currentTime.value >= c.start && currentTime.value < c.end) ?? null)
  const isLocalSession = computed(() => !!session.value?.id.startsWith(LOCAL_PREFIX))
  const track = () => session.value?.audioTracks[trackIndex]
  const sessionKey = () => (session.value ? `${session.value.libraryItemId}:${session.value.episodeId ?? ''}` : '')
  /** The app's own player is playing (Android). */
  const native = () => nativeAudio.available
  const command = (action: string, args?: Record<string, unknown>) =>
    playerCommand(action, args).catch((e) => {
      error.value = String(e)
    })

  /** Where to resume from after a pause: a little earlier, but not before the start of the chapter. */
  function rewound(time: number) {
    let paused: { key: string; at: number } | null = null
    try {
      paused = JSON.parse(localStorage.getItem(PAUSED_KEY) ?? 'null')
    } catch {
      /* ignore */
    }
    if (!settings.rewindOnResume || !paused || paused.key !== sessionKey()) return time
    localStorage.removeItem(PAUSED_KEY)
    const back = resumeRewind((Date.now() - paused.at) / 1000)
    if (!back) return time
    const chapterStart = chapters.value.find((c) => time >= c.start && time < c.end)?.start ?? 0
    return Math.max(time - back, Math.min(chapterStart, time), 0)
  }

  function bookTime() {
    if (!session.value) return 0
    if (native()) return currentTime.value
    return isHls ? audio.currentTime : (track()?.startOffset ?? 0) + audio.currentTime
  }

  /** Where a track's audio comes from: the download, or the server's session URL. */
  async function trackSrc(index: number) {
    const s = session.value!
    const t = s.audioTracks[index]
    if (download) {
      if (objectUrl) URL.revokeObjectURL(objectUrl)
      objectUrl = await downloads.fileObjectUrl(download.key, t.index)
      if (objectUrl) return objectUrl
    }
    return t.contentUrl.startsWith('/hls') ? t.contentUrl : `/public/session/${s.id}/track/${t.index}`
  }

  async function loadTrackAt(time: number, autoplay: boolean) {
    const s = session.value!
    const idx = s.audioTracks.findIndex((t) => time >= t.startOffset && time < t.startOffset + t.duration)
    trackIndex = idx >= 0 ? idx : 0
    pendingSeek = Math.max(0, time - s.audioTracks[trackIndex].startOffset)
    audio.src = await trackSrc(trackIndex)
    audio.load()
    if (autoplay) playAudio()
  }

  // hls.js is only needed for transcoded sessions, so it is loaded on demand.
  async function loadHls(time: number, autoplay: boolean) {
    const url = session.value!.audioTracks[0].contentUrl
    const { default: Hls } = await import('hls.js')
    if (!Hls.isSupported()) {
      audio.src = url
      pendingSeek = time
      if (autoplay) playAudio()
      return
    }
    hls = new Hls({
      startPosition: time,
      xhrSetup: (xhr) => {
        if (auth.token) xhr.setRequestHeader('Authorization', `Bearer ${auth.token}`)
      }
    })
    hls.attachMedia(audio)
    hls.on(Hls.Events.MEDIA_ATTACHED, () => hls?.loadSource(url))
    hls.on(Hls.Events.MANIFEST_PARSED, () => {
      if (autoplay) playAudio()
    })
  }

  /** A session built from a download, for when the server can't be reached. */
  function localSession(d: Download): PlaybackSession {
    const saved = pending.latest(d.itemId, d.episodeId)
    const startAt = saved && !saved.isFinished ? saved.currentTime : 0
    return {
      id: LOCAL_PREFIX + d.key,
      libraryItemId: d.itemId,
      episodeId: d.episodeId,
      displayTitle: d.title,
      displayAuthor: d.author,
      duration: d.duration,
      currentTime: startAt,
      playMethod: PLAY_METHOD_DIRECT,
      audioTracks: d.tracks,
      chapters: d.chapters,
      libraryItem: d.item
    }
  }

  async function play(itemId: string, episodeId?: string | null, startAt?: number) {
    episodeId ??= null
    if (session.value?.libraryItemId === itemId && (session.value.episodeId ?? null) === episodeId) {
      if (startAt !== undefined) seek(startAt)
      else toggle()
      return
    }
    await stop()
    loading.value = true
    error.value = null
    upNext.value = null
    queue.drop(itemId, episodeId)
    const nativePlay = await nativeReady
    download = downloads.get(itemId, episodeId) ?? null
    // The app's player plays only its own downloads; an older one in Cache Storage streams until it's moved over.
    if (nativePlay && !download?.native) download = null
    try {
      let s: PlaybackSession
      try {
        s = await abs.play(itemId, episodeId, nativePlay)
      } catch (e) {
        if (!download || !isNetworkError(e)) throw e
        s = localSession(download)
      }
      session.value = s
      fromDownload.value = !!download
      // A download is always played directly; otherwise follow the server's choice.
      isHls = !download && s.playMethod !== PLAY_METHOD_DIRECT
      boost.value = boosts()[itemId] ?? 1
      applyBoost()
      const start = startAt ?? rewound(s.currentTime)
      currentTime.value = start
      lastSyncTime = 0
      listenedSinceSync = 0
      if (nativePlay) {
        const cover = abs.coverUrl(s.libraryItem, 512)
        await playerCommand('load', {
          server: location.origin,
          token: auth.token,
          deviceId: deviceId(),
          session: s,
          download: download?.key ?? null,
          cover: cover ? new URL(cover, location.href).href : null,
          startAt: start,
          play: true,
          rate: rate.value,
          boost: boost.value,
          settings: nativeSettings()
        })
        return
      }
      if (isHls) await loadHls(start, true)
      else await loadTrackAt(start, true)
      setMediaSession()
    } catch (e) {
      error.value = isNetworkError(e) ? "Can't reach the server. Download this to listen offline." : e instanceof Error ? e.message : String(e)
      session.value = null
    } finally {
      loading.value = false
    }
  }

  function playEntry(entry: QueueEntry) {
    return play(entry.itemId, entry.episodeId)
  }

  /** Replace the queue with these entries and start the first. */
  function playAll(entries: QueueEntry[]) {
    if (!entries.length) return
    queue.replace(entries.slice(1))
    return playEntry(entries[0])
  }

  function toggle() {
    if (!session.value) return
    if (native()) return void command(playing.value ? 'pause' : 'play')
    if (audio.paused) resume()
    else pauseAudio()
  }

  /** Play again after a pause, starting a little earlier if it was a long one. */
  function resume() {
    if (!session.value) return
    if (native()) return void command('play') // it goes back a little itself
    const now = bookTime()
    const from = rewound(now)
    if (from !== now) seek(from)
    playAudio()
  }

  function seek(time: number) {
    if (!session.value) return
    const t = Math.min(Math.max(0, time), duration.value - 0.5)
    currentTime.value = t
    if (native()) return void command('seek', { time: t })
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
  const skipBack = () => jump(-settings.skipBack)
  const skipForward = () => jump(settings.skipForward)

  /** Previous chapter, or the start of this one if more than 3 s in. */
  function prevChapter() {
    const ch = currentChapter.value
    if (!ch) return skipBack()
    const i = chapters.value.indexOf(ch)
    if (currentTime.value - ch.start > 3 || i === 0) seek(ch.start)
    else seek(chapters.value[i - 1].start)
  }

  function nextChapter() {
    const ch = currentChapter.value
    if (!ch) return skipForward()
    const next = chapters.value[chapters.value.indexOf(ch) + 1]
    if (next) seek(next.start)
  }

  function setSleep(minutes: number | 'chapter' | null) {
    if (native()) {
      if (minutes !== null && minutes !== 'chapter') sleepLength = minutes * 60
      return void command('sleep', minutes === 'chapter' ? { chapter: true } : { minutes })
    }
    if (minutes === null) sleep.value = null
    else if (minutes === 'chapter') {
      const ch = currentChapter.value
      sleep.value = ch ? { kind: 'chapter', at: ch.end } : null
    } else {
      sleepLength = minutes * 60
      sleep.value = { kind: 'time', left: sleepLength }
    }
    checkSleep()
  }

  /** The sleep timer is in its last minute (shown, and on Android the phone listens for a shake). */
  const sleepEnding = computed(() => !!sleep.value && sleepRemaining.value <= 60)

  /** A shake near the end: the timer starts again at its length, or 10 minutes for "end of chapter". */
  function extendSleep() {
    if (!sleep.value) return
    if (native()) return void command('extendSleep')
    sleep.value = { kind: 'time', left: sleep.value.kind === 'time' && sleepLength ? sleepLength : 10 * 60 }
    checkSleep()
  }

  function checkSleep() {
    const s = sleep.value
    if (!s) return
    // The timer only runs while playing; a chapter's remaining time is in real seconds at the current speed.
    const remaining = s.kind === 'time' ? s.left : (s.at - currentTime.value) / rate.value
    sleepRemaining.value = Math.max(0, remaining)
    // Fade out over the last 10 seconds, then pause.
    fade = Math.min(1, Math.max(0, remaining / 10))
    applyVolume()
    if (remaining <= 0.5) {
      sleep.value = null
      pauseAudio()
      fade = 1
      applyVolume()
    }
  }

  async function addBookmark(title?: string) {
    const s = session.value
    if (!s || s.episodeId) return
    const time = Math.floor(bookTime())
    if (auth.bookmarksFor(s.libraryItemId).some((b) => b.time === time)) return
    const name = title || `${currentChapter.value?.title ?? s.displayTitle} · ${new Date().toLocaleDateString()}`
    const bookmark = await abs.addBookmark(s.libraryItemId, time, name)
    // The live connection may already have delivered it, so replace rather than append.
    const others = (auth.user?.bookmarks ?? []).filter((b) => !(b.libraryItemId === bookmark.libraryItemId && b.time === bookmark.time))
    auth.setBookmarks([...others, bookmark])
  }

  async function removeBookmark(itemId: string, time: number) {
    await abs.removeBookmark(itemId, time)
    auth.setBookmarks((auth.user?.bookmarks ?? []).filter((b) => !(b.libraryItemId === itemId && b.time === time)))
  }

  /** The most recently listened, unfinished book: offered for one-tap resume when nothing is playing. */
  const resumeItem = shallowRef<LibraryItem | null>(null)
  const resumeDismissed = ref(sessionStorage.getItem('shelf.resumeDismissed'))
  async function loadResume() {
    const latest = [...(auth.user?.mediaProgress ?? [])]
      .filter((p) => !p.isFinished && p.progress > 0 && !p.episodeId)
      .sort((a, b) => b.lastUpdate - a.lastUpdate)[0]
    if (!latest || latest.libraryItemId === resumeDismissed.value) {
      resumeItem.value = null
      return
    }
    if (resumeItem.value?.id === latest.libraryItemId) return
    resumeItem.value = await abs.item(latest.libraryItemId).catch(() => downloads.get(latest.libraryItemId)?.item ?? null)
  }
  function dismissResume() {
    if (!resumeItem.value) return
    resumeDismissed.value = resumeItem.value.id
    sessionStorage.setItem('shelf.resumeDismissed', resumeItem.value.id)
    resumeItem.value = null
  }

  /** Set the volume (0–1). Turning it up also unmutes. */
  function setVolume(v: number) {
    volume.value = Math.min(1, Math.max(0, Math.round(v * 100) / 100))
    if (volume.value > 0) muted.value = false
    localStorage.setItem(VOLUME_KEY, String(volume.value))
    localStorage.setItem(MUTED_KEY, muted.value ? '1' : '0')
    applyVolume()
  }

  function toggleMute() {
    // Unmuting at zero volume would stay silent, so bring it back to a usable level.
    if (muted.value && volume.value === 0) volume.value = 0.5
    muted.value = !muted.value
    localStorage.setItem(MUTED_KEY, muted.value ? '1' : '0')
    localStorage.setItem(VOLUME_KEY, String(volume.value))
    applyVolume()
  }

  function setRate(r: number) {
    rate.value = r
    audio.playbackRate = r
    localStorage.setItem(RATE_KEY, String(r))
    if (native() && session.value) void command('rate', { rate: r })
  }

  function saveLocally(time: number, finished = false) {
    const s = session.value
    if (!s) return
    pending.save({ itemId: s.libraryItemId, episodeId: s.episodeId ?? null, currentTime: time, duration: s.duration, isFinished: finished })
  }

  function sync(force = false) {
    const s = session.value
    if (!s || native()) return // the app's player syncs
    const time = bookTime()
    if (!force && Math.abs(time - lastSyncTime) < 1) return
    const listened = Math.floor(listenedSinceSync)
    lastSyncTime = time
    listenedSinceSync -= listened
    if (isLocalSession.value) return saveLocally(time)
    abs.syncSession(s.id, time, listened).catch((e) => {
      console.warn('Progress sync failed', e)
      if (isNetworkError(e)) saveLocally(time)
    })
  }

  function startTick() {
    clearInterval(tick)
    lastTick = Date.now()
    tick = window.setInterval(() => {
      const now = Date.now()
      const played = audio.paused ? 0 : (now - lastTick) / 1000
      listenedSinceSync += played
      lastTick = now
      currentTime.value = bookTime()
      if (sleep.value?.kind === 'time') sleep.value = { kind: 'time', left: sleep.value.left - played }
      checkSleep()
      if (listenedSinceSync >= (lastSyncTime > 0 ? 10 : 20)) sync()
    }, 1000)
  }

  async function stop() {
    const s = session.value
    if (native()) {
      // The app's player closes the session (and keeps its progress if the server can't be reached).
      session.value = null
      playing.value = false
      sleep.value = null
      expanded.value = false
      fromDownload.value = false
      download = null
      if (s) await command('stop')
      return
    }
    clearInterval(tick)
    sleep.value = null
    fade = 1
    applyVolume()
    expanded.value = false
    pauseAudio()
    hls?.destroy()
    hls = null
    audio.removeAttribute('src')
    audio.load()
    if (objectUrl) URL.revokeObjectURL(objectUrl)
    objectUrl = null
    download = null
    fromDownload.value = false
    playing.value = false
    if (s) {
      const listened = Math.floor(listenedSinceSync)
      session.value = null
      if (!s.id.startsWith(LOCAL_PREFIX)) {
        await abs.closeSession(s.id, listened > 0 ? { currentTime: currentTime.value, timeListened: listened } : undefined).catch(() => {})
      }
    }
    if ('mediaSession' in navigator) navigator.mediaSession.metadata = null
  }

  /** The book or episode reached its end: mark it finished, then continue with the queue or the series. */
  async function finished() {
    const s = session.value
    if (!s) return
    currentTime.value = s.duration
    sync(true)
    if (isLocalSession.value) saveLocally(s.duration, true)
    else abs.markFinished(s.libraryItemId, true, s.episodeId).catch(() => saveLocally(s.duration, true))

    if (settings.autoplayQueue && queue.items.length) {
      await playEntry(queue.shift())
      return
    }
    if (s.episodeId || settings.seriesNext === 'off' || isLocalSession.value) return
    const next = await nextInSeries(s.libraryItem).catch(() => null)
    if (!next) return
    if (settings.seriesNext === 'play') await play(next.id)
    else upNext.value = next
  }

  async function nextInSeries(item: LibraryItem) {
    const series = item.media.metadata.series?.[0]
    if (!series) return null
    const books = (await abs.seriesBooks(item.libraryId, series.id)).results
    const i = books.findIndex((b) => b.id === item.id)
    if (i < 0) return null
    // The very next book, even if it was finished before: listening to a series again, every later book is still
    // marked finished from the first time, and skipping those jumped to the end of the series.
    return books.slice(i + 1).find((b) => hasAudio(b)) ?? null
  }

  /** Settings the app's player uses itself (it saves them, for when it runs with the page closed). */
  function nativeSettings() {
    return {
      skipBack: settings.skipBack,
      skipForward: settings.skipForward,
      rewindOnResume: settings.rewindOnResume,
      shakeToExtend: settings.shakeToExtend,
      skipSilence: settings.skipSilence
    }
  }

  let nativeEnded = false
  let adopting = false
  /** What the app's player reports: a change, or every second while playing. */
  function applyNativeState(st: NativeState) {
    if (!native()) return
    const s = session.value
    if (!st.loaded) {
      if (st.released && s) {
        // Keep the book up: its play button asks the app's player to start it again (ShelfPlayer.play).
        playing.value = false
        loading.value = false
        sleep.value = null
        return
      }
      if (st.error && loading.value) error.value = st.error
      // Stopped from the notification, or the app's player was shut down: nothing is playing any more.
      if (s && !loading.value) {
        session.value = null
        playing.value = false
        sleep.value = null
        expanded.value = false
      }
      return
    }
    if (!s || s.id !== st.sessionId) {
      // Playing something this page didn't start (resumed from headphones with the app closed): pick it up.
      if (!loading.value) void adoptNative()
      return
    }
    const wasPlaying = playing.value
    playing.value = !!st.playing
    if (wasPlaying && !playing.value) localStorage.setItem(PAUSED_KEY, JSON.stringify({ key: sessionKey(), at: Date.now() }))
    currentTime.value = st.time ?? currentTime.value
    loading.value = !!st.buffering && !!st.playing
    error.value = st.error ?? null
    if (st.rate && st.rate !== rate.value) {
      rate.value = st.rate
      localStorage.setItem(RATE_KEY, String(st.rate))
    }
    boost.value = st.boost ?? boost.value
    interrupted.value = false
    if (st.sleep == null) sleep.value = null
    else {
      sleep.value = st.sleepChapter ? { kind: 'chapter', at: currentChapter.value?.end ?? duration.value } : { kind: 'time', left: st.sleep }
      sleepRemaining.value = Math.max(0, st.sleep)
    }
    if (st.ended && !nativeEnded) void finished()
    nativeEnded = !!st.ended
  }

  /** Take over what the app's player has loaded: when the page opens while it plays, or it started on its own. */
  async function adoptNative() {
    if (adopting || !(await nativeReady)) return
    adopting = true
    try {
      const r = await playerCommand<{ state: NativeState; session?: PlaybackSession }>('state')
      const st = r.state
      if (!st.loaded || !st.itemId || session.value?.id === st.sessionId) return
      const d = downloads.get(st.itemId, st.episodeId)
      const s = r.session ?? (d ? { ...localSession(d), id: st.sessionId! } : null)
      if (!s) return
      session.value = s
      fromDownload.value = !!d?.native
      nativeEnded = !!st.ended
      applyNativeState(st)
    } catch (e) {
      console.warn('Could not read the app player', e)
    } finally {
      adopting = false
    }
  }

  function playUpNext() {
    const next = upNext.value
    upNext.value = null
    if (next) return play(next.id)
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
    if (stayPaused) {
      stayPaused = false
      pauseAudio()
      return
    }
    playing.value = true
    interrupted.value = false
    startTick()
  })
  audio.addEventListener('pause', () => {
    if (session.value && !audio.ended) localStorage.setItem(PAUSED_KEY, JSON.stringify({ key: sessionKey(), at: Date.now() }))
    playing.value = false
    interrupted.value = !pausedByShelf && !audio.ended && !!session.value
    pausedByShelf = false
    clearInterval(tick)
    sync(true)
  })
  audio.addEventListener('waiting', () => (loading.value = true))
  audio.addEventListener('playing', () => (loading.value = false))
  audio.addEventListener('ratechange', () => {
    if (audio.playbackRate !== rate.value) audio.playbackRate = rate.value
  })
  audio.addEventListener('ended', async () => {
    const s = session.value
    if (!s) return
    if (!isHls && trackIndex < s.audioTracks.length - 1) {
      trackIndex++
      pendingSeek = 0
      audio.src = await trackSrc(trackIndex)
      playAudio()
    } else {
      finished()
    }
  })
  audio.addEventListener('error', () => {
    if (session.value && audio.getAttribute('src')) error.value = 'The audio could not be played.'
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
    ms.setActionHandler('play', resume)
    ms.setActionHandler('pause', pauseAudio)
    ms.setActionHandler('seekbackward', skipBack)
    ms.setActionHandler('seekforward', skipForward)
    ms.setActionHandler('previoustrack', skipBack)
    ms.setActionHandler('nexttrack', skipForward)
    ms.setActionHandler('seekto', (d) => d.seekTime != null && seek(d.seekTime))
  }

  return {
    session,
    playing,
    interrupted,
    unplugged,
    loading,
    currentTime,
    duration,
    rate,
    volume,
    muted,
    error,
    expanded,
    fromDownload,
    isLocalSession,
    upNext,
    chapters,
    currentChapter,
    sleep,
    sleepRemaining,
    sleepEnding,
    extendSleep,
    boost,
    setBoost,
    applyNativeState,
    adoptNative,
    nativeSettings,
    resumeItem,
    play,
    playEntry,
    playAll,
    toggle,
    seek,
    jump,
    skipBack,
    skipForward,
    prevChapter,
    nextChapter,
    setRate,
    setVolume,
    toggleMute,
    setSleep,
    addBookmark,
    removeBookmark,
    loadResume,
    dismissResume,
    playUpNext,
    stop
  }
})
