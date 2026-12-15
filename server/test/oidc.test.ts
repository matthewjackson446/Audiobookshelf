import crypto from 'node:crypto'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { clearJwksCache } from '../src/auth/oidc.js'
import { initAndLogin, startTestServer, type TestServer } from './helpers.js'

/**
 * OpenID Connect sign-in against a fake provider: discovery, the code exchange with PKCE and client_secret_basic,
 * RS256 ID tokens checked against its JWKS, and userinfo. Covers the web flow, the mobile app's flow, auto-register,
 * the group and permission claims, and logout through the provider's end-session URL.
 */
const CLIENT_ID = 'talevault-client'
const CLIENT_SECRET = 'shelf secret'
const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url')

function signJwt(claims: Record<string, unknown>, key: crypto.KeyObject, kid: string) {
  const head = b64({ alg: 'RS256', typ: 'JWT', kid })
  const body = b64(claims)
  const sig = crypto.sign('sha256', Buffer.from(`${head}.${body}`), key).toString('base64url')
  return `${head}.${body}.${sig}`
}

interface Grant {
  challenge: string
  redirectUri: string
  sub: string
}

/** A provider that issues codes on demand (the test plays the browser) and checks them at its token endpoint. */
function fakeProvider() {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 })
  const rogue = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey
  const kid = 'key-1'
  const grants = new Map<string, Grant>()
  const tokens = new Map<string, string>()
  const state = { userinfo: {} as Record<string, unknown>, signWithRogueKey: false, tokenRequests: [] as Record<string, string>[] }
  let issuer = ''

  const server = http.createServer((req, res) => {
    const url = new URL(req.url!, issuer)
    const send = (code: number, body: unknown) => {
      res.writeHead(code, { 'content-type': 'application/json' })
      res.end(JSON.stringify(body))
    }
    if (url.pathname === '/.well-known/openid-configuration') {
      return send(200, {
        issuer,
        authorization_endpoint: `${issuer}/authorize`,
        token_endpoint: `${issuer}/token`,
        userinfo_endpoint: `${issuer}/userinfo`,
        end_session_endpoint: `${issuer}/logout`,
        jwks_uri: `${issuer}/jwks`,
        id_token_signing_alg_values_supported: ['RS256'],
        scopes_supported: ['openid']
      })
    }
    if (url.pathname === '/jwks') return send(200, { keys: [{ ...publicKey.export({ format: 'jwk' }), kid, use: 'sig', alg: 'RS256' }] })
    if (url.pathname === '/userinfo') {
      const sub = tokens.get(String(req.headers.authorization).replace(/^Bearer /, ''))
      if (!sub) return send(401, { error: 'invalid_token' })
      return send(200, { sub, ...state.userinfo })
    }
    if (url.pathname === '/token' && req.method === 'POST') {
      let raw = ''
      req.on('data', (c) => (raw += c))
      req.on('end', () => {
        const form = Object.fromEntries(new URLSearchParams(raw))
        state.tokenRequests.push(form)
        const [id, secret] = Buffer.from(String(req.headers.authorization).replace(/^Basic /, ''), 'base64')
          .toString()
          .split(':')
          .map((v) => decodeURIComponent(v!.replace(/\+/g, ' ')))
        if (id !== CLIENT_ID || secret !== CLIENT_SECRET) return send(401, { error: 'invalid_client' })
        const grant = grants.get(form.code!)
        grants.delete(form.code!)
        if (!grant || form.grant_type !== 'authorization_code') return send(400, { error: 'invalid_grant' })
        if (form.redirect_uri !== grant.redirectUri) return send(400, { error: 'invalid_grant', error_description: 'redirect_uri' })
        const challenge = crypto
          .createHash('sha256')
          .update(form.code_verifier ?? '')
          .digest('base64url')
        if (challenge !== grant.challenge) return send(400, { error: 'invalid_grant', error_description: 'PKCE' })
        const accessToken = crypto.randomUUID()
        tokens.set(accessToken, grant.sub)
        const now = Math.floor(Date.now() / 1000)
        const idToken = signJwt({ iss: issuer, sub: grant.sub, aud: CLIENT_ID, iat: now, exp: now + 300 }, state.signWithRogueKey ? rogue : privateKey, kid)
        send(200, { access_token: accessToken, token_type: 'Bearer', id_token: idToken, expires_in: 300 })
      })
      return
    }
    send(404, { error: 'not_found' })
  })

  return {
    server,
    state,
    get issuer() {
      return issuer
    },
    async listen() {
      await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
      issuer = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    },
    /** What the provider does when the user signs in at the authorization URL: a code bound to its PKCE challenge. */
    authorize(authUrl: string, sub: string) {
      const u = new URL(authUrl)
      const code = crypto.randomUUID()
      grants.set(code, { challenge: u.searchParams.get('code_challenge')!, redirectUri: u.searchParams.get('redirect_uri')!, sub })
      return { code, state: u.searchParams.get('state')! }
    }
  }
}

