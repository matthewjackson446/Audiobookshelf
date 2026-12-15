// Talevault Server: an Audiobookshelf-compatible server.
// Ported from Audiobookshelf's ShareController.createMediaItemShare/deleteMediaItemShare
// (https://github.com/advplyr/audiobookshelf), GPL-3.0.
import type { FastifyInstance } from 'fastify'
import type { Ctx } from '../../context.js'
import { sendStatus, sendText } from '../../http.js'
import { isAdminOrUp } from '../../models/user.js'
import { shareToJSONForClient } from '../../shares/manager.js'

type Body = Record<string, any>

export async function shareRoutes(app: FastifyInstance, ctx: Ctx) {
  const { db, shares } = ctx

  app.post('/share/mediaitem', async (req, reply) => {
    if (!isAdminOrUp(req.user)) {
      app.log.error(`[ShareController] Non-admin user "${req.user.username}" attempted to create item share`)
      return sendStatus(reply, 403)
    }
    const { slug, expiresAt, mediaItemType, mediaItemId, isDownloadable } = (req.body ?? {}) as Body
    if (!slug?.trim?.() || typeof mediaItemType !== 'string' || typeof mediaItemId !== 'string') return sendText(reply, 400, 'Missing or invalid required fields')
    if (expiresAt === null || isNaN(expiresAt) || expiresAt < 0) return sendText(reply, 400, 'Invalid expiration date')
    if (!['book', 'podcastEpisode'].includes(mediaItemType)) return sendText(reply, 400, 'Invalid media item type')
    const existing = db.prepare('SELECT slug, mediaItemId FROM mediaItemShares WHERE slug = ? OR mediaItemId = ? ORDER BY rowid LIMIT 1').get(String(slug), mediaItemId) as
      | { slug: string; mediaItemId: string }
      | undefined
    if (existing) return sendText(reply, 409, existing.mediaItemId === mediaItemId ? 'Item is already shared' : 'Slug is already in use')
    const table = mediaItemType === 'book' ? 'books' : 'podcastEpisodes'
    if (!db.prepare(`SELECT 1 FROM ${table} WHERE id = ?`).get(mediaItemId)) return sendText(reply, 404, 'Media item not found')
    const share = shares.create({ slug, expiresAt: Number(expiresAt) || null, mediaItemId, mediaItemType, userId: req.user.id, isDownloadable })
    return reply.code(201).send(shareToJSONForClient(share))
  })

  app.delete('/share/mediaitem/:id', async (req, reply) => {
    if (!isAdminOrUp(req.user)) {
      app.log.error(`[ShareController] Non-admin user "${req.user.username}" attempted to delete item share`)
      return sendStatus(reply, 403)
    }
    const id = (req.params as { id: string }).id
    if (!db.prepare('SELECT 1 FROM mediaItemShares WHERE id = ?').get(id)) return sendText(reply, 404, 'Media item share not found')
    shares.removeMediaItemShare(id)
    shares.destroy(id)
    return sendStatus(reply, 204)
  })
}
