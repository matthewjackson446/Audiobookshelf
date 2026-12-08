import jwt from 'jsonwebtoken'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { initAndLogin, startTestServer, type TestServer } from './helpers.js'

const bearer = (t: string) => ({ authorization: `Bearer ${t}` })

describe('sign-in', () => {
  let s: TestServer
  beforeEach(async () => {
    s = await startTestServer()
  })
  afterEach(() => s.close())

  it('initialises once, then reports isInit', async () => {
    await initAndLogin(s)
    expect((await s.app.inject('/status')).json()).toMatchObject({ isInit: true })
    expect((await s.app.inject('/status')).json()).not.toHaveProperty('ConfigPath')
    const again = await s.app.inject({ method: 'POST', url: '/init', payload: { newRoot: { username: 'x', password: 'y' } } })
    expect(again.statusCode).toBe(500)
  })

  it('logs in with the official response shape', async () => {
    await s.app.inject({ method: 'POST', url: '/init', payload: { newRoot: { username: 'Root', password: 'pw' } } })
    const res = await s.app.inject({ method: 'POST', url: '/login', payload: { username: 'root', password: 'pw' } })
    expect(res.statusCode).toBe(200)
    const body = res.json()
    expect(Object.keys(body).sort()).toEqual(['Source', 'ereaderDevices', 'serverSettings', 'user', 'userDefaultLibraryId'])
    expect(body.user).toMatchObject({
      username: 'Root',
      type: 'root',
      email: null,
      mediaProgress: [],
      bookmarks: [],
      seriesHideFromContinueListening: [],
      isActive: true,
      isLocked: false,
      librariesAccessible: [],
      itemTagsSelected: [],
      hasOpenIDLink: false,
      refreshToken: null,
      accessToken: expect.any(String),
      permissions: { download: true, update: true, delete: true, upload: true, accessAllLibraries: true }
    })
    expect(body.user.permissions).not.toHaveProperty('librariesAccessible')
    expect(body.serverSettings).not.toHaveProperty('tokenSecret')
    expect(body.serverSettings).toHaveProperty('timeZone')
    // Browsers get the refresh token as an httpOnly cookie instead.
    const cookie = res.cookies.find((c) => c.name === 'refresh_token')
    expect(cookie).toMatchObject({ httpOnly: true, sameSite: 'Lax', path: '/' })
    expect(jwt.decode(body.user.accessToken)).toMatchObject({ type: 'access', userId: body.user.id, exp: expect.any(Number) })
  })

  it('refuses bad passwords and non-string credentials with 401', async () => {
    await initAndLogin(s)
    expect((await s.app.inject({ method: 'POST', url: '/login', payload: { username: 'root', password: 'nope' } })).statusCode).toBe(401)
    expect((await s.app.inject({ method: 'POST', url: '/login', payload: { username: 'root', password: 5 } })).statusCode).toBe(401)
    expect((await s.app.inject({ method: 'POST', url: '/login', payload: { username: 'nobody', password: 'x' } })).body).toBe('Unauthorized')
  })

  it('accepts form-encoded logins', async () => {
    await initAndLogin(s)
    const res = await s.app.inject({
      method: 'POST',
      url: '/login',
      payload: 'username=root&password=secret',
      headers: { 'content-type': 'application/x-www-form-urlencoded' }
    })
    expect(res.statusCode).toBe(200)
  })

  it('rate-limits repeated failures only', async () => {
    await s.close()
    process.env.RATE_LIMIT_AUTH_MAX = '3'
    s = await startTestServer()
    delete process.env.RATE_LIMIT_AUTH_MAX
    await initAndLogin(s)
    const fail = () => s.app.inject({ method: 'POST', url: '/login', payload: { username: 'root', password: 'bad' } })
    for (let i = 0; i < 3; i++) expect((await fail()).statusCode).toBe(401)
    const blocked = await fail()
    expect(blocked.statusCode).toBe(429)
    expect(blocked.json()).toEqual({ error: 'Too many authentication requests' })
  })

  it('guards /api with bearer and ?token=, and refuses refresh tokens there', async () => {
    const { user } = await initAndLogin(s)
    expect((await s.app.inject('/api/me')).statusCode).toBe(401)
    expect((await s.app.inject({ url: '/api/me', headers: bearer('garbage') })).statusCode).toBe(401)
    expect((await s.app.inject({ url: '/api/me', headers: bearer(user.refreshToken) })).statusCode).toBe(401)
    const me = await s.app.inject({ url: '/api/me', headers: bearer(user.accessToken) })
    expect(me.statusCode).toBe(200)
    expect(me.json()).toMatchObject({ id: user.id, username: 'root' })
    expect((await s.app.inject(`/api/me?token=${user.accessToken}`)).statusCode).toBe(200)
  })

  it('still accepts the old non-expiring user token and flags it', async () => {
    const { user } = await initAndLogin(s)
    const res = await s.app.inject({ method: 'POST', url: '/api/authorize', headers: bearer(user.token) })
    expect(res.statusCode).toBe(200)
    expect(res.json().user.isOldToken).toBe(true)
  })

  it('keeps the old-token flag on the user until an expiring token is used, as upstream does', async () => {
    const { user } = await initAndLogin(s)
    const login = async () =>
      (await s.app.inject({ method: 'POST', url: '/login', payload: { username: 'root', password: 'secret' } })).json().user
    await s.app.inject({ url: '/api/me', headers: bearer(user.token) })
    expect((await login()).isOldToken).toBe(true)
    await s.app.inject({ url: '/api/me', headers: bearer(user.accessToken) })
    expect((await login()).isOldToken).toBeUndefined()
  })

  it('refuses expired access tokens and inactive users', async () => {
    const { user } = await initAndLogin(s)
    const expired = jwt.sign({ userId: user.id, type: 'access', exp: Math.floor(Date.now() / 1000) - 10 }, s.ctx.tokens.secret)
    expect((await s.app.inject({ url: '/api/me', headers: bearer(expired) })).statusCode).toBe(401)
    s.db.prepare('UPDATE users SET isActive = 0').run()
    expect((await s.app.inject({ url: '/api/me', headers: bearer(user.accessToken) })).statusCode).toBe(401)
  })

  it('rotates refresh tokens, with a grace period for the old one', async () => {
    const { user } = await initAndLogin(s)
    const r1 = await s.app.inject({ method: 'POST', url: '/auth/refresh', headers: { 'x-refresh-token': user.refreshToken } })
    expect(r1.statusCode).toBe(200)
    const t1 = r1.json().user
    expect(t1.refreshToken).not.toBe(user.refreshToken)
    expect(t1.accessToken).toEqual(expect.any(String))

    // A client that missed the response retries with the old token and gets the already-rotated one.
    const retry = await s.app.inject({ method: 'POST', url: '/auth/refresh', headers: { 'x-refresh-token': user.refreshToken } })
    expect(retry.json().user.refreshToken).toBe(t1.refreshToken)

    // Once the grace period is over the old token is refused.
    s.db.prepare("UPDATE sessions SET lastRefreshTokenExpiresAt = '2000-01-01 00:00:00.000 +00:00'").run()
    const late = await s.app.inject({ method: 'POST', url: '/auth/refresh', headers: { 'x-refresh-token': user.refreshToken } })
    expect(late.statusCode).toBe(401)
    expect(late.json()).toEqual({ error: 'Invalid refresh token' })
  })

  it('refreshes from the cookie without returning the refresh token', async () => {
    await initAndLogin(s)
    const login = await s.app.inject({ method: 'POST', url: '/login', payload: { username: 'root', password: 'secret' } })
    const cookie = login.cookies.find((c) => c.name === 'refresh_token')!.value
    const res = await s.app.inject({ method: 'POST', url: '/auth/refresh', cookies: { refresh_token: cookie } })
    expect(res.statusCode).toBe(200)
    expect(res.json().user.refreshToken).toBeNull()
    expect(res.cookies.find((c) => c.name === 'refresh_token')?.value).not.toBe(cookie)
  })

  it('needs a refresh token', async () => {
    const res = await s.app.inject({ method: 'POST', url: '/auth/refresh' })
    expect(res.statusCode).toBe(401)
    expect(res.json()).toEqual({ error: 'No refresh token provided' })
  })

  it('logs out one session, or all of them', async () => {
    const a = await initAndLogin(s)
    const b = (await s.app.inject({ method: 'POST', url: '/login', payload: { username: 'root', password: 'secret' }, headers: { 'x-return-tokens': 'true' } })).json()
    const out = await s.app.inject({ method: 'POST', url: '/logout', headers: { 'x-refresh-token': a.user.refreshToken, 'content-type': 'application/json' } })
    expect(out.json()).toEqual({ redirect_url: null })
    expect((await s.app.inject({ method: 'POST', url: '/auth/refresh', headers: { 'x-refresh-token': a.user.refreshToken } })).statusCode).toBe(401)
    expect((await s.app.inject({ method: 'POST', url: '/auth/refresh', headers: { 'x-refresh-token': b.user.refreshToken } })).statusCode).toBe(200)

    const c = (await s.app.inject({ method: 'POST', url: '/login', payload: { username: 'root', password: 'secret' }, headers: { 'x-return-tokens': 'true' } })).json()
    await s.app.inject({ method: 'POST', url: '/logout?allDevices=1', headers: { 'x-refresh-token': c.user.refreshToken } })
    expect(s.db.prepare('SELECT count(*) FROM sessions').pluck().get()).toBe(0)
  })
})

