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

/** Express's res.status(code).send(string): a text body sent as text/html, as the official server's errors are. */
export function sendText(reply: FastifyReply, code: number, message: string) {
  return reply.code(code).type('text/html; charset=utf-8').send(message)
}

/** Express's res.json(null), which sends the literal "null". */
export function sendNull(reply: FastifyReply) {
  return reply.type('application/json; charset=utf-8').send('null')
}

/** The httpOnly refresh_token cookie upstream sets on sign-in, refresh and password change. */
export function setRefreshCookie(req: FastifyRequest, reply: FastifyReply, token: string, maxAgeSeconds: number) {
  return reply.setCookie('refresh_token', token, { httpOnly: true, secure: isSecure(req), sameSite: 'lax', maxAge: maxAgeSeconds, path: '/' })
}
