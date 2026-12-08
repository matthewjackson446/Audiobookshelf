// Ported from Audiobookshelf (server/controllers/SessionController.js, UserController.js listening routes), GPL-3.0.
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import type { Ctx } from '../../context.js'
import { sendStatus } from '../../http.js'
import { UUID } from '../../images.js'
import { loadItem } from '../../models/media.js'
import { PlaybackSession, playbackSessions, sessionFromRow } from '../../models/playbackSession.js'
import { isAdminOrUp, users } from '../../models/user.js'
import { listeningStats } from '../../queries/userStats.js'
import { qs } from './libraryContext.js'
import { sessionsPage, toNumber } from './me.js'

const SORTS = ['displayTitle', 'duration', 'playMethod', 'startTime', 'currentTime', 'timeListening', 'updatedAt', 'createdAt']

export async function sessionRoutes(app: FastifyInstance, ctx: Ctx) {
  const { db, playback } = ctx

  /** Upstream's openSessionMiddleware: an open session the user owns (admins see all). */
  function openSession(req: FastifyRequest, reply: FastifyReply): PlaybackSession | null {
    const session = playback.getSession((req.params as { id: string }).id)
    if (!session) return sendStatus(reply, 404), null
    if (session.userId !== req.user.id && !isAdminOrUp(req.user)) return sendStatus(reply, 403), null
    return session
  }

  // ---------- Stored sessions (admin) ----------

  app.get('/sessions', async (req, reply) => {
    if (!isAdminOrUp(req.user)) return sendStatus(reply, 404)
    let userId = qs(req, 'user') || null
    if (userId && !UUID.test(userId)) userId = null
    let sort = qs(req, 'sort') || 'updatedAt'
    if (!SORTS.includes(sort)) sort = 'updatedAt'
    const dir = qs(req, 'desc') === '1' ? 'DESC' : 'ASC'
    let itemsPerPage = toNumber(qs(req, 'itemsPerPage'), 10) || 10
    if (itemsPerPage < 1) itemsPerPage = 10
    let page = toNumber(qs(req, 'page'), 0)
    if (page < 0) page = 0

    const where = userId ? 'WHERE ps.userId = ?' : ''
    const params = userId ? [userId] : []
    const total = db.prepare(`SELECT count(*) FROM playbackSessions ps ${where}`).pluck().get(...params) as number
    const rows = db
      .prepare(
        `SELECT ps.*, u.id AS _userId, u.username AS _username FROM playbackSessions ps LEFT JOIN users u ON u.id = ps.userId ${where}
         ORDER BY ps."${sort}" ${dir}, ps.rowid ${dir} LIMIT ? OFFSET ?`
      )
      .all(...params, itemsPerPage, itemsPerPage * page) as (Parameters<typeof sessionFromRow>[1] & { _userId: string | null; _username: string | null })[]
    const sessions = rows.map((r) => {
      const s = sessionFromRow(db, r)
      return r._userId ? { ...s.toSpreadJSON(), user: { id: r._userId, username: r._username } } : s.toJSON()
    })
    const payload: Record<string, unknown> = { total, numPages: Math.ceil(total / itemsPerPage), page, itemsPerPage, sessions }
    if (userId) payload.userId = userId
    return payload
  })

  app.get('/sessions/open', async (req, reply) => {
    if (!isAdminOrUp(req.user)) return sendStatus(reply, 404)
    const minified = new Map<string, unknown>()
    const userFor = (id: string | null) => {
      if (!id) return null
      if (!minified.has(id)) {
        const u = users.byId(db, id)
        minified.set(id, u ? { id: u.id, username: u.username } : null)
      }
      return minified.get(id)
    }
    // Share sessions arrive with shares in milestone 8.
    return { sessions: playback.sessions.map((s) => ({ ...s.toJSON(), user: userFor(s.userId) })), shareSessions: [] }
  })

  app.delete<{ Params: { id: string } }>('/sessions/:id', async (req, reply) => {
    const session = playbackSessions.byId(db, req.params.id)
    if (!session) return sendStatus(reply, 404)
    if (session.userId !== req.user.id && !isAdminOrUp(req.user)) return sendStatus(reply, 403)
    if (!req.user.permissions.delete) return sendStatus(reply, 403)
    await playback.removeSession(session.id)
    playbackSessions.remove(db, [session.id])
    return sendStatus(reply, 200)
  })

  app.post('/sessions/batch/delete', async (req, reply) => {
    if (!isAdminOrUp(req.user)) return sendStatus(reply, 403)
    const ids = (req.body as { sessions?: unknown } | undefined)?.sessions
    if (!Array.isArray(ids) || !ids.length || ids.some((s) => typeof s !== 'string' || !UUID.test(s))) {
      return reply.code(400).type('text/html; charset=utf-8').send('Invalid request body. "sessions" array of session id strings is required.')
    }
    for (const id of ids as string[]) await playback.removeSession(id)
    playbackSessions.remove(db, ids as string[])
    return sendStatus(reply, 200)
  })

  // ---------- Sessions played offline in the apps ----------

  app.post('/session/local', async (req, reply) => {
    const body = (req.body ?? {}) as Record<string, any>
    const device = playback.deviceInfo(req, body.deviceInfo)
    const result = playback.syncLocalSession(req.user, body, device)
    if ('error' in result) return reply.code(500).type('text/html; charset=utf-8').send(result.error)
    return sendStatus(reply, 200)
  })

  app.post('/session/local-all', async (req) => {
    const body = (req.body ?? {}) as { sessions?: Record<string, any>[]; deviceInfo?: Record<string, unknown> }
    const device = playback.deviceInfo(req, body.deviceInfo)
    const results = (body.sessions || []).map((s) => {
      ctx.log.info(`[PlaybackSessionManager] Syncing local session "${s.displayTitle}" (${s.id}) (updatedAt: ${s.updatedAt})`)
      return playback.syncLocalSession(req.user, s, device)
    })
    return { results }
  })

  // ---------- Open sessions ----------

  app.get('/session/:id', async (req, reply) => {
    const session = openSession(req, reply)
    if (!session) return reply
    const item = session.libraryItemId ? loadItem(db, session.libraryItemId) : null
    return session.toJSONForClient(playback.expandedItem(item))
  })

  app.post('/session/:id/sync', async (req, reply) => {
    const session = openSession(req, reply)
    if (!session) return reply
    const ok = playback.syncSession(req.user, session, (req.body ?? {}) as Record<string, unknown>)
    return sendStatus(reply, ok ? 200 : 500)
  })

  app.post('/session/:id/close', async (req, reply) => {
    const session = openSession(req, reply)
    if (!session) return reply
    let sync = req.body as Record<string, unknown> | null | undefined
    if (sync && !Object.keys(sync).length) sync = null
    await playback.closeSession(req.user, session, sync ?? null)
    return sendStatus(reply, 200)
  })

  // ---------- Another user's listening (admins, or yourself) ----------

  function targetUser(req: FastifyRequest<{ Params: { id: string } }>, reply: FastifyReply) {
    if (!isAdminOrUp(req.user) && req.user.id !== req.params.id) return sendStatus(reply, 403), null
    const u = users.byId(db, req.params.id)
    if (!u) return sendStatus(reply, 404), null
    return u
  }

  app.get<{ Params: { id: string } }>('/users/:id/listening-sessions', async (req, reply) => {
    const u = targetUser(req, reply)
    if (!u) return reply
    const page = sessionsPage(playbackSessions.forUser(db, u.id), req)
    return { ...page, sessions: page.sessions.map((s) => ({ ...s.toSpreadJSON(), user: { id: u.id, username: u.username } })) }
  })

  app.get<{ Params: { id: string } }>('/users/:id/listening-stats', async (req, reply) => {
    const u = targetUser(req, reply)
    if (!u) return reply
    return listeningStats(db, u.id)
  })

  app.get('/users/online', async (req, reply) => {
    if (!isAdminOrUp(req.user)) return sendStatus(reply, 403)
    return { usersOnline: ctx.sockets.usersOnline(), openSessions: playback.sessions.map((s) => s.toJSON()) }
  })

}
