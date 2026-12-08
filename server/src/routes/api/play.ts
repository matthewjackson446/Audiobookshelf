// Ported from Audiobookshelf (server/controllers/LibraryItemController.js: startPlaybackSession, getLibraryFile,
// downloadLibraryFile, getEBookFile, middleware), GPL-3.0.
import path from 'node:path'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import type { Ctx } from '../../context.js'
import { sendMediaFile } from '../../files.js'
import { sendStatus } from '../../http.js'
import { bookEbookFile, canAccessItem, hasAudioTracks, libraryFileByIno, loadItem, type LoadedItem } from '../../models/media.js'
import type { StartOptions } from '../../playback/manager.js'
import { parseUserAgent } from '../../vendor/abs.js'

type Params = { id: string; episodeId?: string; fileid?: string }

/** Playback and file routes for one item: start a session, stream or download its files, read its ebook. */
export async function playRoutes(app: FastifyInstance, ctx: Ctx) {
  const { db } = ctx

  /** Upstream's LibraryItemController.middleware, for the routes here. */
  function itemFor(req: FastifyRequest, reply: FastifyReply): LoadedItem | null {
    const { id } = req.params as Params
    const item = loadItem(db, id)
    if (!item) {
      sendStatus(reply, 404)
      return null
    }
    if (!canAccessItem(req.user, item)) {
      sendStatus(reply, 403)
      return null
    }
    return item
  }

  function fileFor(req: FastifyRequest, reply: FastifyReply) {
    const item = itemFor(req, reply)
    if (!item) return null
    const file = libraryFileByIno(item, (req.params as Params).fileid!)
    if (!file) {
      sendStatus(reply, 404)
      return null
    }
    return { item, file }
  }

  async function start(req: FastifyRequest, reply: FastifyReply, item: LoadedItem, episodeId: string | null) {
    const body = (req.body ?? {}) as StartOptions
    const device = ctx.playback.deviceInfo(req, body.deviceInfo)
    ctx.log.debug(`[PlaybackSessionManager] startSessionRequest for device ${device.deviceDescription}`)
    const session = await ctx.playback.startSession(req.user, device, item, episodeId, body)
    return reply.send(session.toJSONForClient(ctx.playback.expandedItem(item)))
  }

  app.post('/items/:id/play', async (req, reply) => {
    const item = itemFor(req, reply)
    if (!item) return reply
    if (!hasAudioTracks(item)) return sendStatus(reply, 404)
    return start(req, reply, item, null)
  })

  app.post('/items/:id/play/:episodeId', async (req, reply) => {
    const item = itemFor(req, reply)
    if (!item) return reply
    if (item.media.kind !== 'podcast') return sendStatus(reply, 400)
    const { episodeId } = req.params as Params
    if (!item.media.episodes?.some((e) => e.id === episodeId)) return sendStatus(reply, 404)
    return start(req, reply, item, episodeId!)
  })

  app.get('/items/:id/file/:fileid', async (req, reply) => {
    const found = fileFor(req, reply)
    if (!found) return reply
    return sendMediaFile(reply, found.file.metadata.path!)
  })

  app.get('/items/:id/file/:fileid/download', async (req, reply) => {
    const found = fileFor(req, reply)
    if (!found) return reply
    if (!req.user.permissions.download) return sendStatus(reply, 403)
    const filePath = found.file.metadata.path!
    let contentType: string | null = null
    // iOS WebKit mishandles audio/mp4 for .m4b downloads (upstream issue #3310).
    if (path.extname(filePath).toLowerCase() === '.m4b') {
      const ua = parseUserAgent(req.headers['user-agent'])
      if (ua.device.vendor === 'Apple' && ua.device.type === 'mobile' && ua.engine.name === 'WebKit') contentType = 'audio/m4b'
    }
    return sendMediaFile(reply, filePath, { download: found.file.metadata.filename ?? path.basename(filePath), contentType })
  })

  const ebook = async (req: FastifyRequest, reply: FastifyReply) => {
    const item = itemFor(req, reply)
    if (!item) return reply
    const { fileid } = req.params as Params
    let filePath: string | undefined
    if (fileid) {
      const file = libraryFileByIno(item, fileid)
      if (file?.fileType !== 'ebook') return reply.code(400).type('text/html; charset=utf-8').send('Invalid ebook file id')
      filePath = file.metadata.path
    } else filePath = bookEbookFile(item)?.metadata.path
    if (!filePath) return sendStatus(reply, 404)
    // Express's sendFile picks the type from the extension; so does @fastify/static.
    return sendMediaFile(reply, filePath, { contentType: null })
  }
  app.get('/items/:id/ebook', ebook)
  app.get('/items/:id/ebook/:fileid', ebook)
}
