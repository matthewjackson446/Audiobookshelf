import { defineStore } from 'pinia'
import { computed, reactive, ref } from 'vue'
import { abs } from '@/api/abs'
import { authFetch } from '@/api/client'
import type { AudioTrack, Chapter, LibraryItem } from '@/api/types'
import { pdfWorkerUrl } from '@/components/reader/pdfWorker'
import { canStore, openCache } from '@/lib/insecure'
import { downloadCommand, nativeReady, type NativeDownloadEvent } from '@/lib/nativeBridge'
import { useAuth } from './auth'

const INDEX_KEY = 'shelf.downloads'
const CACHE = 'shelf-downloads'
const NEEDS_HTTPS = 'Your browser only keeps downloads when Talevault is opened at an https:// address.'

/** What's saved for one downloaded book, episode or ebook. The files themselves live in Cache Storage. */
export interface Download {
  key: string
  /** 'ebook' for a downloaded ebook (a book's audio and ebook are separate downloads). Absent on older audio downloads. */
  kind?: 'audio' | 'ebook'
  /** For ebooks: epub, pdf, … */
  ebookFormat?: string
  itemId: string
  episodeId: string | null
  title: string
  author: string
  /** The item as fetched at download time (for the cover, chapters and metadata offline). */
  item: LibraryItem
  tracks: AudioTrack[]
  chapters: Chapter[]
  duration: number
  bytes: number
  downloadedAt: number
  /** How many pieces each file was saved in (track index, 'ebook'), 1 when absent (see save()). */
  parts?: Record<string, number>
  /** The audio is in the Android app's own storage (Downloader.kt), not Cache Storage. Only the cover is cached. */
  native?: boolean
}

export const downloadKey = (itemId: string, episodeId?: string | null) => (episodeId ? `${itemId}:${episodeId}` : itemId)
export const ebookKey = (itemId: string) => `${itemId}:ebook`
const fileUrl = (key: string, part: string | number) => `/offline/${encodeURIComponent(key)}/${part}`

/**
 * Files are saved in pieces of this size, each its own Cache Storage entry. Android's WebView can't store one
 * entry much bigger than a few hundred MB (the write fails with a network error), and audiobooks are often 1 GB+.
 */
const PART_SIZE = 16 << 20
const partUrl = (url: string, i: number) => (i ? `${url}~${i}` : url)

/**
 * Save a download into Cache Storage as it arrives, in PART_SIZE pieces, counting bytes as they come in.
 * Returns how many pieces were written. Only one piece is held in memory at a time.
 */
async function save(cache: Cache, url: string, res: Response, type: string, progress: (bytes: number) => void) {
  const reader = res.body!.getReader()
  let parts = 0
  let pending: Uint8Array[] = []
  let size = 0
  const flush = async () => {
    await cache.put(partUrl(url, parts++), new Response(new Blob(pending as BlobPart[], { type }), { headers: { 'Content-Type': type } }))
    pending = []
    size = 0
  }
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    progress(value.byteLength)
    pending.push(value)
    size += value.byteLength
    if (size >= PART_SIZE) await flush()
  }
  if (size || !parts) await flush()
  return parts
}

/** A saved file as one Blob, joined from its pieces (the joined Blob refers to them rather than copying), or null. */
async function load(cache: Cache, url: string, parts = 1) {
  const blobs: Blob[] = []
  for (let i = 0; i < parts; i++) {
    const res = await cache.match(partUrl(url, i))
    if (!res) return null
    blobs.push(await res.blob())
  }
  return blobs.length === 1 ? blobs[0] : new Blob(blobs, { type: blobs[0].type })
}

/** Remove every saved file of a download. */
async function purge(cache: Cache, key: string) {
  const prefix = fileUrl(key, '')
  await Promise.all((await cache.keys()).filter((r) => new URL(r.url).pathname.startsWith(prefix)).map((r) => cache.delete(r)))
}

/** Load the reader page and the reader for this format, so they work offline later. */
async function warmReader(format: string) {
  await import('@/views/ReaderView.vue')
  if (format === 'epub') await import('@/components/reader/EpubReader.vue')
  if (format === 'pdf') {
    await import('@/components/reader/PdfReader.vue')
    await fetch(pdfWorkerUrl).catch(() => {}) // the service worker keeps a copy
  }
}

/**
 * Offline downloads. Each track is fetched with the user's token from /api/items/:id/file/:ino
 * and stored in Cache Storage under a synthetic /offline/... URL, which nothing else requests.
 */
