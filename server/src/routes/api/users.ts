// Talevault Server: an Audiobookshelf-compatible server.
// Ported from Audiobookshelf's UserController and MeController.updatePassword (https://github.com/advplyr/audiobookshelf),
// GPL-3.0. Changes: Fastify routes and raw SQL in place of Express and Sequelize.
import { randomUUID } from 'node:crypto'
import bcrypt from 'bcryptjs'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { hashPassword } from '../../auth/login.js'
import type { Ctx } from '../../context.js'
import { fromDbDate } from '../../db/values.js'
import { sendStatus, sendText, setRefreshCookie } from '../../http.js'
import { toOldMediaProgress, type MediaProgressRow } from '../../models/mediaProgress.js'
import { playbackSessions } from '../../models/playbackSession.js'
import { defaultPermissionsForType, isAdminOrUp, userToJSONForBrowser, users, type Permissions, type User, type UserType } from '../../models/user.js'
import { qs } from './libraryContext.js'

const ACCOUNT_TYPES = ['admin', 'user', 'guest']
type Body = Record<string, any>

/** librariesAccessible and itemTagsSelected may sit on the body (old clients) or in permissions: a string array, or null. */
function stringArray(value: unknown): string[] | null {
  if (!value) return null
  if (!Array.isArray(value) || value.some((v) => typeof v !== 'string')) return null
  return value as string[]
}

