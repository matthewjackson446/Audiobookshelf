import { createRequire } from 'node:module'

/** Helpers copied unchanged from the official server, so names and HTML come out exactly as it makes them. */
const require = createRequire(import.meta.url)

const nameString = require('./abs/parseNameString.cjs') as {
  nameToLastFirst(name: string): string
  parse(nameString: string): { names: string[] } | null
  checkNamesAreEqual(a: string, b: string): boolean
  dedupeNames(names: unknown): string[]
}
const sanitizer = require('./abs/htmlSanitizer.cjs') as {
  sanitize(html: unknown): string
  stripAllTags(html: unknown, decodeEntities?: boolean): string
}

export const nameToLastFirst = nameString.nameToLastFirst
export const parseNameString = nameString.parse
export const dedupeNames = nameString.dedupeNames
export const sanitizeHtml = sanitizer.sanitize
export const stripAllTags = sanitizer.stripAllTags

export interface UAResult {
  ua: string
  browser: { name?: string; version?: string; major?: string }
  engine: { name?: string; version?: string }
  os: { name?: string; version?: string }
  device: { vendor?: string; model?: string; type?: string }
  cpu: { architecture?: string }
}
/** UAParser.js 0.7.31 (MIT), the version the official server bundles, so device names match. */
export const parseUserAgent = require('./abs/uaParser.cjs') as (ua?: string) => UAResult
/** request-ip (MIT), as bundled by the official server: the client IP from proxy headers or the socket. */
export const getClientIp = (require('./abs/requestIp.cjs') as { getClientIp(req: unknown): string | null }).getClientIp
