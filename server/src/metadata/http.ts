import http from 'node:http'
import https from 'node:https'
import zlib from 'node:zlib'

/**
 * The GET that the official server's metadata providers make with axios 0.27, for the copies in
 * vendor/abs/metadata. Like axios there:
 * - No SSRF guard (custom metadata providers often live on the local network).
 * - `http_proxy`/`https_proxy` (or upper case) and `no_proxy` are honoured: the request goes in plain to the proxy
 *   with the full URL as its path, the way axios 0.27 sends it, so an https lookup is not tunnelled.
 * - Up to 5 redirects are followed; gzip and deflate bodies are unpacked; a JSON body is parsed (anything else is
 *   left as text); a status outside 2xx rejects with `error.response`.
 */
export interface AxiosLikeRequest {
  url: string
  headers?: Record<string, string>
  /** ms; 0 for none. */
  timeout?: number
}
export interface AxiosLikeResponse {
  status: number
  headers: http.IncomingHttpHeaders
  data: unknown
}
export class AxiosLikeError extends Error {
  code?: string
  response?: AxiosLikeResponse
}

const MAX_REDIRECTS = 5
const VERSION_UA = 'axios/0.27.2'

/** axios 0.27's environment proxy lookup for a URL, or null. */
export function proxyFor(url: URL, env = process.env): URL | null {
  const name = `${url.protocol.slice(0, -1)}_proxy`
  const value = env[name] || env[name.toUpperCase()]
  if (!value) return null
  const noProxy = env.no_proxy || env.NO_PROXY
  if (noProxy) {
    const skip = noProxy
      .split(',')
      .map((s) => s.trim())
      .some((entry) => {
        if (!entry) return false
        if (entry === '*') return true
        if (entry[0] === '.' && url.hostname.slice(url.hostname.length - entry.length) === entry) return true
        return url.hostname === entry
      })
    if (skip) return null
  }
  try {
    return new URL(value)
  } catch {
    return null
  }
}

function once(req: AxiosLikeRequest, target: URL): Promise<{ res: http.IncomingMessage; body: Buffer }> {
  return new Promise((resolve, reject) => {
    const headers: Record<string, string> = { Accept: 'application/json, text/plain, */*', 'User-Agent': VERSION_UA, ...req.headers }
    const proxy = proxyFor(target)
    let options: https.RequestOptions
    let transport: typeof http | typeof https
    if (proxy) {
      headers.host = target.host
      if (proxy.username) headers['Proxy-Authorization'] = 'Basic ' + Buffer.from(`${decodeURIComponent(proxy.username)}:${decodeURIComponent(proxy.password)}`).toString('base64')
      transport = proxy.protocol === 'https:' ? https : http
      options = { hostname: proxy.hostname, port: proxy.port || (proxy.protocol === 'https:' ? 443 : 80), path: target.href, method: 'GET', headers }
    } else {
      transport = target.protocol === 'https:' ? https : http
      options = { hostname: target.hostname, port: target.port || undefined, path: target.pathname + target.search, method: 'GET', headers }
    }
    const request = transport.request(options, (res) => {
      const chunks: Buffer[] = []
      let stream: NodeJS.ReadableStream = res
      const encoding = String(res.headers['content-encoding'] || '').toLowerCase()
      if (res.statusCode !== 204 && ['gzip', 'x-gzip', 'compress', 'deflate'].includes(encoding)) stream = res.pipe(zlib.createUnzip())
      stream.on('data', (c: Buffer) => chunks.push(c))
      stream.on('end', () => resolve({ res, body: Buffer.concat(chunks) }))
      stream.on('error', reject)
    })
    if (req.timeout) {
      request.setTimeout(req.timeout, () => {
        const err = new AxiosLikeError(`timeout of ${req.timeout}ms exceeded`)
        err.code = 'ECONNABORTED'
        request.destroy(err)
      })
    }
    request.on('error', reject)
    request.end()
  })
}

export async function axiosGet(req: AxiosLikeRequest): Promise<AxiosLikeResponse> {
  let target = new URL(req.url)
  for (let redirects = 0; ; redirects++) {
    const { res, body } = await once(req, target)
    const status = res.statusCode ?? 0
    if (status >= 300 && status < 400 && res.headers.location) {
      if (redirects >= MAX_REDIRECTS) {
        const err = new AxiosLikeError('Maximum number of redirects exceeded')
        err.code = 'ERR_FR_TOO_MANY_REDIRECTS'
        throw err
      }
      target = new URL(res.headers.location, target)
      continue
    }
    let data: unknown = body.toString('utf8')
    try {
      data = JSON.parse(data as string)
    } catch {
      // axios's silentJSONParsing: the text is kept
    }
    const response = { status, headers: res.headers, data }
    if (status >= 200 && status < 300) return response
    const err = new AxiosLikeError(`Request failed with status code ${status}`)
    err.code = status >= 500 ? 'ERR_BAD_RESPONSE' : 'ERR_BAD_REQUEST'
    err.response = response
    throw err
  }
}
