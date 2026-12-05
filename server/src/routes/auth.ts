import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { FailedAttemptLimiter } from '../auth/rateLimit.js'
import { hashPassword, loginPayload, verifyCredentials } from '../auth/login.js'
import {
  authorizationUrl,
  codeChallengeFor,
  completeCodeFlow,
  createUserFromOpenIdUserInfo,
  endSessionUrl,
  ExpiringMap,
  findUserFromOpenIdUserInfo,
  getIssuerConfig,
  OidcError,
  openIdSettingsValid,
  randomToken,
  requestOrigin,
  setUserGroup,
  updateUserPermissions,
  type OidcSession
} from '../auth/oidc.js'
import type { Ctx } from '../context.js'
import { hasRootUser } from '../db/settings.js'
import { bearerToken, isSecure, sendStatus, sendText } from '../http.js'
import { isAdminOrUp, userToJSONForBrowser, users, type User } from '../models/user.js'

const TEN_MINUTES_S = 10 * 60
const TEN_YEARS_S = 60 * 60 * 24 * 365 * 10
/** express-session's cookie name; the sign-in session lives only between /auth/openid and its callback. */
const SESSION_COOKIE = 'connect.sid'

/** /init, /login, /auth/refresh, /logout and OpenID Connect sign-in, matching the official server. */
export async function authRoutes(app: FastifyInstance, ctx: Ctx) {
  const limiter = new FailedAttemptLimiter()
  const basePath = ctx.config.routerBasePath
  /** Sign-in sessions by session cookie, and the mobile app's redirect_uri by state (upstream's openIdAuthSession). */
  const sessions = new ExpiringMap<OidcSession>()
  const mobileRedirects = new ExpiringMap<{ mobile_redirect_uri: string }>()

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
    // Upstream's passport has no 'local' strategy once local sign-in is turned off.
    if (!ctx.settings().authActiveAuthMethods.includes('local')) return sendText(reply, 500, 'Unknown authentication strategy "local"')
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
    const authMethod = req.cookies.auth_method
    reply.clearCookie('auth_method', { path: '/' })
    let logoutUrl: string | null = null
    if (authMethod === 'openid' || authMethod === 'openid-mobile') {
      const s = ctx.settings()
      // The app adds its own post_logout_redirect_uri; the web client comes back to /login.
      if (openIdSettingsValid(s))
        logoutUrl = endSessionUrl(s, req.cookies.openid_id_token, authMethod === 'openid' ? `${requestOrigin(req)}${basePath}/login` : null)
      reply.clearCookie('openid_id_token', { path: '/' })
    }
    return { redirect_url: logoutUrl }
  })

  // ---------- OpenID Connect ----------

  const loginError = (reply: FastifyReply, message: string) => reply.redirect(`${basePath}/login?error=${encodeURIComponent(message)}&autoLaunch=0`)

  /** OidcAuthStrategy.isValidWebCallbackUrl: only same-origin URLs under the base path. */
  function isValidWebCallbackUrl(callbackUrl: string, req: FastifyRequest) {
    if (!callbackUrl || callbackUrl.startsWith('//') || callbackUrl.startsWith('/\\')) return false
    try {
      // Normalised, so a Host header with the default port still matches.
      const origin = new URL(requestOrigin(req)).origin
      const resolved = callbackUrl.startsWith('/') ? new URL(callbackUrl, origin) : new URL(callbackUrl)
      if (resolved.origin !== origin) return false
      const pathname = decodeURIComponent(resolved.pathname)
      if (pathname.startsWith('//') || pathname.startsWith('/\\')) return false
      return resolved.pathname.startsWith(basePath + '/')
    } catch {
      return false
    }
  }

  const isApiBased = (method: unknown) => method === 'api' || method === 'openid-mobile'

  /** Auth.paramsToCookies: remembers how the client wants the result. Returns false once it has replied with an error. */
  function paramsToCookies(req: FastifyRequest, reply: FastifyReply, authMethod: string): boolean {
    const q = req.query as Record<string, string | undefined>
    const callback = q.redirect_uri || q.callback
    if (!isApiBased(authMethod)) {
      if (q.state) reply.setCookie('auth_state', q.state, { maxAge: TEN_MINUTES_S, httpOnly: true, path: '/' })
      if (!callback) return (void reply.code(400).send({ message: 'No callback parameter' }), false)
      if (!isValidWebCallbackUrl(callback, req)) {
        req.log.warn(`[Auth] Rejected invalid callback URL: ${callback}`)
        return (void reply.code(400).send({ message: 'Invalid callback URL - must be same-origin' }), false)
      }
      reply.setCookie('auth_cb', callback, { maxAge: TEN_MINUTES_S, httpOnly: true, path: '/' })
    }
    reply.setCookie('auth_method', authMethod, { maxAge: TEN_YEARS_S, httpOnly: true, path: '/' })
    return true
  }

  app.get('/auth/openid', async (req, reply) => {
    const s = ctx.settings()
    const q = req.query as Record<string, string | undefined>
    if (!openIdSettingsValid(s)) {
      req.log.error('[OidcAuth] Error generating authorization URL: OpenID Connect settings are not valid')
      return sendText(reply, 500, 'OpenID Connect settings are not valid')
    }
    if (!s.authActiveAuthMethods.includes('openid')) return sendText(reply, 500, 'OpenID Connect is not enabled')
    const isMobileFlow = q.response_type === 'code' || !!q.redirect_uri || !!q.code_challenge
    if (q.response_type && q.response_type !== 'code') return sendText(reply, 400, 'Invalid response_type, only code supported')

    const state = !isMobileFlow || !q.state ? randomToken() : q.state
    const subfolder = s.authOpenIDSubfolderForRedirectURLs ?? ''
    let redirectUri: string
    if (isMobileFlow) {
      const uris = s.authOpenIDMobileRedirectURIs
      const allowed = q.redirect_uri && (uris.includes(q.redirect_uri) || (uris.length === 1 && uris[0] === '*'))
      if (!allowed) return sendText(reply, 400, 'Invalid redirect_uri')
      // The app's browser does not share this session, so the mobile-redirect finds the app's URI by state.
      mobileRedirects.set(state, { mobile_redirect_uri: q.redirect_uri! })
      redirectUri = new URL(`${subfolder}/auth/openid/mobile-redirect`, requestOrigin(req)).toString()
    } else {
      redirectUri = new URL(`${subfolder}/auth/openid/callback`, requestOrigin(req)).toString()
      if (q.state) return sendText(reply, 400, 'Invalid state, not allowed on web flow')
    }

    let pkce: { code_challenge: string; code_challenge_method: string; code_verifier?: string }
    if (isMobileFlow) {
      if (!q.code_challenge) return sendText(reply, 400, 'code_challenge required for mobile flow (PKCE)')
      if (q.code_challenge_method && q.code_challenge_method !== 'S256') return sendText(reply, 400, 'Only S256 code_challenge_method method supported')
      pkce = { code_challenge: q.code_challenge, code_challenge_method: q.code_challenge_method || 'S256' }
    } else {
      const verifier = randomToken()
      pkce = { code_challenge: codeChallengeFor(verifier), code_challenge_method: 'S256', code_verifier: verifier }
    }

    const sid = req.cookies[SESSION_COOKIE] && sessions.has(req.cookies[SESSION_COOKIE]!) ? req.cookies[SESSION_COOKIE]! : randomToken()
    sessions.set(sid, { state, response_type: 'code', code_verifier: pkce.code_verifier, mobile: q.redirect_uri, sso_redirect_uri: redirectUri })
    reply.setCookie(SESSION_COOKIE, sid, { httpOnly: true, path: '/' })

    const url = authorizationUrl(s, {
      redirect_uri: redirectUri,
      state,
      code_challenge: pkce.code_challenge,
      code_challenge_method: pkce.code_challenge_method
    })
    if (!paramsToCookies(req, reply, isMobileFlow ? 'openid-mobile' : 'openid')) return reply
    return reply.redirect(url)
  })

  app.get('/auth/openid/mobile-redirect', async (req, reply) => {
    const { state, code } = req.query as Record<string, string | undefined>
    const entry = state ? mobileRedirects.get(state) : undefined
    if (!state || !entry) {
      req.log.error('[OidcAuth] /auth/openid/mobile-redirect route: State parameter mismatch')
      return sendText(reply, 400, 'State parameter mismatch')
    }
    if (!entry.mobile_redirect_uri) return sendText(reply, 400, 'No redirect URI')
    mobileRedirects.delete(state)
    return reply.redirect(`${entry.mobile_redirect_uri}?code=${encodeURIComponent(String(code))}&state=${encodeURIComponent(state)}`)
  })

  app.get('/auth/openid/callback', async (req, reply) => {
    const q = req.query as Record<string, string | undefined>
    const sid = req.cookies[SESSION_COOKIE]
    const session = sid ? sessions.get(sid) : undefined
    if (!session) {
      req.log.error('[Auth] /auth/openid/callback route: No session')
      if (req.cookies.auth_method === 'openid-mobile' || !!q.code_verifier) return sendText(reply, 400, 'No session')
      return loginError(reply, 'No sign-in session')
    }
    // The app holds its own PKCE verifier and sends it here.
    if (q.code_verifier) session.code_verifier = q.code_verifier
    sessions.delete(sid!)

    const s = ctx.settings()
    if (!openIdSettingsValid(s) || !s.authActiveAuthMethods.includes('openid')) return sendText(reply, 500, 'Unknown authentication strategy "openid-client"')

    let idToken: string
    let userinfo: Record<string, any>
    try {
      ;({ idToken, userinfo } = await completeCodeFlow(s, session, q))
    } catch (err) {
      req.log.error(`[Auth] Error in openid callback - ${(err as Error).message}`)
      // Upstream looks for the mobile flag after the strategy has dropped the session, so errors always go to /login.
      return loginError(reply, err instanceof OidcError && err.unauthorized ? 'Unauthorized' : 'Error in callback')
    }

    // OidcAuthStrategy.verifyCallback
    let user: User | null = null
    let isNewUser = false
    try {
      if (!userinfo.sub) throw new OidcError('Invalid userinfo, no sub')
      if (s.authOpenIDGroupClaim && !userinfo[s.authOpenIDGroupClaim])
        throw new OidcError(`Group claim ${s.authOpenIDGroupClaim} not found or empty in userinfo`)
      const found = findUserFromOpenIdUserInfo(ctx.db, s, userinfo)
      if (found && 'error' in found) throw new OidcError('Invalid userinfo or already linked')
      user = found
      if (!user && s.authOpenIDAutoRegister) {
        req.log.info(`[User] openid: Auto-registering user with sub "${userinfo.sub}"`)
        user = createUserFromOpenIdUserInfo(ctx.db, userinfo, (u) => ctx.tokens.generateLegacyToken(u))
        isNewUser = true
        ctx.sockets.adminEmitter('user_added', userToJSONForBrowser(ctx.db, user))
      }
      if (!user?.isActive) throw new OidcError('User not active or not found')
      setUserGroup(ctx.db, s, user, userinfo)
      if (updateUserPermissions(ctx.db, s, user, userinfo)) req.log.info(`[OidcAuth] openid callback: Updating advanced perms for user "${user.username}"`)
    } catch (err) {
      req.log.error(`[OidcAuth] openid callback error: ${(err as Error).message}`)
      if (isNewUser && user) ctx.db.prepare('DELETE FROM users WHERE id = ?').run(user.id)
      return loginError(reply, 'Unauthorized')
    }

    req.log.info(`User "${user.username}" logged in with OpenID from ${req.ip}`)
    reply.setCookie('openid_id_token', idToken, { maxAge: TEN_YEARS_S, httpOnly: true, secure: true, sameSite: 'strict', path: '/' })

    // Auth.handleLoginSuccessBasedOnCookie
    const apiBased = isApiBased(req.cookies.auth_method)
    const tokens = ctx.tokens.createSession(user, req.ip, req.headers['user-agent'] ?? null)
    const payload = loginPayload(ctx, user)
    Object.assign(payload.user, { refreshToken: apiBased ? tokens.refreshToken : null, accessToken: tokens.accessToken })
    if (!apiBased) setRefreshCookie(req, reply, tokens.refreshToken)
    if (apiBased) return payload
    const cb = req.cookies.auth_cb
    if (!cb) {
      req.log.error('[Auth] No callback or already expired')
      return loginError(reply, 'No callback or already expired')
    }
    const stateQuery = req.cookies.auth_state ? `&state=${req.cookies.auth_state}` : ''
    return reply.redirect(`${cb}?setToken=${(payload.user as { token?: string }).token}&accessToken=${tokens.accessToken}${stateQuery}`, 302)
  })

  /** Fills in the settings page from the issuer's discovery document. Admins only. */
  app.get('/auth/openid/config', async (req, reply) => {
    const result = ctx.tokens.authenticate(bearerToken(req))
    if ('error' in result) return sendStatus(reply, 401)
    if (!isAdminOrUp(result.user)) {
      req.log.error(`[Auth] Non-admin user "${result.user.username}" attempted to get issuer config`)
      return sendStatus(reply, 403)
    }
    const issuer = (req.query as Record<string, unknown>).issuer
    if (!issuer || typeof issuer !== 'string') return sendText(reply, 400, "Invalid request. Query param 'issuer' is required")
    const config = await getIssuerConfig(issuer)
    if ('error' in config) return sendText(reply, config.status as number, config.error as string)
    return config
  })
}
