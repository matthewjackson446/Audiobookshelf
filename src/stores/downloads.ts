import { defineStore } from 'pinia'
import { computed, reactive, ref } from 'vue'
import { abs } from '@/api/abs'
import { authFetch } from '@/api/client'
import type { AudioTrack, Chapter, LibraryItem } from '@/api/types'
import { pdfWorkerUrl } from '@/components/reader/pdfWorker'

const INDEX_KEY = 'shelf.downloads'
const CACHE = 'shelf-downloads'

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
}

export const downloadKey = (itemId: string, episodeId?: string | null) => (episodeId ? `${itemId}:${episodeId}` : itemId)
export const ebookKey = (itemId: string) => `${itemId}:ebook`
const fileUrl = (key: string, part: string | number) => `/offline/${encodeURIComponent(key)}/${part}`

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
  const active = reactive<Record<string, { received: number; total: number; controller: AbortController }>>({})
  const errors = reactive<Record<string, string>>({})
  const usage = ref<{ used: number; quota: number } | null>(null)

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
    active[key] = { received: 0, total: 0, controller }
    const cache = await caches.open(CACHE)
    try {
      // Ask the browser not to clear downloads when space runs low (granted silently for installed apps).
      navigator.storage?.persist?.().catch(() => {})

      const item = await abs.item(itemId)
      const episode = episodeId ? item.media.episodes?.find((e) => e.id === episodeId) : null
      const tracks: AudioTrack[] = episode ? (episode.audioTrack ? [episode.audioTrack] : []) : (item.media.tracks ?? [])
      if (!tracks.length) throw new Error('Nothing to download for this item.')
      active[key].total = tracks.reduce((t, tr) => t + (tr.metadata?.size ?? 0), 0)

      for (const track of tracks) {
        const res = await authFetch(track.contentUrl, { signal: controller.signal })
        if (!res.ok || !res.body) throw new Error(`Download failed (${res.status})`)
        const reader = res.body.getReader()
        const chunks: BlobPart[] = []
        for (;;) {
          const { done, value } = await reader.read()
          if (done) break
          chunks.push(value)
          active[key].received += value.byteLength
        }
        const type = track.mimeType || res.headers.get('content-type') || 'audio/mpeg'
        await cache.put(fileUrl(key, track.index), new Response(new Blob(chunks, { type }), { headers: { 'Content-Type': type } }))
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
        downloadedAt: Date.now()
      }
      saveIndex()
    } catch (e) {
      await Promise.all((await cache.keys()).filter((r) => new URL(r.url).pathname.startsWith(fileUrl(key, ''))).map((r) => cache.delete(r)))
      if (!controller.signal.aborted) errors[key] = e instanceof Error ? e.message : String(e)
    } finally {
      delete active[key]
      refreshUsage()
    }
  }

  /** Save a book's ebook file (and its cover) for reading offline. */
  async function downloadEbook(itemId: string) {
    const key = ebookKey(itemId)
    if (index[key] || active[key]) return
    delete errors[key]
    const controller = new AbortController()
    active[key] = { received: 0, total: 0, controller }
    const cache = await caches.open(CACHE)
    try {
      navigator.storage?.persist?.().catch(() => {})
      const item = await abs.item(itemId)
      const file = item.media.ebookFile
      if (!file) throw new Error('This book has no ebook.')
      active[key].total = file.metadata.size ?? 0
      const res = await authFetch(`/api/items/${itemId}/ebook`, { signal: controller.signal })
      if (!res.ok) throw new Error(`Download failed (${res.status})`)
      const blob = await res.blob()
      active[key].received = blob.size
      await cache.put(fileUrl(key, 'ebook'), new Response(blob, { headers: { 'Content-Type': res.headers.get('content-type') || 'application/octet-stream' } }))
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
        bytes: blob.size,
        downloadedAt: Date.now()
      }
      saveIndex()
    } catch (e) {
      await Promise.all([cache.delete(fileUrl(key, 'ebook')), cache.delete(fileUrl(key, 'cover'))])
      if (!controller.signal.aborted) errors[key] = e instanceof Error ? e.message : String(e)
    } finally {
      delete active[key]
      refreshUsage()
    }
  }

  /** A downloaded ebook's bytes, or null. */
  async function ebookData(itemId: string) {
    const res = await (await caches.open(CACHE)).match(fileUrl(ebookKey(itemId), 'ebook'))
    return res ? res.arrayBuffer() : null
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
    const cache = await caches.open(CACHE)
    await Promise.all([...d.tracks.map((t) => cache.delete(fileUrl(key, t.index))), cache.delete(fileUrl(key, 'cover')), cache.delete(fileUrl(key, 'ebook'))])
    delete index[key]
    saveIndex()
    refreshUsage()
  }

  /** An object URL for a downloaded file (track index or 'cover'), or null. Caller revokes it. */
  async function fileObjectUrl(key: string, part: number | 'cover') {
    const res = await (await caches.open(CACHE)).match(fileUrl(key, part))
    return res ? URL.createObjectURL(await res.blob()) : null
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
    refreshUsage
  }
})
