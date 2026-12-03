import { defineStore } from 'pinia'
import { reactive, watch } from 'vue'
import { abs } from '@/api/abs'
import { isNetworkError } from '@/api/client'
import { online } from '@/lib/network'
import { useAuth } from './auth'

const KEY = 'shelf.pendingProgress'

export interface PendingProgress {
  itemId: string
  episodeId: string | null
  currentTime: number
  duration: number
  isFinished: boolean
  lastUpdate: number
}

const keyOf = (itemId: string, episodeId?: string | null) => (episodeId ? `${itemId}:${episodeId}` : itemId)

/**
 * Progress made while the server couldn't be reached (offline downloads, failed syncs).
 * Uploaded when back online, unless the server already has something newer.
 */
export const usePendingProgress = defineStore('pendingProgress', () => {
  const pending = reactive<Record<string, PendingProgress>>(JSON.parse(localStorage.getItem(KEY) ?? '{}'))
  const persist = () => localStorage.setItem(KEY, JSON.stringify(pending))
  const auth = useAuth()

  function save(p: Omit<PendingProgress, 'lastUpdate'>) {
    pending[keyOf(p.itemId, p.episodeId)] = { ...p, lastUpdate: Date.now() }
    persist()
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
            await abs.updateProgress(p.itemId, p.episodeId, p)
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

  return { pending, save, latest, flush }
})
