// TaleVault Server: an Audiobookshelf-compatible server.
// Ported from Audiobookshelf's ShareController public routes (https://github.com/advplyr/audiobookshelf), GPL-3.0.
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import type { Ctx } from '../context.js'
import { sendDirectoryZip, sendMediaFile } from '../files.js'
import { sendStatus, sendText } from '../http.js'
import { libraries, librarySettings } from '../models/library.js'
import { itemIdsForMedia, loadItem, playbackMedia } from '../models/media.js'
import { PlayMethod, PlaybackSession } from '../models/playbackSession.js'
import type { SharePlaybackSession } from '../shares/manager.js'

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

/** /public/share/...: a shared book's page data, tracks, cover, download and progress, for anyone with the link. */
export async function publicShareRoutes(app: FastifyInstance, ctx: Ctx) {
  const { shares } = ctx
  const cookie = (req: FastifyRequest) => (req.cookies as Record<string, string | undefined>).share_session_id

  app.get<{ Params: { slug: string }; Querystring: { t?: string } }>('/share/:slug', async (req, reply) => {
    const { slug } = req.params
    const t = req.query.t
    let startTime = t && !isNaN(t as unknown as number) ? Math.max(0, parseInt(t)) : 0
    const share = shares.findBySlug(slug)
    if (!share) {
      app.log.warn(`[ShareController] Media item share not found with slug ${slug}`)
      return sendStatus(reply, 404)
    }
    if (share.expiresAt && share.expiresAt.valueOf() < Date.now()) {
      shares.removeMediaItemShare(share.id)
      return sendText(reply, 404, 'Media item share not found')
    }

    const sessionId = cookie(req)
    if (sessionId) {
      const session = shares.findPlaybackSessionBySessionId(sessionId)
      if (session) {
        if (share.id === session.mediaItemShareId) {
          if (startTime > 0 && startTime < (session.duration ?? 0)) session.currentTime = startTime
          return { ...share, playbackSession: sessionForClient(session) }
        }
        shares.closeSharePlaybackSession(session)
      } else if (!UUID_V4.test(sessionId)) {
        app.log.warn(`[ShareController] Invalid share session id ${sessionId}`)
        reply.clearCookie('share_session_id', { path: '/' })
      }
    }

    // Only books can be played from a share.
    const itemId = share.mediaItemType === 'book' && share.mediaItemId ? itemIdsForMedia(ctx.db, [share.mediaItemId])[0] : undefined
    const item = itemId ? loadItem(ctx.db, itemId) : null
    if (!item || item.media.kind !== 'book') return sendText(reply, 404, 'Media item not found')
    try {
      let startOffset = 0
      const publicTracks = item.media.audioFiles
        .filter((af) => !af.exclude)
        .map((af) => {
          const track = {
            index: af.index,
            startOffset,
            duration: af.duration,
            title: af.metadata.filename || '',
            contentUrl: `${ctx.config.routerBasePath}/public/share/${slug}/track/${af.index}`,
            mimeType: af.mimeType,
            codec: (af.codec as string) || null,
            metadata: structuredClone(af.metadata)
          }
          startOffset += track.duration
          return track
        })
      if (startTime > startOffset) {
        app.log.warn(`[ShareController] Start time ${startTime} is greater than total duration ${startOffset}`)
        startTime = 0
      }
      const shareSessionId = sessionId || randomUUID()
      const deviceInfo = ctx.playback.deviceInfo(req, { clientName: 'Abs Web Share', deviceId: shareSessionId })
      const session = PlaybackSession.start(item, playbackMedia(item, null), null as unknown as string, 'web-share', deviceInfo, startTime, null) as SharePlaybackSession
      session.audioTracks = publicTracks
      session.playMethod = PlayMethod.DIRECTPLAY
      session.shareSessionId = shareSessionId
      session.mediaItemShareId = share.id
      const library = libraries.byId(ctx.db, item.row.libraryId)
      session.coverAspectRatio = library ? (librarySettings(library).coverAspectRatio as number) : null
      shares.addOpenSharePlaybackSession(session)
      // A 30-day cookie, as Express's res.cookie writes it.
      reply.header(
        'set-cookie',
        `share_session_id=${encodeURIComponent(shareSessionId)}; Max-Age=2592000; Path=/; Expires=${new Date(Date.now() + 2592000000).toUTCString()}; HttpOnly`
      )
      return { ...share, playbackSession: sessionForClient(session) }
    } catch (err) {
      app.log.error({ err }, '[ShareController] Failed')
      return sendText(reply, 500, 'Internal server error')
    }
  })

  /** The cookie's session for this share, or a reply already sent. */
  function shareSession(req: FastifyRequest<{ Params: { slug: string } }>, reply: FastifyReply): SharePlaybackSession | null {
    const sessionId = cookie(req)
    if (!sessionId) {
      sendText(reply, 404, 'Share session not set')
      return null
    }
    const share = shares.findBySlug(req.params.slug)
    if (!share) {
      sendStatus(reply, 404)
      return null
    }
    const session = shares.findPlaybackSessionBySessionId(sessionId)
    if (!session || session.mediaItemShareId !== share.id) {
      sendText(reply, 404, 'Share session not found')
      return null
    }
    return session
  }

  app.get<{ Params: { slug: string } }>('/share/:slug/cover', async (req, reply) => {
    const session = shareSession(req, reply)
    if (!session) return reply
    if (!session.coverPath) return sendText(reply, 404, 'Cover image not found')
    return sendMediaFile(reply, session.coverPath, { contentType: null })
  })

  app.get<{ Params: { slug: string; index: string } }>('/share/:slug/track/:index', async (req, reply) => {
    const session = shareSession(req, reply)
    if (!session) return reply
    const track = session.audioTracks.find((t) => t.index === parseInt(req.params.index))
    if (!track) return sendText(reply, 404, 'Track not found')
    return sendMediaFile(reply, track.metadata!.path as string)
  })

  app.get<{ Params: { slug: string } }>('/share/:slug/download', async (req, reply) => {
    const sessionId = cookie(req)
    if (!sessionId) return sendText(reply, 404, 'Share session not set')
    const share = shares.findBySlug(req.params.slug)
    if (!share) return sendStatus(reply, 404)
    if (!share.isDownloadable) return sendText(reply, 403, 'Download is not allowed for this item')
    const session = shares.findPlaybackSessionBySessionId(sessionId)
    if (!session || session.mediaItemShareId !== share.id) return sendText(reply, 404, 'Share session not found')
    const row = ctx.db.prepare('SELECT id, path, relPath, isFile FROM libraryItems WHERE id = ?').get(session.libraryItemId) as
      | { path: string; relPath: string; isFile: number }
      | undefined
    if (!row) return sendText(reply, 404, 'Library item not found')
    app.log.info(`[ShareController] Requested download for book "${session.displayTitle}" at "${row.path}"`)
    try {
      if (row.isFile) {
        await fs.promises.access(row.path)
        return sendMediaFile(reply, row.path, { download: row.relPath ?? path.basename(row.path) })
      }
      return sendDirectoryZip(reply, row.path, `${session.displayTitle}.zip`, app.log)
    } catch (err) {
      app.log.error({ err }, `[ShareController] Download failed for item "${session.displayTitle}" at "${row.path}"`)
      return sendText(reply, 500, 'Failed to download the item')
    }
  })

  app.patch<{ Params: { slug: string } }>('/share/:slug/progress', async (req, reply) => {
    if (!cookie(req)) return sendText(reply, 404, 'Share session not set')
    const { currentTime } = (req.body ?? {}) as { currentTime?: unknown }
    if (currentTime === null || isNaN(currentTime as number) || (currentTime as number) < 0) return sendText(reply, 400, 'Invalid current time')
    const session = shareSession(req, reply)
    if (!session) return reply
    session.currentTime = Math.min(currentTime as number, session.duration ?? 0)
    session.updatedAt = Date.now()
    return sendStatus(reply, 204)
  })
}

/** Upstream's toJSONForClient() with no item, and the share session's cover aspect ratio. */
function sessionForClient(s: SharePlaybackSession) {
  return { ...s.toJSONForClient(null), coverAspectRatio: s.coverAspectRatio !== null ? s.coverAspectRatio : undefined }
}
