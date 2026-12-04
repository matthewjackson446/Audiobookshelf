import fs from 'node:fs'
import path from 'node:path'
import type { FastifyReply, FastifyRequest } from 'fastify'
import sharp from 'sharp'
import { sendStatus } from './http.js'

/**
 * Resized covers and author images, cached on disk under metadata/cache/{covers,images} with upstream's file names
 * (`<id>_<width>[x<height>].<format>`). Upstream resizes with ffmpeg; we use sharp (libvips), which is faster and
 * needs no external process. Same sizes: width only keeps the aspect ratio, width and height stretch to fit, as
 * ffmpeg's scale=w:h does.
 */

export const UUID = /^(?:[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}|00000000-0000-0000-0000-000000000000|ffffffff-ffff-ffff-ffff-ffffffffffff)$/i

/** upstream utils.clampPositiveInt */
export function clampPositiveInt(value: number | null, max: number): number | null {
  if (value == null || !Number.isFinite(value) || value <= 0) return null
  return Math.min(Math.floor(value), max)
}

const supportsWebp = (req: FastifyRequest) => {
  const accept = req.headers.accept
  if (!accept) return false
  return accept.includes('image/webp') || accept === '*/*'
}

export interface ImageRequest {
  width?: string
  height?: string
  format?: string
  raw?: string
  ts?: string
}

const validDimension = (d: number) => Number.isSafeInteger(d) && d > 0

/**
 * Serves an image for GET /api/items/:id/cover or /api/authors/:id/image. `sourcePath` looks the original up only
 * when needed (raw, or a cache miss).
 */
export async function serveImage(
  req: FastifyRequest,
  reply: FastifyReply,
  id: string,
  cacheDir: string,
  sourcePath: () => string | null | undefined
): Promise<FastifyReply> {
  const q = req.query as ImageRequest
  if (q.ts) reply.header('cache-control', 'private, max-age=86400')
  if (q.raw) {
    const file = sourcePath()
    if (!file || !fs.existsSync(file)) return sendStatus(reply, 404)
    return reply.type(contentType(file)).send(fs.createReadStream(file))
  }

  const format = q.format || (supportsWebp(req) ? 'webp' : 'jpeg')
  const width = clampPositiveInt(q.width ? Number.parseInt(q.width) : null, 4096) || 400
  const height = clampPositiveInt(q.height ? Number.parseInt(q.height) : null, 4096)
  if (!['webp', 'jpeg', 'png'].includes(format) || !UUID.test(id) || !validDimension(width) || (height !== null && !validDimension(height))) {
    return sendStatus(reply, 400)
  }

  const cachePath = path.join(cacheDir, `${id}_${width}${height ? `x${height}` : ''}.${format}`)
  if (!fs.existsSync(cachePath)) {
    const file = sourcePath()
    if (!file || !fs.existsSync(file)) return sendStatus(reply, 404)
    try {
      await resizeImage(file, cachePath, width, height, format as 'webp' | 'jpeg' | 'png')
    } catch (err) {
      req.log.error({ err, file }, 'image resize failed')
      return sendStatus(reply, 500)
    }
  }
  return reply.type(`image/${format}`).send(fs.createReadStream(cachePath))
}

export async function resizeImage(input: string, output: string, width: number, height: number | null, format: 'webp' | 'jpeg' | 'png') {
  fs.mkdirSync(path.dirname(output), { recursive: true })
  // Write to a temporary name first, so a request that arrives mid-write never reads half a file.
  const tmp = `${output}.${process.pid}.tmp`
  await sharp(input)
    .rotate()
    .resize(width, height ?? undefined, { fit: height ? 'fill' : 'cover' })
    .toFormat(format)
    .toFile(tmp)
  fs.renameSync(tmp, output)
  return output
}

function contentType(file: string) {
  const ext = path.extname(file).slice(1).toLowerCase()
  return { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif' }[ext] ?? 'application/octet-stream'
}
