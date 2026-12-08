import { defineStore } from 'pinia'
import { reactive, watch } from 'vue'
import { abs } from '@/api/abs'
import { isNetworkError } from '@/api/client'
import { online } from '@/lib/network'
import { useAuth } from './auth'

const KEY = 'shelf.pendingProgress'

export interface PendingProgress {
  /** 'ebook' for a reading position; otherwise listening progress. */
  kind?: 'ebook'
  itemId: string
  episodeId: string | null
  currentTime: number
  duration: number
  isFinished: boolean
  lastUpdate: number
  ebookLocation?: string
  ebookProgress?: number
}

export interface PendingReading {
  location: string
  progress: number
  lastUpdate: number
}

const keyOf = (itemId: string, episodeId?: string | null) => (episodeId ? `${itemId}:${episodeId}` : itemId)
const readingKey = (itemId: string) => `${itemId}:ebook`

/**
 * Progress made while the server couldn't be reached (offline downloads, failed syncs).
 * Uploaded when back online, unless the server already has something newer.
 */
export const usePendingProgress = defineStore('pendingProgress', () => {
  const pending = reactive<Record<string, PendingProgress>>(JSON.parse(localStorage.getItem(KEY) ?? '{}'))
  const persist = () => localStorage.setItem(KEY, JSON.stringify(pending))
  const auth = useAuth()

  /** Keep progress for upload later. `lastUpdate` defaults to now (the Android player sends when it was made). */
  function save(p: Omit<PendingProgress, 'lastUpdate'> & { lastUpdate?: number }) {
    const key = keyOf(p.itemId, p.episodeId)
    const lastUpdate = p.lastUpdate ?? Date.now()
    if ((pending[key]?.lastUpdate ?? 0) > lastUpdate) return
    pending[key] = { ...p, lastUpdate }
    persist()
  }

  /** A reading position made offline (kept apart from listening progress on the same book). */
  function saveReading(itemId: string, location: string, progress: number) {
    pending[readingKey(itemId)] = { kind: 'ebook', itemId, episodeId: null, currentTime: 0, duration: 0, isFinished: false, ebookLocation: location, ebookProgress: progress, lastUpdate: Date.now() }
    persist()
  }

  /** The newest known reading position: saved-offline or from the server. */
  function latestReading(itemId: string): PendingReading | undefined {
    const local = pending[readingKey(itemId)]
    const server = auth.progressFor(itemId)
    if (local?.ebookLocation && (!server?.ebookLocation || local.lastUpdate > server.lastUpdate))
      return { location: local.ebookLocation, progress: local.ebookProgress ?? 0, lastUpdate: local.lastUpdate }
    return server?.ebookLocation ? { location: server.ebookLocation, progress: server.ebookProgress ?? 0, lastUpdate: server.lastUpdate } : undefined
  }

  /** The newest known progress for an item: saved-offline or from the server. */
  function latest(itemId: string, episodeId?: string | null) {
    const local = pending[keyOf(itemId, episodeId)]
    const server = auth.progressFor(itemId, episodeId)
    if (local && (!server || local.lastUpdate > server.lastUpdate)) return local
    return server ? { ...server, episodeId: server.episodeId ?? null, itemId } : undefined
  }

  let flushing = false
  async function flush() {
    if (flushing || auth.offline || !auth.isLoggedIn) return
    flushing = true
    try {
      for (const [key, p] of Object.entries(pending)) {
        const server = auth.progressFor(p.itemId, p.episodeId)
        if (!server || server.lastUpdate < p.lastUpdate) {
          try {
            if (p.kind === 'ebook') await abs.updateEbookProgress(p.itemId, p.ebookLocation ?? '', p.ebookProgress ?? 0)
            else await abs.updateProgress(p.itemId, p.episodeId, p)
          } catch (e) {
            if (isNetworkError(e)) return // still offline; try again later
          }
        }
        delete pending[key]
        persist()
      }
    } finally {
      flushing = false
    }
  }

  watch([online, () => auth.offline, () => auth.isLoggedIn], () => online.value && flush(), { immediate: true })

  return { pending, save, saveReading, latest, latestReading, flush }
})
