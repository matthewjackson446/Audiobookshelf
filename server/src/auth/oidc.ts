// Talevault Server: an Audiobookshelf-compatible server.
// Ported from Audiobookshelf's OidcAuthStrategy and the OpenID parts of Auth.js and models/User.js
// (https://github.com/advplyr/audiobookshelf), GPL-3.0. Changes: the OpenID Connect client is our own (discovery,
// PKCE, the code exchange, ID token checks against the provider's JWKS with node:crypto, userinfo) instead of
// openid-client and passport, and the sign-in session is a small in-memory store instead of express-session.
import crypto from 'node:crypto'
import querystring from 'node:querystring'
import type { FastifyRequest } from 'fastify'
import type { Db } from '../db/index.js'
import type { ServerSettings } from '../db/settings.js'
import { defaultPermissionsForType, users, type User, type UserType } from '../models/user.js'

const HTTP_TIMEOUT = 10_000
const TEN_MINUTES = 10 * 60 * 1000

/** An error from the provider or from checking its answer; `unauthorized` is the provider refusing the user. */
export class OidcError extends Error {
  constructor(
    message: string,
    readonly unauthorized = false
  ) {
    super(message)
  }
}

/** Settings.isOpenIDAuthSettingsValid. */
export function openIdSettingsValid(s: ServerSettings) {
  return !!(
    s.authOpenIDIssuerURL &&
    s.authOpenIDAuthorizationURL &&
    s.authOpenIDTokenURL &&
    s.authOpenIDUserInfoURL &&
    s.authOpenIDJwksURL &&
    s.authOpenIDClientID &&
    s.authOpenIDClientSecret &&
    s.authOpenIDTokenSigningAlgorithm
  )
}

export function oidcScope(s: ServerSettings) {
  let scope = 'openid profile email'
  if (s.authOpenIDGroupClaim) scope += ' ' + s.authOpenIDGroupClaim
  if (s.authOpenIDAdvancedPermsClaim) scope += ' ' + s.authOpenIDAdvancedPermsClaim
  return scope
}

/** getRequestOrigin: the scheme (trusting x-forwarded-proto) and Host header. */
export function requestOrigin(req: FastifyRequest) {
  const xfp = String(req.headers['x-forwarded-proto'] || '').toLowerCase()
  const secure =
    req.protocol === 'https' ||
    xfp === 'https' ||
    xfp
      .split(',')
      .map((s) => s.trim())
      .includes('https')
  return `${secure ? 'https' : 'http'}://${req.headers.host}`
}

const base64url = (b: Buffer) => b.toString('base64url')
export const randomToken = () => base64url(crypto.randomBytes(32))
export const codeChallengeFor = (verifier: string) => base64url(crypto.createHash('sha256').update(verifier).digest())

/** A TTL map: openid-client's sign-in session and upstream's openIdAuthSession LRU (10 minutes). */
export class ExpiringMap<V> {
  private readonly map = new Map<string, { value: V; expires: number }>()
  constructor(private readonly ttl = TEN_MINUTES) {}
  get(key: string): V | undefined {
    const e = this.map.get(key)
    if (!e) return undefined
    if (e.expires < Date.now()) {
      this.map.delete(key)
      return undefined
    }
    return e.value
  }
  has(key: string) {
    return this.get(key) !== undefined
  }
  set(key: string, value: V) {
    // Expired entries are swept as new ones arrive, so the map cannot grow without bound.
    const now = Date.now()
    for (const [k, e] of this.map) if (e.expires < now) this.map.delete(k)
    this.map.set(key, { value, expires: now + this.ttl })
  }
  delete(key: string) {
    this.map.delete(key)
  }
}

/** What /auth/openid keeps for /auth/openid/callback (openid-client's session entry). */
export interface OidcSession {
  state: string
  response_type: 'code'
  code_verifier?: string
  /** The mobile app's redirect_uri, when it started the flow. */
  mobile?: string
  /** The redirect_uri the provider was given; sent again with the code. */
  sso_redirect_uri: string
}

async function fetchJson(url: string, init: RequestInit = {}): Promise<{ status: number; body: any }> {
  const res = await fetch(url, { ...init, signal: AbortSignal.timeout(HTTP_TIMEOUT), headers: { accept: 'application/json', ...(init.headers || {}) } })
  const text = await res.text()
  let body: any = null
  try {
    body = text ? JSON.parse(text) : null
  } catch {
    body = text
  }
  return { status: res.status, body }
}