export const useDownloads = defineStore('downloads', () => {
  const index = reactive<Record<string, Download>>(JSON.parse(localStorage.getItem(INDEX_KEY) ?? '{}'))
  /** In-flight downloads: bytes received of total. */
  const active = reactive<Record<string, { title: string; received: number; total: number; controller: AbortController }>>({})
  const errors = reactive<Record<string, string>>({})
  const usage = ref<{ used: number; quota: number } | null>(null)
  /** Native downloads waiting for their last progress event: done, cancelled or an error. */
  const nativeWaits: Record<string, (e: NativeDownloadEvent) => void> = {}

  const list = computed(() => Object.values(index).sort((a, b) => b.downloadedAt - a.downloadedAt))
  const has = (itemId: string, episodeId?: string | null) => !!index[downloadKey(itemId, episodeId)]
  const get = (itemId: string, episodeId?: string | null) => index[downloadKey(itemId, episodeId)]
  const hasEbook = (itemId: string) => !!index[ebookKey(itemId)]
  const getEbook = (itemId: string) => index[ebookKey(itemId)]

  function saveIndex() {
    localStorage.setItem(INDEX_KEY, JSON.stringify(index))
  }

  async function refreshUsage() {
    const est = await navigator.storage?.estimate?.()
    usage.value = est ? { used: est.usage ?? 0, quota: est.quota ?? 0 } : null
  }

  async function download(itemId: string, episodeId?: string | null) {
    const key = downloadKey(itemId, episodeId)
    if (index[key] || active[key]) return
    delete errors[key]
    const controller = new AbortController()
    active[key] = { title: '', received: 0, total: 0, controller }
    const cache = await openCache(CACHE)
    if (await nativeReady) return downloadNative(key, itemId, episodeId ?? null, controller, cache)
    try {
      if (!canStore) throw new Error(NEEDS_HTTPS)
      // Ask the browser not to clear downloads when space runs low (granted silently for installed apps).
      navigator.storage?.persist?.().catch(() => {})

      const item = await abs.item(itemId)
      const episode = episodeId ? item.media.episodes?.find((e) => e.id === episodeId) : null
      const tracks: AudioTrack[] = episode ? (episode.audioTrack ? [episode.audioTrack] : []) : (item.media.tracks ?? [])
      active[key].title = episode?.title ?? item.media.metadata.title
      if (!tracks.length) throw new Error('Nothing to download for this item.')
      active[key].total = tracks.reduce((t, tr) => t + (tr.metadata?.size ?? 0), 0)

      const parts: Record<string, number> = {}
      for (const track of tracks) {
        const res = await authFetch(track.contentUrl, { signal: controller.signal })
        if (!res.ok || !res.body) throw new Error(`Download failed (${res.status})`)
        const type = track.mimeType || res.headers.get('content-type') || 'audio/mpeg'
        parts[track.index] = await save(cache, fileUrl(key, track.index), res, type, (n) => (active[key].received += n))
      }

      const cover = abs.coverUrl(item, 800)
      if (cover) {
        const res = await fetch(cover).catch(() => null)
        if (res?.ok) await cache.put(fileUrl(key, 'cover'), res)
      }

      const meta = item.media.metadata
      index[key] = {
        key,
        itemId,
        episodeId: episodeId ?? null,
        title: episode?.title ?? meta.title,
        author: episode ? meta.title : (meta.authorName ?? meta.authors?.map((a) => a.name).join(', ') ?? ''),
        // Drop the bulky per-file details; keep what playback and the UI need.
        item: { ...item, media: { ...item.media, tracks: undefined, episodes: episode ? [episode] : undefined } },
        tracks: tracks.map(({ index, startOffset, duration, title, contentUrl, mimeType }) => ({ index, startOffset, duration, title, contentUrl, mimeType })),
        chapters: episode ? [] : (item.media.chapters ?? []),
        duration: tracks.reduce((t, tr) => t + tr.duration, 0),
        bytes: active[key].received,
        downloadedAt: Date.now(),
        parts
      }
      saveIndex()
    } catch (e) {
      await purge(cache, key)
      if (!controller.signal.aborted) errors[key] = e instanceof Error ? e.message : String(e)
    } finally {
      delete active[key]
      refreshUsage()
    }
  }

  /**
   * In the Android app the audio is saved by the app itself (Downloader.kt), so the player can play it with the page
   * closed. The page still keeps the cover, and the list.
   */
  async function downloadNative(key: string, itemId: string, episodeId: string | null, controller: AbortController, cache: Cache) {
    try {
      const item = await abs.item(itemId)
      const episode = episodeId ? item.media.episodes?.find((e) => e.id === episodeId) : null
      const tracks: AudioTrack[] = episode ? (episode.audioTrack ? [episode.audioTrack] : []) : (item.media.tracks ?? [])
      const meta = item.media.metadata
      const title = episode?.title ?? meta.title
      const author = episode ? meta.title : (meta.authorName ?? meta.authors?.map((a) => a.name).join(', ') ?? '')
      active[key].title = title
      if (!tracks.length) throw new Error('Nothing to download for this item.')
      active[key].total = tracks.reduce((t, tr) => t + (tr.metadata?.size ?? 0), 0)
      const chapters = episode ? [] : (item.media.chapters ?? [])
      const duration = tracks.reduce((t, tr) => t + tr.duration, 0)
      const coverUrl = abs.coverUrl(item, 800)
      if (coverUrl) {
        const res = await fetch(coverUrl).catch(() => null)
        if (res?.ok) await cache.put(fileUrl(key, 'cover'), res)
      }

      const finished = new Promise<NativeDownloadEvent>((resolve) => (nativeWaits[key] = resolve))
      controller.signal.addEventListener('abort', () => void downloadCommand('cancel', { key }).catch(() => {}))
      await downloadCommand('start', {
        key,
        server: location.origin,
        token: useAuth().token,
        tracks: tracks.map((t) => ({ index: t.index, url: new URL(t.contentUrl, location.href).href })),
        meta: {
          itemId,
          episodeId,
          title,
          author,
          cover: coverUrl ? new URL(coverUrl, location.href).href : null,
          duration,
          tracks: tracks.map((t) => ({ index: t.index, startOffset: t.startOffset, duration: t.duration })),
          chapters
        }
      })
      const end = await finished
      if (end.cancelled) return
      if (!end.done) throw new Error(end.error || 'Download failed')

      index[key] = {
        key,
        itemId,
        episodeId,
        title,
        author,
        item: { ...item, media: { ...item.media, tracks: undefined, episodes: episode ? [episode] : undefined } },
        tracks: tracks.map(({ index, startOffset, duration, title, contentUrl, mimeType }) => ({ index, startOffset, duration, title, contentUrl, mimeType })),
        chapters,
        duration,
        bytes: end.received,
        downloadedAt: Date.now(),
        native: true
      }
      saveIndex()
    } catch (e) {
      await purge(cache, key)
      void downloadCommand('delete', { key }).catch(() => {})
      if (!controller.signal.aborted) errors[key] = e instanceof Error ? e.message : String(e)
    } finally {
      delete nativeWaits[key]
      delete active[key]
      refreshUsage()
    }
  }

  /** Progress of a native download, from the app. */
  function nativeProgress(e: NativeDownloadEvent) {
    if (active[e.key]) active[e.key].received = e.received
    if (e.done || e.cancelled || e.error) nativeWaits[e.key]?.(e)
  }

  /**
   * Audio downloaded before the app played audio itself is in Cache Storage, where the app's player can't reach it.
   * Each is downloaded again into the app's storage, one at a time, and the old copy removed once the new one is
   * there. Without the server, or on mobile data, it waits for the next start.
   */
  let migrating = false
  async function migrateToNative() {
    if (migrating || !(await nativeReady)) return
    // Not over mobile data: books are often a gigabyte or more.
    const connection = (navigator as unknown as { connection?: { type?: string; saveData?: boolean } }).connection
    if (connection?.type === 'cellular' || connection?.saveData) return
    migrating = true
    try {
      const have = new Set((await downloadCommand<{ keys: string[] }>('list').catch(() => ({ keys: [] as string[] }))).keys)
      for (const d of Object.values(index)) {
        if (d.kind === 'ebook' || (d.native && have.has(d.key))) continue
        const old = { ...d }
        delete index[d.key]
        await download(old.itemId, old.episodeId)
        if (index[old.key]) {
          // The new copy is there: drop the old audio, keeping the cover (downloadNative saved a fresh one).
          if (!old.native) {
            const cache = await openCache(CACHE)
            await Promise.all(Object.keys(old.parts ?? Object.fromEntries(old.tracks.map((t) => [t.index, 1]))).flatMap((i) => {
              const url = fileUrl(old.key, i)
              return Array.from({ length: old.parts?.[i] ?? 1 }, (_, n) => cache.delete(partUrl(url, n)))
            }))
          }
          index[old.key].downloadedAt = old.downloadedAt
        } else {
          index[old.key] = old // couldn't download it now: keep the old one, playable as before
        }
        saveIndex()
      }
    } finally {
      migrating = false
      refreshUsage()
    }
  }

  /** Save a book's ebook file (and its cover) for reading offline. */
  async function downloadEbook(itemId: string) {
    const key = ebookKey(itemId)
    if (index[key] || active[key]) return
    delete errors[key]
    const controller = new AbortController()
    active[key] = { title: '', received: 0, total: 0, controller }
    const cache = await openCache(CACHE)
    try {
      if (!canStore) throw new Error(NEEDS_HTTPS)
      navigator.storage?.persist?.().catch(() => {})
      const item = await abs.item(itemId)
      const file = item.media.ebookFile
      if (!file) throw new Error('This book has no ebook.')
      active[key].title = item.media.metadata.title
      active[key].total = file.metadata.size ?? 0
      const res = await authFetch(`/api/items/${itemId}/ebook`, { signal: controller.signal })
      if (!res.ok || !res.body) throw new Error(`Download failed (${res.status})`)
      const parts = await save(cache, fileUrl(key, 'ebook'), res, res.headers.get('content-type') || 'application/octet-stream', (n) => (active[key].received += n))
      const cover = abs.coverUrl(item, 800)
      if (cover) {
        const c = await fetch(cover).catch(() => null)
        if (c?.ok) await cache.put(fileUrl(key, 'cover'), c)
      }
      // Load the reader now, so it is there offline (kept by the service worker in the installed app).
      await warmReader(file.ebookFormat)

      const meta = item.media.metadata
      index[key] = {
        key,
        kind: 'ebook',
        ebookFormat: file.ebookFormat,
        itemId,
        episodeId: null,
        title: meta.title,
        author: meta.authorName ?? meta.authors?.map((a) => a.name).join(', ') ?? '',
        item: { ...item, media: { ...item.media, tracks: undefined, episodes: undefined } },
        tracks: [],
        chapters: [],
        duration: 0,
        bytes: active[key].received,
        downloadedAt: Date.now(),
        parts: { ebook: parts }
      }
      saveIndex()
    } catch (e) {
      await purge(cache, key)
      if (!controller.signal.aborted) errors[key] = e instanceof Error ? e.message : String(e)
    } finally {
      delete active[key]
      refreshUsage()
    }
  }

  /** A downloaded ebook's bytes, or null. */
  async function ebookData(itemId: string) {
    const key = ebookKey(itemId)
    const blob = await load(await openCache(CACHE), fileUrl(key, 'ebook'), index[key]?.parts?.ebook)
    return blob ? blob.arrayBuffer() : null
  }

  function cancel(itemId: string, episodeId?: string | null) {
    active[downloadKey(itemId, episodeId)]?.controller.abort()
  }

  function cancelEbook(itemId: string) {
    active[ebookKey(itemId)]?.controller.abort()
  }

  async function remove(itemId: string, episodeId?: string | null) {
    await removeKey(downloadKey(itemId, episodeId))
  }

  async function removeEbook(itemId: string) {
    await removeKey(ebookKey(itemId))
  }

  async function removeKey(key: string) {
    const d = index[key]
    if (!d) return
    if (d.native) await downloadCommand('delete', { key }).catch(() => {})
    await purge(await openCache(CACHE), key)
    delete index[key]
    saveIndex()
    refreshUsage()
  }

  /** An object URL for a downloaded file (track index or 'cover'), or null. Caller revokes it. */
  async function fileObjectUrl(key: string, part: number | 'cover') {
    const blob = await load(await openCache(CACHE), fileUrl(key, part), index[key]?.parts?.[part])
    return blob ? URL.createObjectURL(blob) : null
  }

  refreshUsage()
  return {
    index,
    list,
    active,
    errors,
    usage,
    has,
    get,
    hasEbook,
    getEbook,
    download,
    downloadEbook,
    ebookData,
    cancel,
    cancelEbook,
    remove,
    removeEbook,
    fileObjectUrl,
    refreshUsage,
    nativeProgress,
    migrateToNative
  }
})
