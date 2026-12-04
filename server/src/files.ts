import path from 'node:path'
import type { FastifyReply } from 'fastify'
import { audioMimeTypeFromExt } from './playback/stream.js'

/** Upstream's encodeUriPath: a file path as a URL path, so characters like # survive. */
export function encodeUriPath(p: string): string {
  const uri = new URL('/', 'file://')
  uri.pathname = p
  return uri.pathname
}

/**
 * Content-Disposition for a download, as Express 4's content-disposition 0.5.4 writes it (always quoted, with a
 * UTF-8 filename* when the name isn't Latin-1). @fastify/static's newer version leaves simple names unquoted.
 */
export function attachmentHeader(fileName: string): string {
  const name = path.basename(fileName)
  const qstring = (v: string) => `"${v.replace(/([\\"])/g, '\\$1')}"`
  const ustring = (v: string) =>
    "UTF-8''" + encodeURIComponent(v).replace(/[\x00-\x20"'()*,/:;<=>?@[\\\]{}\x7f]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase())
  const isQuotedString = /^[\x20-\x7e\x80-\xff]+$/.test(name)
  const fallback = name.replace(/[^\x20-\x7e\xa0-\xff]/g, '?')
  const hasFallback = fallback !== name
  let header = 'attachment'
  if (isQuotedString || hasFallback) header += `; filename=${qstring(hasFallback ? fallback : name)}`
  if (hasFallback || !isQuotedString || /%[0-9A-Fa-f]{2}/.test(name)) header += `; filename*=${ustring(name)}`
  return header
}

export interface SendFileOptions {
  /** Send as an attachment with this file name. */
  download?: string
  /** Content-Type to use instead of the one guessed from the extension. */
  contentType?: string | null
}

/**
 * Sends a media file with range support, as Express's sendFile/download do upstream. With USE_X_ACCEL set, hands the
 * file to nginx instead (204 with X-Accel-Redirect), as upstream.
 */
export async function sendMediaFile(reply: FastifyReply, filePath: string, o: SendFileOptions = {}) {
  const xAccel = process.env.USE_X_ACCEL
  if (xAccel) return reply.code(204).header('X-Accel-Redirect', encodeUriPath(xAccel + filePath)).send()
  // Express does not know m4b; upstream sets audio types itself.
  const type = o.contentType ?? audioMimeTypeFromExt(path.extname(filePath))
  if (type) reply.type(type)
  const dir = path.dirname(filePath)
  const base = path.basename(filePath)
  if (o.download !== undefined) reply.header('content-disposition', attachmentHeader(o.download))
  return reply.sendFile(base, dir, { dotfiles: 'allow', contentType: !type })
}