/** The provider's authorization URL, with parameters in openid-client's order. */
export function authorizationUrl(s: ServerSettings, params: { redirect_uri: string; state: string; code_challenge: string; code_challenge_method: string }) {
  const url = new URL(s.authOpenIDAuthorizationURL!)
  const all: Record<string, string> = {
    client_id: s.authOpenIDClientID!,
    scope: oidcScope(s),
    response_type: 'code',
    redirect_uri: params.redirect_uri,
    state: params.state,
    code_challenge: params.code_challenge,
    code_challenge_method: params.code_challenge_method
  }
  for (const [k, v] of Object.entries(all)) url.searchParams.set(k, v)
  return url.toString()
}

/** openid-client's endSessionUrl: the logout endpoint with post_logout_redirect_uri, client_id and id_token_hint. */
export function endSessionUrl(s: ServerSettings, idTokenHint: string | undefined, postLogoutRedirectUri: string | null) {
  if (!s.authOpenIDLogoutURL) return null
  const target = new URL(s.authOpenIDLogoutURL)
  const query: Record<string, string> = Object.fromEntries(target.searchParams)
  if (postLogoutRedirectUri != null && query.post_logout_redirect_uri === undefined) query.post_logout_redirect_uri = postLogoutRedirectUri
  if (query.client_id === undefined && s.authOpenIDClientID) query.client_id = s.authOpenIDClientID
  if (query.id_token_hint === undefined && idTokenHint) query.id_token_hint = idTokenHint
  target.search = querystring.stringify(query)
  return target.toString()
}

/** /auth/openid/config: the provider's discovery document, trimmed to what the settings page fills in. */
export async function getIssuerConfig(issuerUrl: string): Promise<Record<string, unknown> | { status: number; error: string }> {
  if (issuerUrl.endsWith('/')) issuerUrl = issuerUrl.slice(0, -1)
  let configUrl: URL
  try {
    configUrl = new URL(`${issuerUrl}/.well-known/openid-configuration`)
    if (!configUrl.pathname.endsWith('/.well-known/openid-configuration')) throw new Error('Invalid pathname')
  } catch {
    return { status: 400, error: "Invalid request. Query param 'issuer' is invalid" }
  }
  try {
    const { status, body: data } = await fetchJson(configUrl.toString())
    if (status < 200 || status >= 300 || !data || typeof data !== 'object') throw new Error(`Status ${status}`)
    return {
      issuer: data.issuer,
      authorization_endpoint: data.authorization_endpoint,
      token_endpoint: data.token_endpoint,
      userinfo_endpoint: data.userinfo_endpoint,
      end_session_endpoint: data.end_session_endpoint,
      jwks_uri: data.jwks_uri,
      id_token_signing_alg_values_supported: data.id_token_signing_alg_values_supported
    }
  } catch {
    return { status: 400, error: 'Failed to get openid configuration' }
  }
}

// ---------- The ID token ----------

type Jwk = Record<string, unknown> & { kty?: string; kid?: string; use?: string; alg?: string }

const ALGS: Record<string, { kty: string; hash: string | null; pss?: boolean; ecdsa?: boolean; hmac?: boolean }> = {
  RS256: { kty: 'RSA', hash: 'sha256' },
  RS384: { kty: 'RSA', hash: 'sha384' },
  RS512: { kty: 'RSA', hash: 'sha512' },
  PS256: { kty: 'RSA', hash: 'sha256', pss: true },
  PS384: { kty: 'RSA', hash: 'sha384', pss: true },
  PS512: { kty: 'RSA', hash: 'sha512', pss: true },
  ES256: { kty: 'EC', hash: 'sha256', ecdsa: true },
  ES384: { kty: 'EC', hash: 'sha384', ecdsa: true },
  ES512: { kty: 'EC', hash: 'sha512', ecdsa: true },
  EdDSA: { kty: 'OKP', hash: null },
  HS256: { kty: 'oct', hash: 'sha256', hmac: true },
  HS384: { kty: 'oct', hash: 'sha384', hmac: true },
  HS512: { kty: 'oct', hash: 'sha512', hmac: true }
}

/** The provider's signing keys, fetched once and again when a token names a key not seen yet. */
class JwksCache {
  private keys: Jwk[] | null = null
  private uri: string | null = null

  async find(uri: string, kid: string | undefined, kty: string): Promise<Jwk[]> {
    const pick = () => (this.keys || []).filter((k) => k.kty === kty && (!k.use || k.use === 'sig') && (kid === undefined || k.kid === kid))
    if (this.uri === uri && pick().length) return pick()
    const { status, body } = await fetchJson(uri)
    if (status !== 200 || !Array.isArray(body?.keys)) throw new OidcError(`Failed to fetch JWKS (status ${status})`)
    this.keys = body.keys
    this.uri = uri
    return pick()
  }

