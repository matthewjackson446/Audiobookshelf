import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { FailedAttemptLimiter } from '../auth/rateLimit.js'
import { hashPassword, loginPayload, verifyCredentials } from '../auth/login.js'
import type { Ctx } from '../context.js'
import { hasRootUser } from '../db/settings.js'
import { isSecure, sendStatus } from '../http.js'
import { users } from '../models/user.js'

/** /init, /login, /auth/refresh and /logout, matching the official server. OpenID arrives in milestone 8. */
export async function authRoutes(app: FastifyInstance, ctx: Ctx) {
  const limiter = new FailedAttemptLimiter()

  const setRefreshCookie = (req: FastifyRequest, reply: FastifyReply, token: string) =>
    reply.setCookie('refresh_token', token, {
      httpOnly: true,
      secure: isSecure(req),
      sameSite: 'lax',
      maxAge: ctx.tokens.refreshTokenExpiry,
      path: '/'
    })

  app.post('/init', async (req, reply) => {
    if (hasRootUser(ctx.db)) {
      req.log.error('Attempt to init server when it already has a root user')
      return sendStatus(reply, 500)
    }
    const newRoot = ((req.body ?? {}) as { newRoot?: { username?: string; password?: string } }).newRoot ?? {}
    const username = newRoot.username || 'root'
    const pash = newRoot.password ? await hashPassword(newRoot.password) : ''
    const id = crypto.randomUUID()
    users.create(ctx.db, { id, type: 'root', username, pash, token: ctx.tokens.generateLegacyToken({ id, username }) })
    req.log.info(`Initialised server with root user "${username}"`)
    return sendStatus(reply, 200)
  })

  app.post('/login', async (req, reply) => {
    const body = (req.body ?? {}) as Record<string, unknown>
    const query = req.query as Record<string, unknown>
    const username = body.username ?? query.username
    const password = body.password ?? query.password
    if (username === null || password === null) return sendStatus(reply, 400)

    const key = `${req.ip}|${typeof username === 'string' ? username.toLowerCase() : ''}`
    if (limiter.isBlocked(key)) return reply.code(429).send({ error: limiter.message })

    const user = await verifyCredentials(ctx.db, username, password)
    if (!user) {
      limiter.fail(key)
      req.log.warn({ username: typeof username === 'string' ? username : '[non-string]' }, 'Failed login attempt')
      return sendStatus(reply, 401)
    }
    req.log.info(`User "${user.username}" logged in from ${req.ip}`)

    const returnTokens = req.headers['x-return-tokens'] === 'true'
    const tokens = ctx.tokens.createSession(user, req.ip, req.headers['user-agent'] ?? null)
    if (!returnTokens) setRefreshCookie(req, reply, tokens.refreshToken)
    const payload = loginPayload(ctx, user)
    Object.assign(payload.user, { refreshToken: returnTokens ? tokens.refreshToken : null, accessToken: tokens.accessToken })
    return payload
  })

  app.post('/auth/refresh', async (req, reply) => {
    const header = req.headers['x-refresh-token']
    const fromHeader = typeof header === 'string' && header ? header : undefined
    const refreshToken = fromHeader ?? req.cookies.refresh_token
    if (!refreshToken) return reply.code(401).send({ error: 'No refresh token provided' })

    const result = ctx.tokens.refresh(refreshToken)
    if ('error' in result) return reply.code(401).send({ error: result.error })
    setRefreshCookie(req, reply, result.refreshToken)

    const payload = loginPayload(ctx, result.user)
    Object.assign(payload.user, { accessToken: result.accessToken, refreshToken: fromHeader ? result.refreshToken : null })
    return payload
  })

  app.post('/logout', async (req, reply) => {
    const header = req.headers['x-refresh-token']
    const refreshToken = req.cookies.refresh_token || (typeof header === 'string' ? header : undefined)
    reply.clearCookie('refresh_token', { path: '/' })
    if ((req.query as Record<string, unknown>).allDevices === '1') {
      if (refreshToken) ctx.tokens.invalidateAllSessionsForRefreshToken(refreshToken)
    } else if (refreshToken) {
      ctx.tokens.invalidateRefreshToken(refreshToken)
    }
    reply.clearCookie('auth_method')
    return { redirect_url: null }
  })
}
