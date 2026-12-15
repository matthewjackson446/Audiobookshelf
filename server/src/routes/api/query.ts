// TaleVault Server: an Audiobookshelf-compatible server.
// Ported from Audiobookshelf's utils/index.js (https://github.com/advplyr/audiobookshelf), GPL-3.0.
import type { FastifyRequest } from 'fastify'

/** Upstream's validateUrl: the normalised URL, or null. */
export function validateUrl(raw: unknown): string | null {
  if (!raw || typeof raw !== 'string') return null
  try {
    return new URL(raw).toString()
  } catch {
    return null
  }
}

/** Upstream's getQueryParamAsString, whose ValidationError becomes a 400 `{error}`. */
export class ValidationError extends Error {
  constructor(
    readonly paramName: string,
    message: string
  ) {
    super(`Query parameter "${paramName}" ${message}`)
  }
}
export function queryString(req: FastifyRequest, name: string, fallback = '', required = false, maxLength = 1000): string {
  const v = (req.query as Record<string, unknown>)[name]
  if (v === undefined || v === null) {
    if (required) throw new ValidationError(name, 'is required')
    return fallback
  }
  if (Array.isArray(v)) throw new ValidationError(name, 'is an array')
  if (typeof v === 'string' && v.length > maxLength) throw new ValidationError(name, 'is too long')
  return String(v)
}