  clear() {
    this.keys = null
    this.uri = null
  }
}

const jwks = new JwksCache()
export const clearJwksCache = () => jwks.clear()

function decodePart(part: string | undefined) {
  if (!part) throw new OidcError('Invalid JWT')
  try {
    return JSON.parse(Buffer.from(part, 'base64url').toString('utf8'))
  } catch {
    throw new OidcError('Invalid JWT')
  }
}

/** Checks an ID token the way openid-client's validateIdToken does for the code flow, and returns its claims. */
export async function verifyIdToken(s: ServerSettings, idToken: string, accessToken: string | undefined): Promise<Record<string, any>> {
  const parts = idToken.split('.')
  if (parts.length !== 3) throw new OidcError('Invalid JWT')
  const header = decodePart(parts[0])
  const claims = decodePart(parts[1])
  const expectedAlg = s.authOpenIDTokenSigningAlgorithm
  if (header.alg !== expectedAlg) throw new OidcError(`unexpected JWT alg received, expected ${expectedAlg}, got: ${header.alg}`)
  const spec = ALGS[expectedAlg]
  if (!spec) throw new OidcError(`Unsupported JWT alg ${expectedAlg}`)

  const data = Buffer.from(`${parts[0]}.${parts[1]}`)
  const sig = Buffer.from(parts[2]!, 'base64url')
  let valid = false
  if (spec.hmac) {
    const mac = crypto.createHmac(spec.hash!, s.authOpenIDClientSecret!).update(data).digest()
    valid = mac.length === sig.length && crypto.timingSafeEqual(mac, sig)
  } else {
    const candidates = await jwks.find(s.authOpenIDJwksURL!, header.kid, spec.kty)
    if (!candidates.length) throw new OidcError("no valid key found in issuer's jwks_uri for key parameters")
    for (const jwk of candidates) {
      try {
        const key = crypto.createPublicKey({ key: jwk as crypto.JsonWebKeyInput['key'], format: 'jwk' })
        const opts: crypto.VerifyKeyObjectInput | crypto.VerifyPublicKeyInput = spec.pss
          ? { key, padding: crypto.constants.RSA_PKCS1_PSS_PADDING, saltLength: crypto.constants.RSA_PSS_SALTLEN_DIGEST }
          : spec.ecdsa
            ? { key, dsaEncoding: 'ieee-p1363' }
            : { key }
        if (crypto.verify(spec.hash, data, opts, sig)) {
          valid = true
          break
        }
      } catch {
        /* a key that does not load or fit: try the next */
      }
    }
  }
  if (!valid) throw new OidcError('failed to validate JWT signature')

  const now = Math.floor(Date.now() / 1000)
  if (claims.iss !== s.authOpenIDIssuerURL) throw new OidcError(`unexpected iss value, expected ${s.authOpenIDIssuerURL}, got: ${claims.iss}`)
  if (typeof claims.iat !== 'number') throw new OidcError('JWT iat claim must be a JSON numeric value')
  if (typeof claims.exp !== 'number') throw new OidcError('JWT exp claim must be a JSON numeric value')
  if (claims.exp <= now) throw new OidcError(`JWT expired, now ${now}, exp ${claims.exp}`)
  if (claims.nbf !== undefined && (typeof claims.nbf !== 'number' || claims.nbf > now)) throw new OidcError(`JWT not active yet, now ${now}, nbf ${claims.nbf}`)
  const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud]
  if (!aud.includes(s.authOpenIDClientID)) throw new OidcError(`aud mismatch, expected ${s.authOpenIDClientID}, got: ${claims.aud}`)
  if (aud.length > 1 && claims.azp !== undefined && claims.azp !== s.authOpenIDClientID) throw new OidcError(`azp mismatch, got: ${claims.azp}`)
  if (typeof claims.sub !== 'string' || !claims.sub) throw new OidcError('missing required JWT property sub')
  if (claims.at_hash && accessToken && spec.hash) {
    const digest = crypto.createHash(spec.hash).update(accessToken).digest()
    if (base64url(digest.subarray(0, digest.length / 2)) !== claims.at_hash) throw new OidcError('at_hash mismatch')
  }
  return claims
}

