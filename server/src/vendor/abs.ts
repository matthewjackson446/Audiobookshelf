import { createRequire } from 'node:module'

/** Helpers copied unchanged from the official server, so names and HTML come out exactly as it makes them. */
const require = createRequire(import.meta.url)

const nameString = require('./abs/parseNameString.cjs') as {
  nameToLastFirst(name: string): string
  parse(nameString: string): { names: string[] } | null
  checkNamesAreEqual(a: string, b: string): boolean
}
const sanitizer = require('./abs/htmlSanitizer.cjs') as {
  sanitize(html: unknown): string
  stripAllTags(html: unknown, decodeEntities?: boolean): string
}

export const nameToLastFirst = nameString.nameToLastFirst
export const parseNameString = nameString.parse
export const sanitizeHtml = sanitizer.sanitize
export const stripAllTags = sanitizer.stripAllTags
