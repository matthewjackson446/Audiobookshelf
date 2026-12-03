// Minimal fetch wrapper: adds the bearer token, refreshes it once on a 401,
// and sends the user back to the login page when the session cannot be renewed.

type TokenSource = {
  getToken: () => string | null
  setToken: (token: string | null) => void
  onAuthLost: () => void
}

let auth: TokenSource | null = null
let refreshing: Promise<string | null> | null = null

export function configureAuth(source: TokenSource) {
  auth = source
}

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string
  ) {
    super(message)
  }
}

async function refreshToken(): Promise<string | null> {
  // The refresh token is an httpOnly cookie set by /login, so this only works same-origin.
  const res = await fetch('/auth/refresh', { method: 'POST', credentials: 'include' })
  if (!res.ok) return null
  const data = await res.json().catch(() => null)
  return data?.user?.accessToken ?? null
}

export interface RequestOptions extends Omit<RequestInit, 'body'> {
  body?: unknown
  /** Skip the refresh-and-retry step (used by auth endpoints). */
  noRetry?: boolean
}

/** True when the request never reached the server (offline, DNS, connection refused). */
export function isNetworkError(e: unknown) {
  return e instanceof TypeError
}

/**
 * fetch() with the bearer token, refreshing it once on a 401.
 * Returns the raw Response (for streaming downloads); throws only on network errors.
 */
export async function authFetch(path: string, init: RequestInit = {}, noRetry = false): Promise<Response> {
  const send = (token: string | null) =>
    fetch(path, {
      credentials: 'include',
      ...init,
      headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...init.headers }
    })

  let res = await send(auth?.getToken() ?? null)

  if (res.status === 401 && !noRetry && auth) {
    refreshing ??= refreshToken().finally(() => (refreshing = null))
    const newToken = await refreshing
    if (newToken) {
      auth.setToken(newToken)
      res = await send(newToken)
    }
    if (res.status === 401) {
      auth.onAuthLost()
    }
  }
  return res
}

export async function request<T>(path: string, opts: RequestOptions = {}): Promise<T> {
  const { body, noRetry, headers, ...rest } = opts
  const res = await authFetch(
    path,
    {
      ...rest,
      headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...headers },
      body: body !== undefined ? JSON.stringify(body) : undefined
    },
    noRetry
  )

  if (!res.ok) {
    const text = await res.text().catch(() => '')
    throw new ApiError(res.status, text || res.statusText)
  }
  const type = res.headers.get('content-type') || ''
  return (type.includes('application/json') ? res.json() : res.text()) as Promise<T>
}

export const get = <T>(path: string) => request<T>(path)
export const post = <T>(path: string, body?: unknown, opts: RequestOptions = {}) => request<T>(path, { ...opts, method: 'POST', body })