describe('API keys', () => {
  let s: TestServer
  let root: { id: string; accessToken: string }
  beforeEach(async () => {
    s = await startTestServer()
    root = (await initAndLogin(s)).user
  })
  afterEach(() => s.close())

  it('creates, lists, uses, deactivates and deletes a key', async () => {
    const created = await s.app.inject({
      method: 'POST',
      url: '/api/api-keys',
      headers: bearer(root.accessToken),
      payload: { name: 'scripts', userId: root.id, isActive: true }
    })
    expect(created.statusCode).toBe(200)
    const { apiKey } = created.json()
    expect(apiKey).toMatchObject({ name: 'scripts', isActive: true, userId: root.id, user: { id: root.id, username: 'root', type: 'root' } })
    expect(jwt.decode(apiKey.apiKey)).toMatchObject({ type: 'api', keyId: apiKey.id, name: 'scripts' })

    expect((await s.app.inject({ url: '/api/me', headers: bearer(apiKey.apiKey) })).json().id).toBe(root.id)
    const list = await s.app.inject({ url: '/api/api-keys', headers: bearer(root.accessToken) })
    expect(list.json().apiKeys).toHaveLength(1)
    expect(list.json().apiKeys[0]).not.toHaveProperty('apiKey')

    await s.app.inject({ method: 'PATCH', url: `/api/api-keys/${apiKey.id}`, headers: bearer(root.accessToken), payload: { isActive: false } })
    expect((await s.app.inject({ url: '/api/me', headers: bearer(apiKey.apiKey) })).statusCode).toBe(401)

    expect((await s.app.inject({ method: 'DELETE', url: `/api/api-keys/${apiKey.id}`, headers: bearer(root.accessToken) })).body).toBe('OK')
    expect((await s.app.inject({ method: 'DELETE', url: `/api/api-keys/${apiKey.id}`, headers: bearer(root.accessToken) })).statusCode).toBe(404)
  })

  it('deactivates a key once it has expired', async () => {
    const { apiKey } = (
      await s.app.inject({ method: 'POST', url: '/api/api-keys', headers: bearer(root.accessToken), payload: { name: 'k', userId: root.id, isActive: true } })
    ).json()
    const expired = jwt.sign({ keyId: apiKey.id, name: 'k', type: 'api', exp: Math.floor(Date.now() / 1000) - 1 }, s.ctx.tokens.secret)
    expect((await s.app.inject({ url: '/api/me', headers: bearer(expired) })).statusCode).toBe(401)
    expect(s.db.prepare('SELECT isActive FROM apiKeys').pluck().get()).toBe(0)
  })

  it('validates input and is admin-only', async () => {
    const post = (payload: object, token = root.accessToken) =>
      s.app.inject({ method: 'POST', url: '/api/api-keys', headers: bearer(token), payload })
    expect((await post({ userId: root.id })).statusCode).toBe(400)
    expect((await post({ name: 'x', userId: 'missing' })).statusCode).toBe(400)
    expect((await post({ name: 'x', userId: root.id, expiresIn: -5 })).statusCode).toBe(400)

    s.db.prepare("UPDATE users SET type = 'user'").run()
    expect((await s.app.inject({ url: '/api/api-keys', headers: bearer(root.accessToken) })).statusCode).toBe(403)
  })
})
