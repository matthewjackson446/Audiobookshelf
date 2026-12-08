// /api/me routes. Progress, bookmarks and listening routes ported from Audiobookshelf
// (server/controllers/MeController.js), GPL-3.0.
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { loginPayload } from '../../auth/login.js'
import type { Ctx } from '../../context.js'
import { dbDateMs, toDbDate } from '../../db/values.js'
import { sendStatus } from '../../http.js'
import { UUID } from '../../images.js'
import { canAccessItem, episodeToOldJSON, itemToOldJSONMinified, loadItem, loadItems } from '../../models/media.js'
import { getMediaProgressForUser, mediaProgressById, toOldMediaProgress, type ProgressPayload } from '../../models/mediaProgress.js'
import { playbackSessions } from '../../models/playbackSession.js'
import { userToJSONForBrowser, type Bookmark, type User } from '../../models/user.js'
import { createUpdateMediaProgress } from '../../playback/progress.js'
import { listeningStats, statsForYear } from '../../queries/userStats.js'
import { parseUserAgent } from '../../vendor/abs.js'
import { qs, serialiseOpts } from './libraryContext.js'

/** Upstream's toNumber: NaN or null gives the fallback. */
export const toNumber = (v: unknown, fallback: number) => (v === null || Number.isNaN(Number(v)) ? fallback : Number(v))
const isNullOrNaN = (v: unknown) => v === null || Number.isNaN(Number(v))
const text = (reply: FastifyReply, code: number, message: string) => reply.code(code).type('text/html; charset=utf-8').send(message)

/** A page of listening sessions, as /api/me/listening-sessions and friends return them. */
export function sessionsPage<T>(all: T[], req: FastifyRequest) {
  const itemsPerPage = toNumber(qs(req, 'itemsPerPage'), 10) || 10
  const page = toNumber(qs(req, 'page'), 0)
  const start = page * itemsPerPage
  return { total: all.length, numPages: Math.ceil(all.length / itemsPerPage), page, itemsPerPage, sessions: all.slice(start, start + itemsPerPage) }
}

