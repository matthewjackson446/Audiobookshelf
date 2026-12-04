import type { FastifyReply, FastifyRequest } from 'fastify'
import type { Ctx } from '../../context.js'
import { libraries, type LibraryRow } from '../../models/library.js'
import type { SerialiseOpts } from '../../models/media.js'
import { canAccessLibrary } from '../../models/user.js'

export type Query = Record<string, string | string[] | undefined>
export const q = (req: FastifyRequest) => req.query as Query
/** First value of a query parameter, as Express gives for repeated keys (close enough: Express gives an array). */
export const qs = (req: FastifyRequest, key: string): string | undefined => {
  const v = q(req)[key]
  return Array.isArray(v) ? v[0] : v
}

export interface LibraryRequest {
  library: LibraryRow
  limit?: number
  page?: number
}

/**
 * Upstream's LibraryController.middleware: access check, library lookup, and limit/page validation.
 * Returns null after replying when the request must stop.
 */
export function libraryMiddleware(ctx: Ctx, req: FastifyRequest, reply: FastifyReply): LibraryRequest | null {
  const id = (req.params as { id: string }).id
  if (!canAccessLibrary(req.user, id)) {
    reply.code(403).type('text/plain; charset=utf-8').send('Forbidden')
    return null
  }
  const library = libraries.byId(ctx.db, id)
  if (!library) {
    reply.code(404).type('text/html; charset=utf-8').send('Library not found')
    return null
  }
  const out: LibraryRequest = { library }
  for (const key of ['limit', 'page'] as const) {
    const raw = qs(req, key)
    if (raw === undefined) continue
    const n = Number.isNaN(Number(raw)) ? 0 : Number(raw)
    if (!Number.isInteger(n) || n < 0) {
      reply.code(400).type('text/html; charset=utf-8').send(`Invalid request. ${key} must be a positive integer`)
      return null
    }
    out[key] = n
  }
  return out
}

export function serialiseOpts(ctx: Ctx): SerialiseOpts & { sortingIgnorePrefix: boolean } {
  const s = ctx.settings()
  return { sortingPrefixes: s.sortingPrefixes, sortingIgnorePrefix: s.sortingIgnorePrefix }
}

export const includes = (req: FastifyRequest) =>
  (qs(req, 'include') ?? '')
    .split(',')
    .map((v) => v.trim().toLowerCase())
    .filter((v) => !!v)