/** The authorization code for tokens (client_secret_basic, as openid-client's default), then the checked ID token and userinfo. */
export async function completeCodeFlow(
  s: ServerSettings,
  session: OidcSession,
  query: Record<string, string | undefined>
): Promise<{ idToken: string; userinfo: Record<string, any> }> {
  if (query.error) {
    // openid-client fails (401) on a provider refusal and errors (500) on server_error and invalid_*.
    const refusal = query.error !== 'server_error' && !query.error.startsWith('invalid')
    throw new OidcError(`${query.error}${query.error_description ? ` (${query.error_description})` : ''}`, refusal)
  }
  if (query.state !== session.state) throw new OidcError(`state mismatch, expected ${session.state}, got: ${query.state}`)
  if (query.iss !== undefined && query.iss !== s.authOpenIDIssuerURL) throw new OidcError(`iss mismatch, expected ${s.authOpenIDIssuerURL}, got: ${query.iss}`)
  if (!query.code) throw new OidcError('code missing from response')

  const form = (v: string) => encodeURIComponent(v).replace(/%20/g, '+')
  const basic = Buffer.from(`${form(s.authOpenIDClientID!)}:${form(s.authOpenIDClientSecret!)}`).toString('base64')
  const body = new URLSearchParams({ grant_type: 'authorization_code', code: query.code, redirect_uri: session.sso_redirect_uri })
  if (session.code_verifier) body.set('code_verifier', session.code_verifier)
  const token = await fetchJson(s.authOpenIDTokenURL!, {
    method: 'POST',
    headers: { authorization: `Basic ${basic}`, 'content-type': 'application/x-www-form-urlencoded' },
    body: body.toString()
  })
  if (token.status !== 200 || !token.body || typeof token.body !== 'object') {
    const err = token.body?.error
    throw new OidcError(err ? `${err}${token.body.error_description ? ` (${token.body.error_description})` : ''}` : `expected 200 OK, got: ${token.status}`)
  }
  const { id_token: idToken, access_token: accessToken } = token.body as { id_token?: string; access_token?: string }
  if (!idToken) throw new OidcError('id_token not present in TokenSet')
  const claims = await verifyIdToken(s, idToken, accessToken)
  if (!accessToken) throw new OidcError('access_token not present in TokenSet')

  const info = await fetchJson(s.authOpenIDUserInfoURL!, { headers: { authorization: `Bearer ${accessToken}` } })
  if (info.status !== 200 || !info.body || typeof info.body !== 'object') throw new OidcError(`userinfo request failed (status ${info.status})`)
  if (info.body.sub !== claims.sub) throw new OidcError(`userinfo sub mismatch, expected ${claims.sub}, got: ${info.body.sub}`)
  return { idToken, userinfo: info.body }
}

// ---------- Users ----------

/** User.permissionMapping: the advanced permissions claim's keys and the permissions they set. */
const PERMISSION_MAPPING: Record<string, string> = {
  canDownload: 'download',
  canUpload: 'upload',
  canDelete: 'delete',
  canUpdate: 'update',
  canAccessExplicitContent: 'accessExplicitContent',
  canAccessAllLibraries: 'accessAllLibraries',
  canAccessAllTags: 'accessAllTags',
  canCreateEReader: 'createEreader',
  tagsAreDenylist: 'selectedTagsNotAccessible',
  allowedLibraries: 'librariesAccessible',
  allowedTags: 'itemTagsSelected'
}

/** User.getSampleAbsPermissions: shown on the settings page as an example of the claim. */
export function sampleAbsPermissions() {
  const sample: Record<string, unknown> = {}
  for (const key of Object.keys(PERMISSION_MAPPING)) {
    if (key === 'allowedLibraries') sample[key] = ['5406ba8a-16e1-451d-96d7-4931b0a0d966', '918fd848-7c1d-4a02-818a-847435a879ca']
    else if (key === 'allowedTags') sample[key] = ['ExampleTag', 'AnotherTag', 'ThirdTag']
    else sample[key] = false
  }
  return JSON.stringify(sample, null, 2)
}

const fromRowId = (db: Db, id: string | undefined) => (id ? users.byId(db, id) : null)