export async function userRoutes(app: FastifyInstance, ctx: Ctx) {
  const { db, sockets, tokens } = ctx

  /** Upstream's UserController.middleware. */
  function middleware(req: FastifyRequest, reply: FastifyReply): { target: User | null } | null {
    const id = (req.params as { id?: string }).id
    if (!isAdminOrUp(req.user) && req.user.id !== id) return sendStatus(reply, 403), null
    if ((req.method === 'PATCH' || req.method === 'POST' || req.method === 'DELETE') && !isAdminOrUp(req.user)) return sendStatus(reply, 403), null
    if (id) {
      const target = users.byId(db, id)
      if (!target) return sendStatus(reply, 404), null
      return { target }
    }
    return { target: null }
  }

  app.get('/users', async (req, reply) => {
    if (!middleware(req, reply)) return reply
    if (!isAdminOrUp(req.user)) return sendStatus(reply, 403)
    const hideRootToken = req.user.type !== 'root'
    const includes = (qs(req, 'include') || '').split(',').map((i) => i.trim())
    const list = users.all(db).map((u) => {
      const json = userToJSONForBrowser(db, u, { hideRootToken, minimal: true })
      if (includes.includes('latestSession')) {
        const sessions = playbackSessions.forUser(db, u.id)
        json.latestSession = sessions[0]?.toJSON() ?? null
      }
      return json
    })
    return { users: list }
  })

  app.get('/users/:id', async (req, reply) => {
    const m = middleware(req, reply)
    if (!m) return reply
    if (!isAdminOrUp(req.user)) return sendStatus(reply, 403)
    const target = m.target!
    const rows = db
      .prepare(
        `SELECT mp.*, b.title AS bookTitle, b.coverPath AS bookCoverPath, b.updatedAt AS bookUpdatedAt,
           pe.title AS episodeTitle, pe.id AS episodeRowId, p.title AS podcastTitle, p.coverPath AS podcastCoverPath, p.updatedAt AS podcastUpdatedAt
         FROM mediaProgresses mp
         LEFT JOIN books b ON mp.mediaItemType = 'book' AND b.id = mp.mediaItemId
         LEFT JOIN podcastEpisodes pe ON mp.mediaItemType = 'podcastEpisode' AND pe.id = mp.mediaItemId
         LEFT JOIN podcasts p ON p.id = pe.podcastId
         WHERE mp.userId = ? ORDER BY mp.rowid`
      )
      .all(target.id) as (MediaProgressRow & Record<string, string | null>)[]
    const iso = (v: string | null | undefined) => fromDbDate(v)?.toISOString()
    const mediaProgress = rows.map((r) => {
      const json: Record<string, unknown> = toOldMediaProgress(r)
      const isEpisode = r.mediaItemType === 'podcastEpisode'
      json.displayTitle = (isEpisode ? r.episodeTitle : r.bookTitle) ?? undefined
      if (isEpisode && r.episodeRowId) {
        json.displaySubtitle = r.podcastTitle ?? undefined
        json.coverPath = r.podcastCoverPath
        json.mediaUpdatedAt = iso(r.podcastUpdatedAt)
      } else if (!isEpisode && r.bookUpdatedAt) {
        json.coverPath = r.bookCoverPath
        json.mediaUpdatedAt = iso(r.bookUpdatedAt)
      }
      return json
    })
    const json = userToJSONForBrowser(db, target, { hideRootToken: req.user.type !== 'root' })
    json.mediaProgress = mediaProgress
    return json
  })

  app.post('/users', async (req, reply) => {
    if (!middleware(req, reply)) return reply
    const b = (req.body ?? {}) as Body
    if (!b.username || !b.password || typeof b.username !== 'string' || typeof b.password !== 'string')
      return sendText(reply, 400, 'Username and password are required')
    if (b.type && !ACCOUNT_TYPES.includes(b.type)) return sendText(reply, 400, 'Invalid account type')
    if (users.usernameExists(db, b.username)) return sendText(reply, 400, 'Username already taken')

    const id = randomUUID()
    const pash = await hashPassword(b.password)
    const token = tokens.generateAccessToken({ id, username: b.username })
    const type = (b.type || 'user') as UserType
    const librariesAccessible = stringArray(b.librariesAccessible || b.permissions?.librariesAccessible)
    const itemTagsSelected = stringArray(b.itemTagsSelected || b.permissions?.itemTagsSelected)
    if (b.permissions?.itemTagsSelected || b.permissions?.librariesAccessible) {
      delete b.permissions.itemTagsSelected
      delete b.permissions.librariesAccessible
    }
    const permissions = defaultPermissionsForType(type) as unknown as Record<string, unknown>
    if (b.permissions && typeof b.permissions === 'object') {
      for (const key in b.permissions) {
        if (permissions[key] !== undefined && typeof b.permissions[key] === 'boolean') permissions[key] = b.permissions[key]
      }
    }
    permissions.itemTagsSelected = itemTagsSelected || []
    permissions.librariesAccessible = librariesAccessible || []

    const user = users.insert(db, {
      id,
      type,
      username: b.username,
      email: typeof b.email === 'string' ? b.email : null,
      pash,
      token,
      isActive: !!b.isActive,
      permissions: permissions as unknown as Permissions,
      bookmarks: [],
      extraData: { seriesHideFromContinueListening: [] }
    })
    // Upstream sends the root token in both: the new user is never root.
    const json = userToJSONForBrowser(db, user)
    sockets.adminEmitter('user_added', json)
    return { user: json }
  })

  app.patch('/users/:id', async (req, reply) => {
    const m = middleware(req, reply)
    if (!m) return reply
    const user = m.target!
    const b = (req.body && typeof req.body === 'object' ? req.body : {}) as Body
    if (user.type === 'root' && req.user.type !== 'root') return sendStatus(reply, 403)
    else if (user.type === 'root') delete b.type

    for (const key of ['id', 'pash', 'token', 'extraData', 'bookmarks']) {
      if (b[key] !== undefined) return sendText(reply, 400, `Key "${key}" cannot be updated`)
    }
    if (b.email && typeof b.email !== 'string') return sendText(reply, 400, 'Invalid email')
    if (b.username && typeof b.username !== 'string') return sendText(reply, 400, 'Invalid username')
    if (b.type && !ACCOUNT_TYPES.includes(b.type)) return sendText(reply, 400, 'Invalid account type')
    if (b.permissions && typeof b.permissions !== 'object') return sendText(reply, 400, 'Invalid permissions')

    let hasUpdates = false
    let shouldUpdateToken = false
    let shouldInvalidateJwtSessions = false
    if (b.username && b.username !== user.username) {
      if (users.usernameExists(db, b.username)) return sendText(reply, 400, 'Username already taken')
      user.username = b.username
      shouldUpdateToken = true
      shouldInvalidateJwtSessions = true
      hasUpdates = true
    }
    if (b.password) {
      // bcrypt throws on a non-string, which upstream answers with a 500.
      if (typeof b.password !== 'string') return sendStatus(reply, 500)
      user.pash = await hashPassword(b.password)
      shouldInvalidateJwtSessions = true
      hasUpdates = true
    }

    let hasPermissionsUpdates = false
    const librariesAccessible = stringArray(b.librariesAccessible || b.permissions?.librariesAccessible)
    const itemTagsSelected = stringArray(b.itemTagsSelected || b.permissions?.itemTagsSelected)
    if (b.permissions?.itemTagsSelected || b.permissions?.librariesAccessible) {
      delete b.permissions.itemTagsSelected
      delete b.permissions.librariesAccessible
    }
    if (b.permissions && typeof b.permissions === 'object') {
      const permissions = { ...user.permissions } as unknown as Record<string, unknown>
      const defaults = defaultPermissionsForType(b.type || user.type || 'user') as unknown as Record<string, unknown>
      for (const key in b.permissions) {
        if (permissions[key] !== undefined || defaults[key] !== undefined) {
          if (typeof b.permissions[key] === 'boolean' && permissions[key] !== b.permissions[key]) {
            permissions[key] = b.permissions[key]
            hasPermissionsUpdates = true
          }
        }
      }
      if (itemTagsSelected && itemTagsSelected.join(',') !== user.permissions.itemTagsSelected.join(',')) {
        permissions.itemTagsSelected = itemTagsSelected
        hasPermissionsUpdates = true
      }
      if (librariesAccessible && librariesAccessible.join(',') !== user.permissions.librariesAccessible.join(',')) {
        permissions.librariesAccessible = librariesAccessible
        hasPermissionsUpdates = true
      }
      if (hasPermissionsUpdates) {
        user.permissions = permissions as unknown as Permissions
        hasUpdates = true
      }
    }
    if (b.email && b.email !== user.email) {
      user.email = b.email
      hasUpdates = true
    }
    if (b.type && b.type !== user.type) {
      user.type = b.type
      hasUpdates = true
    }
    if (b.isActive !== undefined && !!b.isActive !== user.isActive) {
      user.isActive = !!b.isActive
      hasUpdates = true
    }
    if (b.lastSeen && typeof b.lastSeen === 'number') {
      user.lastSeen = new Date(b.lastSeen)
      hasUpdates = true
    }

    if (hasUpdates) {
      if (shouldUpdateToken) user.token = tokens.generateAccessToken(user)
      if (shouldInvalidateJwtSessions) {
        // Admins changing their own name or password keep this session; the tokens aren't returned here.
        const refreshToken = req.cookies.refresh_token || (req.headers['x-refresh-token'] as string | undefined)
        const fresh = tokens.invalidateSessionsForUser(user, req.user, refreshToken)
        if (fresh) setRefreshCookie(req, reply, fresh.refreshToken, tokens.refreshTokenExpiry)
      }
      users.save(db, user)
      // Upstream tells the admin who made the change, not the user changed.
      sockets.clientEmitter(req.user.id, 'user_updated', userToJSONForBrowser(db, user))
    }
    return { success: true, user: userToJSONForBrowser(db, user) }
  })

  app.delete('/users/:id', async (req, reply) => {
    const m = middleware(req, reply)
    if (!m) return reply
    const user = m.target!
    if (req.user.id === user.id) return sendStatus(reply, 400)
    if (user.type === 'root') return sendStatus(reply, 403)
    db.prepare('DELETE FROM playlists WHERE userId = ?').run(user.id)
    db.prepare('UPDATE playbackSessions SET userId = NULL WHERE userId = ?').run(user.id)
    const json = userToJSONForBrowser(db, user)
    db.prepare('DELETE FROM users WHERE id = ?').run(user.id)
    sockets.adminEmitter('user_removed', json)
    return { success: true }
  })

  app.patch('/users/:id/openid-unlink', async (req, reply) => {
    const m = middleware(req, reply)
    if (!m) return reply
    const user = m.target!
    if (!user.extraData?.authOpenIDSub) return sendStatus(reply, 200)
    user.extraData.authOpenIDSub = null as unknown as string
    users.save(db, user)
    sockets.clientEmitter(req.user.id, 'user_updated', userToJSONForBrowser(db, user))
    return sendStatus(reply, 200)
  })

  // ---------- Your own password ----------

  app.patch('/me/password', async (req, reply) => {
    if (req.user.type === 'guest') return sendStatus(reply, 403)
    const { password, newPassword } = (req.body ?? {}) as Body
    if ((typeof password !== 'string' && password !== null) || (typeof newPassword !== 'string' && newPassword !== null))
      return sendText(reply, 400, 'Missing or invalid password or new password')
    const user = req.user
    if (user.type !== 'root' && !newPassword) return sendText(reply, 400, 'Invalid new password - Only root can have an empty password')
    const matches = user.type === 'root' && !password && !user.pash ? true : !password || !user.pash ? false : await bcrypt.compare(password, user.pash)
    if (!matches) return sendText(reply, 400, 'Invalid password')
    users.setPassword(db, user, newPassword ? await hashPassword(newPassword) : '')

    const refreshToken = req.cookies.refresh_token || (req.headers['x-refresh-token'] as string | undefined)
    const fresh = tokens.invalidateSessionsForUser(user, req.user, refreshToken)
    if (fresh) {
      setRefreshCookie(req, reply, fresh.refreshToken, tokens.refreshTokenExpiry)
      if (req.headers['x-refresh-token']) return { success: true, user: { accessToken: fresh.accessToken, refreshToken: fresh.refreshToken } }
    }
    return sendStatus(reply, 200)
  })
}
