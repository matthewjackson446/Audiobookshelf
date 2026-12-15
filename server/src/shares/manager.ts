// TaleVault Server: an Audiobookshelf-compatible server.
// Ported from Audiobookshelf's ShareManager and MediaItemShare model (https://github.com/advplyr/audiobookshelf), GPL-3.0.
// Changes: raw SQL in place of Sequelize.
import { randomUUID } from 'node:crypto'
import type { Ctx } from '../context.js'
import { fromDbDate, toDbDate } from '../db/values.js'
import type { PlaybackSession } from '../models/playbackSession.js'

interface ShareRow {
  id: string
  mediaItemId: string | null
  mediaItemType: string | null
  slug: string | null
  pash: string | null
  expiresAt: string | null
  extraData: string | null
  isDownloadable: number | null
  createdAt: string
  updatedAt: string
  userId: string | null
}

/** A share as upstream keeps it in memory (the model's toJSON): dates as Dates, the flag as given. */
export interface MediaItemShare {
  id: string
  mediaItemId: string | null
  mediaItemType: string | null
  slug: string | null
  pash?: string | null
  expiresAt: Date | null
  extraData?: unknown
  isDownloadable: unknown
  createdAt: Date
  updatedAt: Date
  userId: string | null
}

/** A share playback session: an ordinary session plus the share it plays. */
export type SharePlaybackSession = PlaybackSession & { shareSessionId: string; mediaItemShareId: string; coverAspectRatio: number | null }

export type MediaItemShareForClient = Omit<MediaItemShare, 'pash' | 'userId' | 'extraData'>

/** The model's toJSONForClient (the create response and share_open). */
export function shareToJSONForClient(s: MediaItemShare) {
  return {
    id: s.id,
    mediaItemId: s.mediaItemId,
    mediaItemType: s.mediaItemType,
    slug: s.slug,
    expiresAt: s.expiresAt,
    createdAt: s.createdAt,
    updatedAt: s.updatedAt,
    isDownloadable: s.isDownloadable
  }
}

function forClient(s: MediaItemShare): MediaItemShareForClient {
  const copy: Partial<MediaItemShare> = { ...s }
  delete copy.pash
  delete copy.userId
  delete copy.extraData
  return copy as MediaItemShareForClient
}

function shareFromRow(r: ShareRow): MediaItemShare {
  return {
    id: r.id,
    mediaItemId: r.mediaItemId,
    mediaItemType: r.mediaItemType,
    slug: r.slug,
    pash: r.pash,
    expiresAt: fromDbDate(r.expiresAt),
    extraData: r.extraData === null ? null : JSON.parse(r.extraData),
    isDownloadable: r.isDownloadable === null ? null : !!r.isDownloadable,
    createdAt: fromDbDate(r.createdAt)!,
    updatedAt: fromDbDate(r.updatedAt)!,
    userId: r.userId
  }
}

/** setTimeout for delays past 2^31-1 ms, as upstream's LongTimeout. */
class LongTimeout {
  private remaining = 0
  private timer: NodeJS.Timeout | null = null
  set(fn: () => void, timeout: number) {
    const max = 2147483647
    const tick = () => {
      if (this.remaining > 0) {
        const delay = Math.min(this.remaining, max)
        this.remaining -= delay
        this.timer = setTimeout(tick, delay)
        this.timer.unref()
        return
      }
      fn()
    }
    this.remaining = timeout
    tick()
  }
  clear() {
    if (this.timer) clearTimeout(this.timer)
  }
}

interface OpenShare {
  id: string
  mediaItemShare: MediaItemShare
  timeout?: LongTimeout
}

export class ShareManager {
  private open: OpenShare[] = []
  private sessions: SharePlaybackSession[] = []

  constructor(private readonly ctx: Ctx) {}

  /** Loads the stored shares: expired ones are removed, the rest opened (with their expiry scheduled). */
  init() {
    const rows = this.ctx.db.prepare('SELECT * FROM mediaItemShares ORDER BY rowid').all() as ShareRow[]
    for (const row of rows) {
      const share = shareFromRow(row)
      if (share.expiresAt && share.expiresAt.valueOf() < Date.now()) {
        this.ctx.log.info(`[ShareManager] Removing expired media item share "${share.id}"`)
        this.destroy(share.id)
      } else if (share.expiresAt) {
        this.schedule(share)
      } else {
        this.ctx.log.info(`[ShareManager] Loaded permanent media item share "${share.id}"`)
        this.open.push({ id: share.id, mediaItemShare: share })
      }
    }
  }

