import { STATUS_CODES } from 'node:http'
import type { FastifyReply, FastifyRequest } from 'fastify'

/** Express's res.sendStatus(): the status code with its reason phrase as a text body, as the official server sends. */
export function sendStatus(reply: FastifyReply, code: number) {
  return reply.code(code).type('text/plain; charset=utf-8').send(STATUS_CODES[code] ?? String(code))
}

/** The bearer token from the Authorization header or the ?token= query parameter (used by audio and cover URLs). */
export function bearerToken(req: FastifyRequest): string | undefined {
  const header = req.headers.authorization
  if (header?.toLowerCase().startsWith('bearer ')) return header.slice(7).trim()
  const q = (req.query as Record<string, unknown> | undefined)?.token
  return typeof q === 'string' && q ? q : undefined
}

export function isSecure(req: FastifyRequest): boolean {
  return req.protocol === 'https'
}
