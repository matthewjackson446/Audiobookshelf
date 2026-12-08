import dns from 'node:dns'
import fs from 'node:fs'
import http from 'node:http'
import https from 'node:https'
import net from 'node:net'
import { pipeline } from 'node:stream/promises'
import zlib from 'node:zlib'

/**
 * Outgoing downloads with the official server's SSRF guard (ssrf-req-filter): a request may only connect to a
 * public unicast address. DISABLE_SSRF_REQUEST_FILTER=1, EXP_PROXY_SUPPORT=1 and SSRF_REQUEST_FILTER_WHITELIST
 * (host names) work as they do there.
 */
const blocked = new net.BlockList()
for (const [addr, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4]
] as const)
  blocked.addSubnet(addr, prefix, 'ipv4')
for (const [addr, prefix] of [
  ['::', 128],
  ['::1', 128],
  ['64:ff9b::', 96],
  ['100::', 64],
  ['2001::', 32],
  ['2001:db8::', 32],
  ['2002::', 16],
  ['fc00::', 7],
  ['fe80::', 10],
  ['ff00::', 8]
] as const)
  blocked.addSubnet(addr, prefix, 'ipv6')

export function isPublicAddress(address: string): boolean {
  const family = net.isIP(address)
  if (family === 4) return !blocked.check(address, 'ipv4')
  if (family !== 6) return false
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address)
  if (mapped) return !blocked.check(mapped[1]!, 'ipv4')
  return !blocked.check(address, 'ipv6')
}

export function ssrfFilterDisabled(url: string, env = process.env): boolean {
  if (env.EXP_PROXY_SUPPORT === '1' || env.DISABLE_SSRF_REQUEST_FILTER === '1') return true
  const list = env.SSRF_REQUEST_FILTER_WHITELIST?.split(',').map((u) => u.trim()).filter((u) => u)
  if (!list?.length) return false
  try {
    return list.includes(new URL(url).hostname)
  } catch {
    return false
  }
}

const guardedLookup: net.LookupFunction = (hostname, options, callback) => {
  dns.lookup(hostname, { ...options, all: true }, (err, addresses) => {
    if (err) return (callback as (e: Error | null, a: string, f: number) => void)(err, '', 0)
    const list = addresses as dns.LookupAddress[]
    const bad = list.find((a) => !isPublicAddress(a.address))
    if (bad) return (callback as (e: Error | null, a: string, f: number) => void)(new Error(`Call to ${bad.address} is blocked.`), '', 0)
    if ((options as { all?: boolean }).all) return (callback as unknown as (e: null, a: dns.LookupAddress[]) => void)(null, list)
    ;(callback as (e: null, a: string, f: number) => void)(null, list[0]!.address, list[0]!.family)
  })
}

export interface DownloadOptions {
  /** Rejects the response when the content type fails this. */
  contentTypeFilter?: (contentType: string | undefined) => boolean
  timeoutMs?: number
  maxRedirects?: number
  headers?: Record<string, string>
}

/** Opens a URL, following redirects (each hop checked, as axios does), and returns the 2xx response. */
export async function openUrl(url: string, opts: DownloadOptions = {}): Promise<http.IncomingMessage> {
  let current = url
  for (let hop = 0; hop <= (opts.maxRedirects ?? 5); hop++) {
    const res = await request(current, opts.timeoutMs ?? 30000, opts.headers)
    const status = res.statusCode ?? 0
    if (status >= 300 && status < 400 && res.headers.location) {
      res.resume()
      current = new URL(res.headers.location, current).toString()
      continue
    }
    if (status < 200 || status >= 300) {
      res.resume()
      throw new Error(`Request failed with status code ${status}`)
    }
    if (opts.contentTypeFilter && !opts.contentTypeFilter(res.headers['content-type'])) {
      res.resume()
      throw new Error(`Invalid content type "${res.headers['content-type'] || ''}"`)
    }
    return res
  }
  throw new Error('Maximum number of redirects exceeded')
}

/** Streams a URL to a file. */
export async function downloadFile(url: string, filePath: string, opts: DownloadOptions = {}): Promise<void> {
  const res = await openUrl(url, opts)
  await pipeline(res, fs.createWriteStream(filePath))
}

/** A whole response body, decompressed (gzip, deflate, br), as axios gives it. At most `maxBytes`. */
export async function fetchBytes(url: string, opts: DownloadOptions & { maxBytes?: number } = {}): Promise<{ headers: http.IncomingHttpHeaders; data: Buffer }> {
  const res = await openUrl(url, opts)
  const enc = String(res.headers['content-encoding'] || '').toLowerCase()
  const body: NodeJS.ReadableStream =
    enc === 'gzip' || enc === 'x-gzip' ? res.pipe(zlib.createGunzip()) : enc === 'deflate' ? res.pipe(zlib.createInflate()) : enc === 'br' ? res.pipe(zlib.createBrotliDecompress()) : res
  const max = opts.maxBytes ?? 100 * 1024 * 1024
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of body) {
    size += (chunk as Buffer).length
    if (size > max) {
      res.destroy()
      throw new Error(`Response larger than ${max} bytes`)
    }
    chunks.push(chunk as Buffer)
  }
  return { headers: res.headers, data: Buffer.concat(chunks) }
}

function request(url: string, timeoutMs: number, headers: Record<string, string> = {}): Promise<http.IncomingMessage> {
  const parsed = new URL(url)
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return Promise.reject(new Error(`Unsupported protocol ${parsed.protocol}`))
  const guarded = !ssrfFilterDisabled(url)
  if (guarded && net.isIP(parsed.hostname.replace(/^\[|\]$/g, '')) && !isPublicAddress(parsed.hostname.replace(/^\[|\]$/g, ''))) {
    return Promise.reject(new Error(`Call to ${parsed.hostname} is blocked.`))
  }
  const mod = parsed.protocol === 'https:' ? https : http
  return new Promise((resolve, reject) => {
    const req = mod.get(
      parsed,
      { headers: { 'User-Agent': 'audiobookshelf (+https://audiobookshelf.org)', ...headers }, timeout: timeoutMs, ...(guarded ? { lookup: guardedLookup } : {}) },
      resolve
    )
    req.on('timeout', () => req.destroy(new Error(`timeout of ${timeoutMs}ms exceeded`)))
    req.on('error', reject)
  })
}

/** Upstream's downloadImageFile: any image type but SVG. */
export const downloadImageFile = (url: string, filePath: string) =>
  downloadFile(url, filePath, { contentTypeFilter: (t) => !!t?.startsWith('image/') && t !== 'image/svg+xml' })
