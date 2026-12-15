// TaleVault Server: an Audiobookshelf-compatible server.
// Ported from Audiobookshelf's RssFeedManager.getFeed/getFeedCover/getFeedItem (https://github.com/advplyr/audiobookshelf), GPL-3.0.
import fs from 'node:fs'
import path from 'node:path'
import type { FastifyInstance } from 'fastify'
import type { Ctx } from '../context.js'
import { hostPrefix } from '../feeds/manager.js'
import { sendStatus } from '../http.js'
import { audioMimeTypeFromExt } from '../playback/stream.js'

/** The public RSS feed routes (no auth): the feed's XML, its cover, and its episodes' audio. */
export async function publicFeedRoutes(app: FastifyInstance, ctx: Ctx) {
  app.get<{ Params: { slug: string } }>('/feed/:slug', async (req, reply) => {
    app.log.info(`[Server] Requesting rss feed ${req.params.slug}`)
    const xml = ctx.feeds.feedXml(req.params.slug, hostPrefix(req, ctx.config.routerBasePath))
    if (xml === null) return sendStatus(reply, 404)
    return reply.type('text/xml; charset=utf-8').send(xml)
  })

  // Express matched "/feed/:slug/cover*" and "/feed/:slug/item/:episodeId/*"; one wildcard route covers both here.
  app.get<{ Params: { slug: string; '*': string } }>('/feed/:slug/*', async (req, reply) => {
    const rest = req.params['*']
    if (rest.startsWith('cover')) {
      const row = ctx.db.prepare('SELECT coverPath FROM feeds WHERE slug = ?').get(req.params.slug) as { coverPath: string | null } | undefined
      if (!row || !row.coverPath) return sendStatus(reply, 404)
      try {
        await fs.promises.access(row.coverPath)
      } catch (err) {
        app.log.error(`[RssFeedManager] Error streaming cover image: ${(err as Error).message}`)
        return sendStatus(reply, 404)
      }
      const ext = path.extname(row.coverPath).toLowerCase().slice(1)
      return reply.type(`image/${ext}`).send(fs.createReadStream(row.coverPath))
    }
    const m = /^item\/([^/]+)\/.+$/.exec(rest)
    if (!m) return sendStatus(reply, 404)
    const feedId = ctx.db.prepare('SELECT id FROM feeds WHERE slug = ?').pluck().get(req.params.slug) as string | undefined
    if (!feedId) return sendStatus(reply, 404)
    const filePath = ctx.db.prepare('SELECT filePath FROM feedEpisodes WHERE feedId = ? AND id = ?').pluck().get(feedId, decodeURIComponent(m[1]!)) as string | undefined
    if (!filePath) {
      app.log.error(`[RssFeedManager] Feed episode not found ${m[1]}`)
      return sendStatus(reply, 404)
    }
    const type = audioMimeTypeFromExt(path.extname(filePath))
    if (type) reply.type(type)
    return reply.sendFile(path.basename(filePath), path.dirname(filePath), { dotfiles: 'allow', contentType: !type })
  })
}