/** Cookies set by a response, by name. */
function cookiesOf(res: { cookies: { name: string; value: string }[] }) {
  return Object.fromEntries(res.cookies.map((c) => [c.name, c.value]))
}

describe('OpenID Connect', () => {
  const provider = fakeProvider()
  let s: TestServer
  let admin: { accessToken: string; id: string }

  beforeAll(() => provider.listen())
  afterAll(() => new Promise((r) => provider.server.close(r)))

  beforeEach(async () => {
    clearJwksCache()
    provider.state.userinfo = { preferred_username: 'oidc-alice', email: 'alice@example.com', email_verified: true, groups: ['User'] }
    provider.state.signWithRogueKey = false
    s = await startTestServer()
    admin = (await initAndLogin(s)).user
  })
  afterEach(() => s.close())

  const api = (method: string, url: string, payload?: unknown) =>
    s.app.inject({
      method: method as 'GET',
      url,
      headers: { authorization: `Bearer ${admin.accessToken}` },
      ...(payload !== undefined ? { payload: payload as object } : {})
    })

  async function configure(extra: Record<string, unknown> = {}) {
    const config = (await api('GET', `/auth/openid/config?issuer=${encodeURIComponent(provider.issuer + '/')}`)).json()
    expect(config.token_endpoint).toBe(`${provider.issuer}/token`)
    const res = await api('PATCH', '/api/auth-settings', {
      authActiveAuthMethods: ['local', 'openid'],
      authOpenIDIssuerURL: config.issuer,
      authOpenIDAuthorizationURL: config.authorization_endpoint,
      authOpenIDTokenURL: config.token_endpoint,
      authOpenIDUserInfoURL: config.userinfo_endpoint,
      authOpenIDJwksURL: config.jwks_uri,
      authOpenIDLogoutURL: config.end_session_endpoint,
      authOpenIDClientID: CLIENT_ID,
      authOpenIDClientSecret: CLIENT_SECRET,
      authOpenIDAutoRegister: true,
      authOpenIDGroupClaim: 'groups',
      authOpenIDSubfolderForRedirectURLs: '',
      ...extra
    })
    expect(res.statusCode).toBe(200)
    expect(res.json().serverSettings.authActiveAuthMethods).toEqual(['local', 'openid'])
  }

  /** The web flow up to the provider: returns the authorization URL and the cookies to carry. */
  async function startWeb() {
    const res = await s.app.inject({ url: '/auth/openid?callback=/login' })
    expect(res.statusCode).toBe(302)
    return { location: res.headers.location as string, cookies: cookiesOf(res) }
  }

  async function webSignIn(sub: string) {
    const { location, cookies } = await startWeb()
    const { code, state } = provider.authorize(location, sub)
    return s.app.inject({ url: `/auth/openid/callback?code=${code}&state=${state}`, cookies })
  }

  it('signs a new user in through the web flow and registers them', async () => {
    await configure()
    const { location, cookies } = await startWeb()
    const auth = new URL(location)
    expect(auth.origin + auth.pathname).toBe(`${provider.issuer}/authorize`)
    expect(Object.fromEntries(auth.searchParams)).toMatchObject({
      client_id: CLIENT_ID,
      scope: 'openid profile email groups',
      response_type: 'code',
      redirect_uri: 'http://localhost/auth/openid/callback',
      code_challenge_method: 'S256'
    })
    expect(cookies).toMatchObject({ auth_cb: '/login', auth_method: 'openid' })
    expect(cookies['connect.sid']).toBeTruthy()

    const { code, state } = provider.authorize(location, 'sub-alice')
    const res = await s.app.inject({ url: `/auth/openid/callback?code=${code}&state=${state}`, cookies })
    expect(res.statusCode).toBe(302)
    const back = new URL(res.headers.location as string, 'http://localhost')
    expect(back.pathname).toBe('/login')
    expect(back.searchParams.get('accessToken')).toBeTruthy()
    const set = cookiesOf(res)
    expect(set.refresh_token).toBeTruthy()
    expect(set.openid_id_token?.split('.')).toHaveLength(3)
    expect(provider.state.tokenRequests.at(-1)).toMatchObject({ grant_type: 'authorization_code', redirect_uri: 'http://localhost/auth/openid/callback' })

    const me = await s.app.inject({ url: '/api/me', headers: { authorization: `Bearer ${back.searchParams.get('accessToken')}` } })
    expect(me.json()).toMatchObject({ username: 'oidc-alice', email: 'alice@example.com', type: 'user', hasOpenIDLink: true })
    expect(back.searchParams.get('setToken')).toBe(me.json().token)

    // The session is spent: the same code and cookie are refused.
    const again = await s.app.inject({ url: `/auth/openid/callback?code=${code}&state=${state}`, cookies })
    expect(again.headers.location).toBe('/login?error=No%20sign-in%20session&autoLaunch=0')

    // Signing in again finds the same user by sub; the group claim moves them to admin.
    provider.state.userinfo.groups = ['admin']
    const second = await webSignIn('sub-alice')
    expect(second.statusCode).toBe(302)
    const users = (await api('GET', '/api/users')).json().users as { username: string; type: string }[]
    expect(users.filter((u) => u.username === 'oidc-alice')).toEqual([expect.objectContaining({ type: 'admin' })])
  })

  it('signs the mobile app in with its own PKCE verifier and returns tokens', async () => {
    await configure()
    const verifier = crypto.randomBytes(32).toString('base64url')
    const challenge = crypto.createHash('sha256').update(verifier).digest('base64url')
    const start = await s.app.inject({
      url: `/auth/openid?response_type=code&redirect_uri=${encodeURIComponent('audiobookshelf://oauth')}&code_challenge=${challenge}&state=app-state`
    })
    expect(start.statusCode).toBe(302)
    const auth = new URL(start.headers.location as string)
    expect(auth.searchParams.get('state')).toBe('app-state')
    expect(auth.searchParams.get('code_challenge')).toBe(challenge)
    expect(auth.searchParams.get('redirect_uri')).toBe('http://localhost/auth/openid/mobile-redirect')
    const cookies = cookiesOf(start)
    expect(cookies.auth_method).toBe('openid-mobile')
    expect(cookies.auth_cb).toBeUndefined()

    const { code } = provider.authorize(auth.toString(), 'sub-bob')
    // The provider sends the browser to mobile-redirect, which hands the code to the app.
    const hop = await s.app.inject({ url: `/auth/openid/mobile-redirect?code=${code}&state=app-state` })
    expect(hop.statusCode).toBe(302)
    expect(hop.headers.location).toBe(`audiobookshelf://oauth?code=${code}&state=app-state`)
    expect((await s.app.inject({ url: `/auth/openid/mobile-redirect?code=${code}&state=app-state` })).statusCode).toBe(400)

    const res = await s.app.inject({ url: `/auth/openid/callback?code=${code}&state=app-state&code_verifier=${verifier}`, cookies })
    expect(res.statusCode).toBe(200)
    const body = res.json()
    expect(body.user.username).toBe('oidc-alice')
    expect(body.user.accessToken).toBeTruthy()
    expect(body.user.refreshToken).toBeTruthy()
    expect(cookiesOf(res).refresh_token).toBeUndefined()

    // Logout hands back the provider's end-session URL; the app adds its own post-logout redirect.
    const out = await s.app.inject({ method: 'POST', url: '/logout', cookies: { auth_method: 'openid-mobile', openid_id_token: 'the-id-token' } })
    const logout = new URL(out.json().redirect_url)
    expect(logout.origin + logout.pathname).toBe(`${provider.issuer}/logout`)
    expect(Object.fromEntries(logout.searchParams)).toEqual({ client_id: CLIENT_ID, id_token_hint: 'the-id-token' })
  })

  it('sends the web client back to /login after the provider logs it out', async () => {
    await configure()
    const out = await s.app.inject({ method: 'POST', url: '/logout', cookies: { auth_method: 'openid', openid_id_token: 'tok' } })
    expect(Object.fromEntries(new URL(out.json().redirect_url).searchParams)).toEqual({
      post_logout_redirect_uri: 'http://localhost:80/login',
      client_id: CLIENT_ID,
      id_token_hint: 'tok'
    })
    const local = await s.app.inject({ method: 'POST', url: '/logout', cookies: { auth_method: 'local' } })
    expect(local.json()).toEqual({ redirect_url: null })
  })

  it('refuses tokens it cannot verify and users it may not let in', async () => {
    await configure()
    provider.state.signWithRogueKey = true
    expect((await webSignIn('sub-carol')).headers.location).toBe('/login?error=Error%20in%20callback&autoLaunch=0')
    provider.state.signWithRogueKey = false

    // No group claim: refused, and nobody is registered.
    delete provider.state.userinfo.groups
    expect((await webSignIn('sub-carol')).headers.location).toBe('/login?error=Unauthorized&autoLaunch=0')
    provider.state.userinfo.groups = ['nothing-useful']
    expect((await webSignIn('sub-carol')).headers.location).toBe('/login?error=Unauthorized&autoLaunch=0')
    expect(((await api('GET', '/api/users')).json().users as unknown[]).length).toBe(1)

    // Without auto-register an unknown user is refused.
    await api('PATCH', '/api/auth-settings', { authOpenIDAutoRegister: false })
    provider.state.userinfo.groups = ['user']
    expect((await webSignIn('sub-carol')).headers.location).toBe('/login?error=Unauthorized&autoLaunch=0')

    // Matching by username links an existing user, but root may not be made less than admin.
    await api('PATCH', '/api/auth-settings', { authOpenIDMatchExistingBy: 'username' })
    provider.state.userinfo.preferred_username = 'root'
    expect((await webSignIn('sub-root')).headers.location).toBe('/login?error=Unauthorized&autoLaunch=0')
    provider.state.userinfo.groups = ['admin']
    const ok = await webSignIn('sub-root')
    expect(ok.headers.location).toMatch(/^\/login\?setToken=/)
    const root = (await api('GET', `/api/users/${admin.id}`)).json()
    expect(root).toMatchObject({ type: 'root', hasOpenIDLink: true })
  })

  it('applies the advanced permissions claim to users', async () => {
    await configure({ authOpenIDAdvancedPermsClaim: 'absPermissions' })
    provider.state.userinfo.absPermissions = { canDownload: false, canUpload: true, canAccessAllTags: false, allowedTags: ['Kids'] }
    const res = await webSignIn('sub-dave')
    const token = new URL(res.headers.location as string, 'http://localhost').searchParams.get('accessToken')
    const me = (await s.app.inject({ url: '/api/me', headers: { authorization: `Bearer ${token}` } })).json()
    expect(me.permissions).toMatchObject({ download: false, upload: true, accessAllTags: false })
    expect(me.itemTagsSelected).toEqual(['Kids'])
  })

  it('validates the start of a sign-in', async () => {
    expect((await s.app.inject({ url: '/auth/openid?callback=/login' })).body).toBe('OpenID Connect settings are not valid')
    await configure()
    const get = (q: string) => s.app.inject({ url: `/auth/openid?${q}` })
    expect((await get('response_type=token')).body).toBe('Invalid response_type, only code supported')
    expect((await get('redirect_uri=evil://x&code_challenge=c')).body).toBe('Invalid redirect_uri')
    expect((await get('redirect_uri=audiobookshelf://oauth')).body).toBe('code_challenge required for mobile flow (PKCE)')
    expect((await get('redirect_uri=audiobookshelf://oauth&code_challenge=c&code_challenge_method=plain')).body).toBe(
      'Only S256 code_challenge_method method supported'
    )
    expect((await get('state=x&callback=/login')).body).toBe('Invalid state, not allowed on web flow')
    expect((await get('')).json()).toEqual({ message: 'No callback parameter' })
    for (const cb of ['https://evil.example/login', '//evil.example/login', '/%2F/evil.example']) {
      expect((await get(`callback=${encodeURIComponent(cb)}`)).json(), cb).toEqual({ message: 'Invalid callback URL - must be same-origin' })
    }
    // Turning local sign-in off leaves only OpenID.
    await api('PATCH', '/api/auth-settings', { authActiveAuthMethods: ['openid'] })
    expect((await s.app.inject({ method: 'POST', url: '/login', payload: { username: 'root', password: 'secret' } })).statusCode).toBe(500)
  })
})