  close() {
    for (const s of this.open) s.timeout?.clear()
  }

  /** Starts again from the stored shares (after a backup is restored). */
  reload() {
    this.close()
    this.open = []
    this.sessions = []
    this.init()
  }

  findByMediaItemId(mediaItemId: string): MediaItemShareForClient | null {
    const s = this.open.find((o) => o.mediaItemShare.mediaItemId === mediaItemId)?.mediaItemShare
    return s ? forClient(s) : null
  }

  findBySlug(slug: string): MediaItemShareForClient | null {
    const s = this.open.find((o) => o.mediaItemShare.slug === slug)?.mediaItemShare
    return s ? forClient(s) : null
  }

  findPlaybackSessionBySessionId(shareSessionId: string): SharePlaybackSession | undefined {
    return this.sessions.find((s) => s.shareSessionId === shareSessionId)
  }

  addOpenSharePlaybackSession(session: SharePlaybackSession) {
    this.ctx.log.info(`[ShareManager] Adding new open share playback session "${session.displayTitle}"`)
    this.sessions.push(session)
  }

  closeSharePlaybackSession(session: SharePlaybackSession) {
    this.ctx.log.info(`[ShareManager] Closing share playback session "${session.displayTitle}"`)
    this.sessions = this.sessions.filter((s) => s.id !== session.id)
  }

  /** Drops share sessions not updated for a day. */
  closeStaleOpenShareSessions() {
    const cutoff = Date.now() - 1000 * 60 * 60 * 24
    for (const s of this.sessions.filter((x) => (x.updatedAt ?? 0) < cutoff)) this.closeSharePlaybackSession(s)
  }

  private schedule(share: MediaItemShare) {
    if (!share.expiresAt) return
    const duration = share.expiresAt.valueOf() - Date.now()
    if (duration <= 0) {
      this.ctx.log.warn(`[ShareManager] Attempted to schedule expired media item share "${share.id}"`)
      this.destroy(share.id)
      return
    }
    const timeout = new LongTimeout()
    timeout.set(() => {
      this.ctx.log.info(`[ShareManager] Removing expired media item share "${share.id}"`)
      this.removeMediaItemShare(share.id)
    }, duration)
    this.open.push({ id: share.id, mediaItemShare: share, timeout })
  }

  /** Stores a new share and opens it. */
  create(values: { slug: string; expiresAt: number | null; mediaItemId: string; mediaItemType: string; userId: string; isDownloadable: unknown }): MediaItemShare {
    const now = new Date()
    const share: MediaItemShare = {
      id: randomUUID(),
      slug: values.slug,
      expiresAt: values.expiresAt ? new Date(values.expiresAt) : null,
      mediaItemId: values.mediaItemId,
      mediaItemType: values.mediaItemType,
      userId: values.userId,
      isDownloadable: values.isDownloadable,
      createdAt: now,
      updatedAt: now
    }
    const flag = share.isDownloadable
    this.ctx.db
      .prepare(
        'INSERT INTO mediaItemShares (id, mediaItemId, mediaItemType, slug, pash, expiresAt, extraData, isDownloadable, createdAt, updatedAt, userId) VALUES (?, ?, ?, ?, NULL, ?, NULL, ?, ?, ?, ?)'
      )
      .run(share.id, share.mediaItemId, share.mediaItemType, share.slug, share.expiresAt ? toDbDate(share.expiresAt) : null, flag === undefined || flag === null ? null : flag ? 1 : 0, toDbDate(now), toDbDate(now), share.userId)
    if (share.expiresAt) this.schedule(share)
    else this.open.push({ id: share.id, mediaItemShare: share })
    this.ctx.sockets.adminEmitter('share_open', shareToJSONForClient(share))
    return share
  }

  /** Closes an open share: its timer, its sessions and its row, then tells admins. */
  removeMediaItemShare(id: string) {
    const share = this.open.find((s) => s.id === id)
    if (!share) return
    share.timeout?.clear()
    this.open = this.open.filter((s) => s.id !== id)
    this.sessions = this.sessions.filter((s) => s.mediaItemShareId !== id)
    this.destroy(id)
    this.ctx.sockets.adminEmitter('share_closed', forClient(share.mediaItemShare))
  }

  destroy(id: string) {
    this.ctx.db.prepare('DELETE FROM mediaItemShares WHERE id = ?').run(id)
  }
}