/** User.findUserFromOpenIdUserInfo: by sub, else by email or username as the settings say (then linked). */
export function findUserFromOpenIdUserInfo(db: Db, s: ServerSettings, userinfo: Record<string, any>): User | null | { error: string } {
  const bySub = db.prepare(`SELECT id FROM users WHERE extraData->>'authOpenIDSub' = ? LIMIT 1`).pluck().get(userinfo.sub) as string | undefined
  if (bySub) return fromRowId(db, bySub)

  let user: User | null = null
  if (s.authOpenIDMatchExistingBy === 'email') {
    if (!userinfo.email) return { error: 'No email in userinfo' }
    if (userinfo.email_verified === false) return { error: 'Email not verified' }
    const id = db.prepare('SELECT id FROM users WHERE lower(email) = lower(?) LIMIT 1').pluck().get(String(userinfo.email)) as string | undefined
    user = fromRowId(db, id)
    if (user?.extraData?.authOpenIDSub) return { error: 'User already linked to a different OpenID subject' }
  } else if (s.authOpenIDMatchExistingBy === 'username') {
    const username = userinfo.preferred_username || userinfo.username
    if (!username) return { error: 'No username in userinfo' }
    user = users.byUsername(db, String(username))
    if (user?.extraData?.authOpenIDSub) return { error: 'User already linked to a different OpenID subject' }
  }
  if (!user) return null
  if (!user.isActive) return user
  user.extraData = { ...(user.extraData || {}), authOpenIDSub: userinfo.sub }
  users.save(db, user)
  return user
}

/** User.createUserFromOpenIdUserInfo. */
export function createUserFromOpenIdUserInfo(db: Db, userinfo: Record<string, any>, legacyToken: (u: { id: string; username: string }) => string): User {
  const id = crypto.randomUUID()
  const username = String(userinfo.preferred_username || userinfo.name || userinfo.sub)
  return users.insert(db, {
    id,
    type: 'user',
    username,
    email: userinfo.email && userinfo.email_verified ? String(userinfo.email) : null,
    pash: null,
    token: legacyToken({ id, username }),
    isActive: true,
    permissions: defaultPermissionsForType('user'),
    bookmarks: [],
    extraData: { authOpenIDSub: userinfo.sub, seriesHideFromContinueListening: [] }
  } as Parameters<typeof users.insert>[1])
}

/** OidcAuthStrategy.setUserGroup: the group claim sets the user's type (root stays root, but only as admin). */
export function setUserGroup(db: Db, s: ServerSettings, user: User, userinfo: Record<string, any>) {
  const claim = s.authOpenIDGroupClaim
  if (!claim) return
  if (!userinfo[claim]) throw new OidcError(`Group claim ${claim} not found in userinfo`)
  const groups = (Array.isArray(userinfo[claim]) ? userinfo[claim] : []).map((g: unknown) => String(g).toLowerCase())
  const type = (['admin', 'user', 'guest'] as const).find((r) => groups.includes(r))
  if (!type) throw new OidcError(`No valid group found in userinfo: ${JSON.stringify(userinfo[claim], null, 2)}`)
  if (user.type === 'root') {
    if (type !== 'admin') throw new OidcError(`Root user "${user.username}" cannot be downgraded to ${type}. Denying login.`)
    return
  }
  if (user.type !== type) {
    user.type = type as UserType
    users.save(db, user)
  }
}

/** OidcAuthStrategy.updateUserPermissions with User.updatePermissionsFromExternalJSON. Returns whether anything changed. */
export function updateUserPermissions(db: Db, s: ServerSettings, user: User, userinfo: Record<string, any>): boolean {
  const claim = s.authOpenIDAdvancedPermsClaim
  if (!claim || user.type === 'admin' || user.type === 'root') return false
  const abs = userinfo[claim]
  if (!abs) throw new OidcError(`Advanced permissions claim ${claim} not found in userinfo`)
  const perms = (user.permissions || {}) as unknown as Record<string, unknown>
  let changed = false
  for (const key of Object.keys(abs)) {
    const permKey = PERMISSION_MAPPING[key]
    if (!permKey) throw new OidcError(`Unexpected permission property: ${key}`)
    if (permKey !== 'librariesAccessible' && permKey !== 'itemTagsSelected' && perms[permKey] !== !!abs[key]) {
      perms[permKey] = !!abs[key]
      changed = true
    }
  }
  const listed = (permKey: string, absKey: string, allKey: string) => {
    const current = (perms[permKey] as string[]) || []
    if (perms[allKey]) {
      if (current.length) {
        perms[permKey] = []
        changed = true
      }
    } else if (abs[absKey]?.length && abs[absKey].join(',') !== current.join(',')) {
      if (abs[absKey].some((v: unknown) => typeof v !== 'string')) throw new OidcError(`Invalid permission property "${absKey}", expecting array of strings`)
      perms[permKey] = abs[absKey]
      changed = true
    }
  }
  listed('librariesAccessible', 'allowedLibraries', 'accessAllLibraries')
  listed('itemTagsSelected', 'allowedTags', 'accessAllTags')
  if (changed) {
    user.permissions = perms as unknown as User['permissions']
    users.save(db, user)
  }
  return changed
}
