// Ported from Audiobookshelf (server/routers/HlsRouter.js, SessionController.getTrack), GPL-3.0.
import fs from 'node:fs'
import path from 'node:path'
import type { FastifyInstance } from 'fastify'
import type { Ctx } from '../context.js'
import { sendMediaFile } from '../files.js'
import { PlayMethod } from '../models/playbackSession.js'

/**
 * HLS segments and playlists for transcode sessions. No sign-in, as upstream: the session id in the path is the
 * secret, and players (Chromecast, AVPlayer) can't add headers.
 */
export async function hlsRoutes(app: FastifyInstance, ctx: Ctx) {
  app.get<{ Params: { stream: string; file: string } }>('/:stream/:file', async (req, reply) => {
    const { stream: streamId, file } = req.params
    const stream = ctx.playback.getStream(streamId)
    if (!stream) return reply.code(404).send('Not Found')
    const dir = path.join(ctx.playback.streamsPath, streamId)
    const full = path.join(dir, file)
    const rel = path.relative(dir, full)
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return reply.code(400).send('Bad Request')
    const ext = path.extname(file)
    if (ext !== '.ts' && ext !== '.m3u8') return reply.code(400).send('Bad Request')
    if (!fs.existsSync(full)) {
      if (ext === '.ts' && !stream.isResetting) {
        const segNum = Number(path.basename(file, ext).split('-')[1])
        const startTime = await stream.checkSegmentNumberRequest(segNum)
        // The player restarts at the new time.
        if (startTime) ctx.sockets.emitter('stream_reset', { startTime, streamId: stream.id })
      }
      return reply.code(404).send('Not Found')
    }
    return reply.sendFile(file, dir, { dotfiles: 'allow' })
  })
}

export async function publicRoutes(app: FastifyInstance, ctx: Ctx) {
  // Direct-play tracks of an open session, for players that can't send auth (casting). Ported from getTrack.
  app.get<{ Params: { id: string; index: string } }>('/session/:id/track/:index', async (req, reply) => {
    const index = Number(req.params.index)
    if (req.params.index === '' || Number.isNaN(index)) return reply.code(400).send('Bad Request')
    const session = ctx.playback.getSession(req.params.id)
    if (!session) return reply.code(404).send('Not Found')
    let track = session.audioTracks.find((t) => (t.index == null || Number.isNaN(Number(t.index)) ? 1 : Number(t.index)) === index)
    // Old podcast episodes have no track index; clients ask for 0 or 1.
    if (!track && session.mediaType === 'podcast' && index === 0) track = session.audioTracks[0]
    if (!track) return reply.code(404).send('Not Found')
    // The Android app 0.10.0-beta asked here for transcode sessions too.
    if (session.playMethod === PlayMethod.TRANSCODE && track.contentUrl) return reply.redirect(track.contentUrl)
    if (!track.metadata?.path) return reply.code(500).send('Internal Server Error')
    return sendMediaFile(reply, track.metadata.path)
  })
}
