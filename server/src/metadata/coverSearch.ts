// TaleVault Server: an Audiobookshelf-compatible server.
// Ported from Audiobookshelf's CoverSearchManager and SocketAuthority.handleCoverSearch/handleCancelCoverSearch
// (https://github.com/advplyr/audiobookshelf), GPL-3.0.
import type { Socket } from 'socket.io'
import type { Ctx } from '../context.js'
import type { User } from '../models/user.js'
import { bookFinder, podcastFinder } from './abs.js'

const PROVIDER_TIMEOUT = 10000

class SearchAborted extends Error {
  name = 'AbortError'
}

/** Cover URLs from search results: strings, `covers` lists and `cover`s, without duplicates. */
function extractCovers(results: unknown): string[] {
  const covers: string[] = []
  if (!Array.isArray(results)) return covers
  for (const r of results) {
    if (typeof r === 'string') covers.push(r)
    if (Array.isArray(r?.covers)) covers.push(...r.covers)
    if (r?.cover) covers.push(r.cover)
  }
  return [...new Set(covers)]
}

/** Runs fn, rejecting after `timeout` ms or when the search is cancelled. */
function withTimeout<T>(fn: () => Promise<T>, timeout: number, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(new SearchAborted('Search cancelled'))
    const onAbort = () => {
      clearTimeout(timer)
      reject(new SearchAborted('Search cancelled'))
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      reject(Object.assign(new Error('Provider timeout'), { name: 'TimeoutError' }))
    }, timeout)
    signal.addEventListener('abort', onAbort, { once: true })
    fn().then(
      (v) => {
        clearTimeout(timer)
        signal.removeEventListener('abort', onAbort)
        resolve(v)
      },
      (e) => {
        clearTimeout(timer)
        signal.removeEventListener('abort', onAbort)
        reject(e)
      }
    )
  })
}

interface Callbacks {
  onResult(r: { provider: string; covers: string[]; total: number }): void
  onComplete(): void
  onError(provider: string, message: string): void
}

/** Streams cover results to a socket as each provider answers (the web client's cover picker). */
export class CoverSearchManager {
  private readonly active = new Map<string, AbortController>()

  constructor(private readonly ctx: Ctx) {}

  async startSearch(requestId: string, params: { title: string; author?: string; provider?: string; podcast?: boolean }, cb: Callbacks) {
    if (this.active.has(requestId)) {
      this.ctx.log.warn(`[CoverSearchManager] Search with requestId ${requestId} already exists`)
      return
    }
    const controller = new AbortController()
    this.active.set(requestId, controller)
    try {
      if (params.podcast) await this.searchPodcastCovers(params.title, controller.signal, cb)
      else await this.searchBookCovers(params.provider, params.title, params.author, controller.signal, cb)
      if (!controller.signal.aborted) cb.onComplete()
    } finally {
      this.active.delete(requestId)
    }
  }

  cancelSearch(requestId: string): boolean {
    const controller = this.active.get(requestId)
    if (!controller) return false
    controller.abort()
    this.active.delete(requestId)
    return true
  }

  cancelAll() {
    for (const c of this.active.values()) c.abort()
    this.active.clear()
  }

  private async searchPodcastCovers(title: string, signal: AbortSignal, cb: Callbacks) {
    try {
      const results = await withTimeout(() => podcastFinder.findCovers(title), PROVIDER_TIMEOUT, signal)
      if (signal.aborted) return
      const covers = extractCovers(results)
      if (covers.length) cb.onResult({ provider: 'itunes', covers, total: covers.length })
    } catch (err) {
      if ((err as Error).name !== 'AbortError') cb.onError('itunes', (err as Error).message)
    }
  }

  private async searchBookCovers(provider: string | undefined, title: string, author: string | undefined, signal: AbortSignal, cb: Callbacks) {
    const providers = provider === 'all' ? [...bookFinder.providers] : provider === 'best' ? ['google', 'fantlab', 'audible'] : [provider as string]
    await Promise.allSettled(
      providers.map(async (name) => {
        if (signal.aborted) return
        try {
          const results = await withTimeout(() => bookFinder.search(null, name, title, author || ''), PROVIDER_TIMEOUT, signal)
          if (signal.aborted) return
          const covers = extractCovers(results)
          if (covers.length) cb.onResult({ provider: name, covers, total: covers.length })
        } catch (err) {
          if ((err as Error).name !== 'AbortError') cb.onError(name, (err as Error).message)
        }
      })
    )
  }

  /** SocketAuthority.handleCoverSearch */
  handleSocketSearch(socket: Socket, user: User | undefined, payload: unknown) {
    const p = (payload ?? {}) as { requestId?: string; title?: string; author?: string; provider?: string; podcast?: boolean }
    if (!user) {
      this.ctx.log.error('[SocketAuthority] Unauthorized cover search request')
      socket.emit('cover_search_error', { requestId: p.requestId, error: 'Unauthorized' })
      return
    }
    const { requestId, title, author, provider, podcast } = p
    if (!requestId || !title) {
      socket.emit('cover_search_error', { requestId, error: 'Invalid request parameters' })
      return
    }
    this.startSearch(
      requestId,
      { title, author, provider, podcast },
      {
        onResult: (r) => socket.emit('cover_search_result', { requestId, provider: r.provider, covers: r.covers, total: r.total }),
        onComplete: () => socket.emit('cover_search_complete', { requestId }),
        onError: (provider, error) => socket.emit('cover_search_provider_error', { requestId, provider, error })
      }
    ).catch((err) => socket.emit('cover_search_error', { requestId, error: (err as Error).message }))
  }

  /** SocketAuthority.handleCancelCoverSearch */
  handleSocketCancel(socket: Socket, user: User | undefined, requestId: unknown) {
    if (!user) return
    if (this.cancelSearch(String(requestId))) socket.emit('cover_search_cancelled', { requestId })
  }
}