export async function meRoutes(app: FastifyInstance, ctx: Ctx) {
  const { db } = ctx
  const me = (u: User) => userToJSONForBrowser(db, u)
  const userUpdated = (u: User) => ctx.sockets.clientEmitter(u.id, 'user_updated', me(u))

  const saveBookmarks = (u: User) => db.prepare('UPDATE users SET bookmarks = ?, updatedAt = ? WHERE id = ?').run(JSON.stringify(u.bookmarks), toDbDate(), u.id)
  const saveExtraData = (u: User) => db.prepare('UPDATE users SET extraData = ?, updatedAt = ? WHERE id = ?').run(JSON.stringify(u.extraData), toDbDate(), u.id)
  // Upstream compares with == here, so "12" finds a bookmark at 12.
  const findBookmark = (u: User, libraryItemId: string, time: unknown) => u.bookmarks.find((b) => b.libraryItemId === libraryItemId && b.time == time)

  app.post('/authorize', async (req) => loginPayload(ctx, req.user))
  app.get('/me', async (req) => me(req.user))

  // ---------- Sign-in sessions ----------

  app.get('/me/sessions', async (req) => {
    const page = Math.max(0, toNumber(qs(req, 'page'), 0))
    const itemsPerPage = Math.max(1, toNumber(qs(req, 'itemsPerPage'), 10))
    if (req.user.type === 'guest') return { sessions: [], total: 0, numPages: 0, page, itemsPerPage }
    const refreshToken = req.cookies.refresh_token || (req.headers['x-refresh-token'] as string | undefined)
    const now = toDbDate()
    const total = db.prepare('SELECT count(*) FROM sessions WHERE userId = ? AND expiresAt > ?').pluck().get(req.user.id, now) as number
    const rows = db
      .prepare('SELECT * FROM sessions WHERE userId = ? AND expiresAt > ? ORDER BY updatedAt DESC LIMIT ? OFFSET ?')
      .all(req.user.id, now, itemsPerPage, itemsPerPage * page) as Record<string, string | null>[]
    return {
      total,
      numPages: Math.ceil(total / itemsPerPage),
      page,
      itemsPerPage,
      sessions: rows.map((s) => {
        const ua = s.userAgent ? parseUserAgent(s.userAgent) : null
        const info = ua
          ? Object.fromEntries(
              Object.entries({
                browserName: ua.browser.name,
                browserVersion: ua.browser.version,
                osName: ua.os.name,
                osVersion: ua.os.version,
                deviceType: ua.device.type,
                model: ua.device.model,
                vendor: ua.device.vendor
              }).filter(([, v]) => v)
            )
          : null
        return {
          id: s.id,
          ipAddress: s.ipAddress,
          userAgent: s.userAgent,
          deviceInfo: info && Object.keys(info).length ? info : null,
          createdAt: dbDateMs(s.createdAt),
          updatedAt: dbDateMs(s.updatedAt),
          current: !!refreshToken && (s.refreshToken === refreshToken || s.lastRefreshToken === refreshToken)
        }
      })
    }
  })

  app.delete<{ Params: { id: string } }>('/me/sessions/:id', async (req, reply) => {
    if (req.user.type === 'guest') return sendStatus(reply, 403)
    if (!UUID.test(req.params.id)) return sendStatus(reply, 400)
    const found = db.prepare('SELECT id FROM sessions WHERE id = ? AND userId = ?').get(req.params.id, req.user.id)
    if (!found) return sendStatus(reply, 404)
    db.prepare('DELETE FROM sessions WHERE id = ?').run(req.params.id)
    return sendStatus(reply, 200)
  })

  // ---------- Progress ----------

  app.get('/me/progress', async (req) => ({ mediaProgress: getMediaProgressForUser(db, req.user.id).map(toOldMediaProgress) }))

  app.get<{ Params: { id: string } }>('/me/progress/:id/remove-from-continue-listening', async (req, reply) => {
    const mp = getMediaProgressForUser(db, req.user.id).find((m) => m.id === req.params.id)
    if (!mp) return sendStatus(reply, 404)
    if (mp.hideFromContinueListening) return me(req.user)
    db.prepare('UPDATE mediaProgresses SET hideFromContinueListening = 1, updatedAt = ? WHERE id = ?').run(toDbDate(), mp.id)
    userUpdated(req.user)
    return me(req.user)
  })

  const getProgress = async (req: FastifyRequest<{ Params: { id: string; episodeId?: string } }>, reply: FastifyReply) => {
    const { id, episodeId } = req.params
    // Upstream's user.getOldMediaProgress(libraryItemId, episodeId).
    const mp = getMediaProgressForUser(db, req.user.id)
      .map(toOldMediaProgress)
      .find((m) => (episodeId ? m.libraryItemId === id && m.episodeId === episodeId : m.libraryItemId === id))
    if (!mp) return sendStatus(reply, 404)
    return mp
  }
  app.get('/me/progress/:id', getProgress)
  app.get('/me/progress/:id/:episodeId', getProgress)

  app.patch('/me/progress/batch/update', async (req, reply) => {
    const payloads = req.body as ProgressPayload[] | undefined
    if (!Array.isArray(payloads) || !payloads.length) return text(reply, 400, 'Missing request payload')
    let updated = false
    for (const p of payloads) {
      const r = createUpdateMediaProgress(db, req.user, p ?? {})
      if ('error' in r) req.log.warn(`batchUpdateMediaProgress: ${r.error}`)
      else updated = true
    }
    if (updated) userUpdated(req.user)
    return sendStatus(reply, 200)
  })

  const patchProgress = async (req: FastifyRequest<{ Params: { libraryItemId: string; episodeId?: string } }>, reply: FastifyReply) => {
    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as ProgressPayload
    const r = createUpdateMediaProgress(db, req.user, { ...body, libraryItemId: req.params.libraryItemId, episodeId: req.params.episodeId })
    if ('error' in r) return text(reply, r.statusCode || 400, r.error)
    userUpdated(req.user)
    return sendStatus(reply, 200)
  }
  app.patch('/me/progress/:libraryItemId', patchProgress)
  app.patch('/me/progress/:libraryItemId/:episodeId', patchProgress)

  app.delete<{ Params: { id: string } }>('/me/progress/:id', async (req, reply) => {
    const mp = mediaProgressById(db, req.params.id)
    if (!mp || mp.userId !== req.user.id) return sendStatus(reply, 404)
    db.prepare('DELETE FROM mediaProgresses WHERE id = ?').run(mp.id)
    userUpdated(req.user)
    return sendStatus(reply, 200)
  })

  app.get('/me/items-in-progress', async (req) => {
    const limitQ = qs(req, 'limit')
    const limit = !Number.isNaN(Number(limitQ)) ? Number(limitQ) || 25 : 25
    const inProgress = getMediaProgressForUser(db, req.user.id)
      .filter((mp) => !mp.isFinished && ((mp.currentTime ?? 0) > 0 || (mp.ebookProgress ?? 0) > 0))
      .map(toOldMediaProgress)
    const ids = [...new Set(inProgress.map((mp) => mp.libraryItemId).filter((id): id is string => !!id))]
    const items = new Map(loadItems(db, ids, { episodes: true }).map((i) => [i.row.id, i]))
    const o = serialiseOpts(ctx)
    const out: (Record<string, unknown> & { progressLastUpdate: number | null })[] = []
    for (const mp of inProgress) {
      const item = mp.libraryItemId ? items.get(mp.libraryItemId) : undefined
      if (!item || !canAccessItem(req.user, item)) continue
      if (mp.episodeId && item.media.kind === 'podcast') {
        const ep = item.media.episodes?.find((e) => e.id === mp.episodeId)
        if (ep) out.push({ ...itemToOldJSONMinified(item, o), recentEpisode: episodeToOldJSON(ep, item.row.id), progressLastUpdate: mp.lastUpdate })
      } else if (!mp.episodeId) {
        out.push({ ...itemToOldJSONMinified(item, o), progressLastUpdate: mp.lastUpdate })
      }
    }
    // fast-sort's desc is stable.
    out.sort((a, b) => (b.progressLastUpdate ?? 0) - (a.progressLastUpdate ?? 0))
    return { libraryItems: out.slice(0, limit) }
  })

  const seriesHide = (add: boolean) => async (req: FastifyRequest<{ Params: { id: string } }>, reply: FastifyReply) => {
    if (!db.prepare('SELECT 1 FROM series WHERE id = ?').get(req.params.id)) return sendStatus(reply, 404)
    const u = req.user
    const list = u.extraData.seriesHideFromContinueListening ?? []
    const has = list.includes(req.params.id)
    if (add !== has) {
      u.extraData.seriesHideFromContinueListening = add ? [...list, req.params.id] : list.filter((id) => id !== req.params.id)
      saveExtraData(u)
      userUpdated(u)
    }
    return me(u)
  }
  app.get('/me/series/:id/remove-from-continue-listening', seriesHide(true))
  app.get('/me/series/:id/readd-to-continue-listening', seriesHide(false))

  // ---------- Bookmarks ----------

  app.get('/me/bookmarks', async (req) => ({ bookmarks: req.user.bookmarks.map((b) => ({ ...b })) }))

  app.get<{ Params: { libraryItemId: string } }>('/me/bookmarks/:libraryItemId', async (req, reply) => {
    const item = loadItem(db, req.params.libraryItemId, { episodes: false })
    if (!item) return sendStatus(reply, 404)
    if (!canAccessItem(req.user, item)) return sendStatus(reply, 403)
    return { bookmarks: req.user.bookmarks.filter((b) => b.libraryItemId === item.row.id).map((b) => ({ ...b })) }
  })

  /** Shared checks for the bookmark routes: the item exists and is visible, and for writes a valid time and title. */
  function bookmarkTarget(req: FastifyRequest<{ Params: { id: string } }>, reply: FastifyReply, withBody: boolean) {
    const item = loadItem(db, req.params.id, { episodes: false })
    if (!item) return sendStatus(reply, 404), null
    if (!canAccessItem(req.user, item)) return sendStatus(reply, 403), null
    if (!withBody) return { time: undefined, title: '' }
    const { time, title } = (req.body ?? {}) as { time?: unknown; title?: unknown }
    if (isNullOrNaN(time) || time === undefined) return text(reply, 400, 'Invalid time'), null
    if (!title || typeof title !== 'string') return text(reply, 400, 'Invalid title'), null
    return { time, title }
  }

  app.post<{ Params: { id: string } }>('/me/item/:id/bookmark', async (req, reply) => {
    const t = bookmarkTarget(req, reply, true)
    if (!t) return reply
    const u = req.user
    let bookmark = findBookmark(u, req.params.id, t.time)
    if (bookmark) {
      if (bookmark.title !== t.title) {
        bookmark.title = t.title
        saveBookmarks(u)
      }
    } else {
      bookmark = { libraryItemId: req.params.id, time: t.time as number, title: t.title, createdAt: Date.now() } satisfies Bookmark
      u.bookmarks.push(bookmark)
      saveBookmarks(u)
    }
    userUpdated(u)
    return bookmark
  })

  app.patch<{ Params: { id: string } }>('/me/item/:id/bookmark', async (req, reply) => {
    const t = bookmarkTarget(req, reply, true)
    if (!t) return reply
    const bookmark = findBookmark(req.user, req.params.id, t.time)
    if (!bookmark) return sendStatus(reply, 404)
    bookmark.title = t.title
    saveBookmarks(req.user)
    userUpdated(req.user)
    return bookmark
  })

  app.delete<{ Params: { id: string; time: string } }>('/me/item/:id/bookmark/:time', async (req, reply) => {
    if (!bookmarkTarget(req, reply, false)) return reply
    const time = Number(req.params.time)
    if (Number.isNaN(time)) return text(reply, 400, 'Invalid time')
    const u = req.user
    if (!findBookmark(u, req.params.id, time)) return sendStatus(reply, 404)
    u.bookmarks = u.bookmarks.filter((b) => b.libraryItemId !== req.params.id || b.time !== time)
    saveBookmarks(u)
    userUpdated(u)
    return sendStatus(reply, 200)
  })

  // ---------- Listening sessions and stats ----------

  app.get('/me/listening-sessions', async (req) => {
    const page = sessionsPage(playbackSessions.forUser(db, req.user.id), req)
    return { ...page, sessions: page.sessions.map((s) => s.toJSON()) }
  })

  const itemSessions = async (req: FastifyRequest<{ Params: { libraryItemId: string; episodeId?: string } }>, reply: FastifyReply) => {
    const item = loadItem(db, req.params.libraryItemId, { episodes: false })
    const ep = req.params.episodeId ? (db.prepare('SELECT id FROM podcastEpisodes WHERE id = ?').get(req.params.episodeId) as { id: string } | undefined) : undefined
    if (!item || (item.media.kind === 'podcast' && !ep)) return sendStatus(reply, 404)
    if (!canAccessItem(req.user, item)) return sendStatus(reply, 403)
    const page = sessionsPage(playbackSessions.forUser(db, req.user.id, ep?.id || item.row.mediaId), req)
    return { ...page, sessions: page.sessions.map((s) => s.toJSON()) }
  }
  app.get('/me/item/listening-sessions/:libraryItemId', itemSessions)
  app.get('/me/item/listening-sessions/:libraryItemId/:episodeId', itemSessions)

  app.get('/me/listening-stats', async (req) => listeningStats(db, req.user.id))

  app.get<{ Params: { year: string } }>('/me/stats/year/:year', async (req, reply) => {
    const year = Number(req.params.year)
    if (Number.isNaN(year) || year < 2000 || year > 9999) return text(reply, 400, 'Invalid year')
    return statsForYear(db, req.user.id, year)
  })
}
