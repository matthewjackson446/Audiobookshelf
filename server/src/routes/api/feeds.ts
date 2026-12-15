// Talevault Server: an Audiobookshelf-compatible server.
// Ported from Audiobookshelf's RSSFeedController (https://github.com/advplyr/audiobookshelf), GPL-3.0.
import type { FastifyInstance } from 'fastify'
import type { Ctx } from '../../context.js'
import { collectionWithBooks, feedToOldJSON, feedToOldJSONMinified, seriesWithBooks } from '../../feeds/manager.js'
import { sendStatus, sendText } from '../../http.js'
import { canAccessItem, hasAudioTracks, loadItem } from '../../models/media.js'
import { isAdminOrUp } from '../../models/user.js'

type Body = Record<string, any>

export async function feedRoutes(app: FastifyInstance, ctx: Ctx) {
  const { db, feeds } = ctx

  // Only admins manage RSS feeds.
  app.addHook('preHandler', async (req, reply) => {
    if (!isAdminOrUp(req.user)) {
      app.log.error(`[RSSFeedController] Non-admin user "${req.user.username}" attempted to make a request to an RSS feed route`)
      return sendStatus(reply, 403)
    }
  })

  const validBody = (b: Body) => !!b.serverAddress && !!b.slug && typeof b.serverAddress === 'string' && typeof b.slug === 'string'

  app.get('/feeds', async () => {
    const all = feeds.getFeeds()
    return { feeds: all.map(feedToOldJSON), minified: all.map(feedToOldJSONMinified) }
  })

  app.post('/feeds/item/:itemId/open', async (req, reply) => {
    const body = (req.body ?? {}) as Body
    const item = loadItem(db, (req.params as { itemId: string }).itemId)
    if (!item) return sendStatus(reply, 404)
    if (!canAccessItem(req.user, item)) return sendStatus(reply, 403)
    if (!validBody(body)) return sendText(reply, 400, 'Invalid request body')
    if (!hasAudioTracks(item)) return sendText(reply, 400, 'Item has no audio tracks')
    if (feeds.checkExistsBySlug(body.slug)) return sendText(reply, 400, 'Slug already in use')
    const feed = feeds.openFeedForItem(req.user.id, item, body)
    if (!feed) return sendText(reply, 500, 'Failed to open RSS feed')
    return { feed: feedToOldJSONMinified(feed) }
  })

  app.post('/feeds/collection/:collectionId/open', async (req, reply) => {
    const body = (req.body ?? {}) as Body
    if (!validBody(body)) return sendText(reply, 400, 'Invalid request body')
    if (feeds.checkExistsBySlug(body.slug)) return sendText(reply, 400, 'Slug already in use')
    const collection = collectionWithBooks(db, (req.params as { collectionId: string }).collectionId)
    if (!collection) return sendStatus(reply, 404)
    if (!collection.books.some((b) => b.book.audioFiles.some((af) => !af.exclude))) return sendText(reply, 400, 'Collection has no audio tracks')
    const feed = feeds.openFeedForCollection(req.user.id, collection, body)
    if (!feed) return sendText(reply, 500, 'Failed to open RSS feed')
    return { feed: feedToOldJSONMinified(feed) }
  })

  app.post('/feeds/series/:seriesId/open', async (req, reply) => {
    const body = (req.body ?? {}) as Body
    if (!validBody(body)) return sendText(reply, 400, 'Invalid request body')
    if (feeds.checkExistsBySlug(body.slug)) return sendText(reply, 400, 'Slug already in use')
    const series = seriesWithBooks(db, (req.params as { seriesId: string }).seriesId)
    if (!series) return sendStatus(reply, 404)
    if (!series.books.some((b) => b.book.audioFiles.some((af) => !af.exclude))) return sendText(reply, 400, 'Series has no audio tracks')
    const feed = feeds.openFeedForSeries(req.user.id, series, body)
    if (!feed) return sendText(reply, 500, 'Failed to open RSS feed')
    return { feed: feedToOldJSONMinified(feed) }
  })

  app.post('/feeds/:id/close', async (req, reply) => {
    const feed = feeds.findById((req.params as { id: string }).id)
    if (!feed) return sendStatus(reply, 404)
    feeds.handleCloseFeed(feed)
    return sendStatus(reply, 200)
  })
}
