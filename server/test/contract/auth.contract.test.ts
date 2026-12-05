import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { absDb, dualHarness } from './dual.js'

/**
 * Auth settings and the OpenID routes that need no provider, against the official server. Both run under
 * /audiobookshelf (the official server's default base path). The provider URLs point nowhere: sign-in is only started,
 * never completed (test/oidc.test.ts runs whole sign-ins against a fake provider). The official server's auth
 * settings are put back afterwards; local sign-in stays on throughout.
 */
const enabled = !!absDb && process.env.CONTRACT_AUTH === '1'
const B = '/audiobookshelf'
const PROVIDER = 'http://127.0.0.1:1/oidc'

describe.skipIf(!enabled)('contract: auth settings and OpenID against the official server', () => {
  const h = dualHarness({ ROUTER_BASE_PATH: B })
  const { theirs, mine, both, json } = h
  let original: Record<string, unknown> | null = null

  /**
   * The official server keeps a cleared claim setting as null until it restarts, then reads it back as '' (ours reads
   * '' at once). Either way the claim is off. The host's time zone is left out of settings.
   */
  const claims = (b: any) => {
    const fix = (o: any) => {
      for (const k of ['authOpenIDGroupClaim', 'authOpenIDAdvancedPermsClaim']) if (o && o[k] === null) o[k] = ''
      return o
    }
    if (b && 'serverSettings' in b) {
      // The host's time zone, which differs between the container and here.
      delete b.serverSettings.timeZone
      fix(b.serverSettings)
      return b
    }
    return fix(b)
  }
  const settings = { shape: claims }
  /** Ours adds its own version to /status. */
  const status = { shape: ({ shelfServerVersion: _v, ...b }: any) => b }

  /** Both origins as one, so URLs built from the Host header compare. */
  const origins = (v: string) =>
    v
      .split(new URL(h.details.url).origin)
      .join('ORIGIN')
      .replace(/http:\/\/localhost(:80)?/g, 'ORIGIN')

  beforeAll(async () => {
    original = json(await theirs('GET', `${B}/api/auth-settings`))
  })

  afterAll(async () => {
    if (!original) return
    const { authOpenIDSamplePermissions: _sample, ...rest } = original
    await theirs('PATCH', `${B}/api/auth-settings`, {
      ...rest,
      authActiveAuthMethods: ['local'],
      authOpenIDSubfolderForRedirectURLs: rest.authOpenIDSubfolderForRedirectURLs ?? ''
    })
    await theirs('PATCH', `${B}/api/auth-settings`, { authActiveAuthMethods: rest.authActiveAuthMethods })
  })

  /** Both servers' redirect: status, and Location with origins and the random values made comparable. */
  async function redirect(url: string, o: { cookies?: string; random?: string[] } = {}) {
    const headers = o.cookies ? { cookie: o.cookies } : {}
    const t = await theirs('GET', url, undefined, headers)
    const m = await mine('GET', url, undefined, headers)
    expect(m.status, `${url}: ${m.body.toString().slice(0, 200)}`).toBe(t.status)
    const shape = (r: typeof t) => {
      if (r.status !== 302) return { body: r.body.toString(), type: r.headers['content-type'] }
      const loc = new URL(origins(r.headers.location!), 'http://relative')
      const params = Object.fromEntries([...loc.searchParams].map(([k, v]) => [k, origins(v)]))
      for (const k of o.random ?? []) if (params[k]) params[k] = `<${params[k].length} chars>`
      const cookies = (r.headers['set-cookie'] ?? '')
        .match(/(?:^|, )([\w.]+)=/g)
        ?.map((c) => c.replace(/^, /, '').slice(0, -1))
        .sort()
      return { where: `${loc.origin}${loc.pathname}`, params, cookies }
    }
    expect(shape(m), url).toEqual(shape(t))
    return { t, m }
  }

  it('reads and validates auth settings', async () => {
    await both('GET', `${B}/api/auth-settings`, undefined, settings)
    // Every kind of bad value is skipped.
    await both(
      'PATCH',
      `${B}/api/auth-settings`,
      {
        authActiveAuthMethods: ['nope'],
        authOpenIDAutoLaunch: 'yes',
        authOpenIDButtonText: 5,
        authOpenIDMobileRedirectURIs: ['not a uri'],
        authOpenIDGroupClaim: { a: 1 }
      },
      settings
    )
    await both('PATCH', `${B}/api/auth-settings`, { authOpenIDMobileRedirectURIs: ['*', 'audiobookshelf://oauth'] }, settings)
    await both('PATCH', `${B}/api/auth-settings`, [], settings)
    await both('PATCH', `${B}/api/auth-settings`, 'text', { ...settings, headers: { 'content-type': 'text/plain' } })
    await both('GET', `${B}/api/auth-settings`, undefined, settings)
  })

  it('saves an OpenID configuration and turns it on', async () => {
    await both(
      'PATCH',
      `${B}/api/auth-settings`,
      {
        authOpenIDIssuerURL: PROVIDER,
        authOpenIDAuthorizationURL: `${PROVIDER}/authorize?prompt=login`,
        authOpenIDTokenURL: `${PROVIDER}/token`,
        authOpenIDUserInfoURL: `${PROVIDER}/userinfo`,
        authOpenIDJwksURL: `${PROVIDER}/jwks`,
        authOpenIDLogoutURL: `${PROVIDER}/logout?ui_locales=en`,
        authOpenIDClientID: 'shelf',
        authOpenIDClientSecret: 'secret',
        authOpenIDButtonText: 'Sign in with SSO',
        authOpenIDAutoLaunch: false,
        authOpenIDAutoRegister: true,
        authOpenIDMatchExistingBy: '',
        authOpenIDMobileRedirectURIs: ['audiobookshelf://oauth', 'shelf.app://cb/path'],
        authOpenIDGroupClaim: 'groups',
        authOpenIDAdvancedPermsClaim: '',
        authOpenIDSubfolderForRedirectURLs: B,
        authLoginCustomMessage: '<b>Hello</b><script>alert(1)</script>'
      },
      settings
    )
    await both('PATCH', `${B}/api/auth-settings`, { authOpenIDButtonText: 'Sign in with SSO' }, settings)
    await both('PATCH', `${B}/api/auth-settings`, { authActiveAuthMethods: ['openid', 'local'] }, settings)
    await both('GET', `${B}/api/auth-settings`, undefined, settings)
    await both('GET', `${B}/status`, undefined, status)
  })

  it('starts the web and mobile sign-ins', async () => {
    await redirect(`${B}/auth/openid?callback=${encodeURIComponent(`${B}/login`)}`, { random: ['state', 'code_challenge'] })
    await redirect(`${B}/auth/openid?callback=${encodeURIComponent(`${B}/login`)}&state=x`)
    await redirect(`${B}/auth/openid?callback=${encodeURIComponent('/elsewhere')}`)
    await redirect(`${B}/auth/openid?callback=${encodeURIComponent('https://evil.example/audiobookshelf/login')}`)
    await redirect(`${B}/auth/openid`)
    await redirect(`${B}/auth/openid?response_type=token`)
    await redirect(`${B}/auth/openid?redirect_uri=${encodeURIComponent('evil://x')}&code_challenge=c`)
    await redirect(`${B}/auth/openid?redirect_uri=${encodeURIComponent('audiobookshelf://oauth')}`)
    await redirect(`${B}/auth/openid?redirect_uri=${encodeURIComponent('audiobookshelf://oauth')}&code_challenge=c&code_challenge_method=plain`)
    const mobile = `${B}/auth/openid?response_type=code&redirect_uri=${encodeURIComponent('shelf.app://cb/path')}&code_challenge=abc123&state=contract-state`
    await redirect(mobile)
    // The provider sends the browser back to mobile-redirect, which hands the code to the app, once.
    await redirect(`${B}/auth/openid/mobile-redirect?code=a%20code&state=contract-state`)
    await redirect(`${B}/auth/openid/mobile-redirect?code=a%20code&state=contract-state`)
    await redirect(`${B}/auth/openid/mobile-redirect`)
  })

  it('refuses callbacks without a sign-in session', async () => {
    const t = await theirs('GET', `${B}/auth/openid/callback?code=x&state=y`)
    const m = await mine('GET', `${B}/auth/openid/callback?code=x&state=y`)
    expect(m.status).toBe(t.status)
    // The official server sends the browser to /login without its base path, which it then adds; ours has no such rewrite.
    expect(m.headers.location).toBe(`${B}${t.headers.location}`)
    await redirect(`${B}/auth/openid/callback?code=x&state=y&code_verifier=v`)
    await redirect(`${B}/auth/openid/callback?code=x&state=y`, { cookies: 'auth_method=openid-mobile' })
  })

  it('looks up issuer configuration for admins', async () => {
    await both('GET', `${B}/auth/openid/config`)
    await both('GET', `${B}/auth/openid/config?issuer=${encodeURIComponent('not a url')}`)
    await both('GET', `${B}/auth/openid/config?issuer=${encodeURIComponent('http://127.0.0.1:1/')}`)
    await both('GET', `${B}/auth/openid/config?issuer=x`, undefined, { headers: { authorization: 'Bearer nope' } })
  })

  it('logs out through the provider', async () => {
    for (const method of ['openid', 'openid-mobile', 'local']) {
      const headers = { cookie: `auth_method=${method}; openid_id_token=the.id.token` }
      const t = json(await theirs('POST', `${B}/logout`, undefined, headers))
      const m = json(await mine('POST', `${B}/logout`, undefined, headers))
      const url = (r: any) => r.redirect_url && origins(decodeURIComponent(r.redirect_url))
      expect({ method, url: url(m) }).toEqual({ method, url: url(t) })
    }
  })

  it('turns OpenID off again', async () => {
    await both('PATCH', `${B}/api/auth-settings`, { authActiveAuthMethods: ['local'] }, settings)
    await both('GET', `${B}/status`, undefined, status)
    // A deliberate difference: the official server still starts a sign-in its callback cannot finish; ours refuses.
    const url = `${B}/auth/openid?callback=${encodeURIComponent(`${B}/login`)}`
    expect((await theirs('GET', url)).status).toBe(302)
    const m = await mine('GET', url)
    expect([m.status, m.body.toString()]).toEqual([500, 'OpenID Connect is not enabled'])
  })
})
