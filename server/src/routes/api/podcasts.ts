// Shelf Server: an Audiobookshelf-compatible server.
// Ported from Audiobookshelf's PodcastController, Scanner.quickMatchPodcastEpisodes, SearchController.findPodcasts and
// LibraryController's podcast routes (https://github.com/advplyr/audiobookshelf, v2.38.0), GPL-3.0.
// Changes: Fastify routes and raw SQL in place of Express and Sequelize.
import fs from 'node:fs'
import { createRequire } from 'node:module'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import type { Ctx } from '../../context.js'
import { dbDateMs, toDbDate } from '../../db/values.js'
import { sendStatus, sendText } from '../../http.js'
import { emitItem, removeMediaItemsFromPlaylists } from '../../models/itemWrites.js'
import { canAccessItem, episodeToOldJSON, itemToOldJSON, itemToOldJSONExpanded, loadItem, type EpisodeRow, type LoadedItem, type LoadedPodcast } from '../../models/media.js'
import { canDelete, canUpdate, isAdminOrUp } from '../../models/user.js'
import { iTunes, opmlGenerator, opmlParser, podcastUtils, type RssEpisode } from '../../podcasts/abs.js'
import { mediaPermissionWhere } from '../../queries/permissions.js'
import { fileUtils } from '../../scanner/abs.js'
import { libraryMiddleware, qs } from './libraryContext.js'
import { validateCron } from './misc.js'

const require = createRequire(import.meta.url)
const sanitizeHtml = (require('../../vendor/abs/htmlSanitizer.cjs') as { sanitize(html: string): string }).sanitize

type Body = Record<string, any>
type PodcastItem = LoadedItem & { media: LoadedPodcast & { episodes: EpisodeRow[] } }

/** Upstream's validateUrl: the normalised URL, or null. */
function validateUrl(raw: unknown): string | null {
  if (!raw || typeof raw !== 'string') return null
  try {
    return new URL(raw).toString()
  } catch {
    return null
  }
}

/** Upstream's getQueryParamAsString, whose ValidationError becomes a 400 `{error}`. */
class ValidationError extends Error {
  constructor(param: string, message: string) {
    super(`Query parameter "${param}" ${message}`)
  }
}
function queryString(req: FastifyRequest, name: string, fallback = '', required = false, maxLength = 1000): string {
  const v = (req.query as Record<string, unknown>)[name]
  if (v === undefined || v === null) {
    if (required) throw new ValidationError(name, 'is required')
    return fallback
  }
  if (Array.isArray(v)) throw new ValidationError(name, 'is an array')
  if (typeof v === 'string' && v.length > maxLength) throw new ValidationError(name, 'is too long')
  return String(v)
}

export async function podcastRoutes(app: FastifyInstance, ctx: Ctx) {
  const { db } = ctx
  const expanded = (item: LoadedItem) => itemToOldJSONExpanded(item, { sortingPrefixes: ctx.settings().sortingPrefixes })

  /** Upstream's PodcastController.middleware. */
  function podcastFor(req: FastifyRequest, reply: FastifyReply): PodcastItem | null {
    const item = loadItem(db, (req.params as { id: string }).id)
    if (!item) return void sendStatus(reply, 404), null
    if (item.media.kind !== 'podcast') return void sendStatus(reply, 500), null
    if (!canAccessItem(req.user, item)) return void sendStatus(reply, 403), null
    if (req.method === 'DELETE' && !canDelete(req.user)) return void sendStatus(reply, 403), null
    if ((req.method === 'PATCH' || req.method === 'POST') && !canUpdate(req.user)) return void sendStatus(reply, 403), null
    item.media.episodes ??= []
    return item as PodcastItem
  }

  app.post('/podcasts', async (req, reply) => {
    if (!isAdminOrUp(req.user)) return sendStatus(reply, 403)
    const payload = (req.body ?? {}) as Body
    if (!payload.media || !payload.media.metadata) return sendText(reply, 400, 'Invalid request body. "media" and "media.metadata" are required')
    if (payload.media.autoDownloadSchedule && !validateCron(payload.media.autoDownloadSchedule)) {
      return sendText(reply, 400, 'Invalid auto download schedule cron expression')
    }
    const library = db.prepare('SELECT id FROM libraries WHERE id = ?').get(payload.libraryId ?? null) as { id: string } | undefined
    if (!library) return sendText(reply, 404, 'Library not found')
    const folder = db.prepare('SELECT id, path, libraryId FROM libraryFolders WHERE id = ? AND libraryId = ?').get(payload.folderId ?? null, library.id) as
      | { id: string; path: string; libraryId: string }
      | undefined
    if (!folder) return sendText(reply, 404, 'Folder not found')
    if (typeof payload.path !== 'string' || !payload.path.trim()) return sendText(reply, 400, 'Invalid request body. "path" must be a non-empty string')

    const folderPath = fileUtils.filePathToPOSIX(folder.path)
    const podcastPath = fileUtils.filePathToPOSIX(payload.path)
    if (!fileUtils.isSameOrSubPath(folderPath, podcastPath)) return sendText(reply, 400, 'Podcast path must be inside the selected library folder')
    if (db.prepare('SELECT 1 FROM libraryItems WHERE path = ?').get(podcastPath)) return sendText(reply, 400, 'Podcast already exists')
    try {
      fs.mkdirSync(podcastPath, { recursive: true })
    } catch (err) {
      app.log.error({ err }, `[PodcastController] Failed to ensure podcast dir "${podcastPath}"`)
      return sendText(reply, 400, 'Invalid podcast path')
    }
    let relPath = podcastPath.replace(folderPath, '')
    if (relPath.startsWith('/')) relPath = relPath.slice(1)

    let itemId: string
    try {
      itemId = await ctx.podcasts.createPodcastItem(payload.media, podcastPath, relPath, folder)
    } catch (err) {
      app.log.error(`[PodcastController] Failed to create podcast: ${err}`)
      return sendText(reply, 500, 'Failed to create podcast')
    }
    const item = loadItem(db, itemId)!
    if (item.media.kind === 'podcast' && item.media.row.autoDownloadEpisodes) ctx.podcasts.crons.checkUpdate(itemId)
    // Upstream answers with the model it just created, which has no lastScanVersion attribute (so no scanVersion).
    const { scanVersion: _unset, ...json } = expanded(item) as Record<string, unknown>
    return json
  })

  app.post('/podcasts/feed', async (req, reply) => {
    if (!isAdminOrUp(req.user)) return sendStatus(reply, 403)
    const url = validateUrl(((req.body ?? {}) as Body).rssFeed)
    if (!url) return sendText(reply, 400, 'Invalid request body. "rssFeed" must be a valid URL')
    const podcast = await podcastUtils.getPodcastFeed(url)
    if (!podcast) return sendText(reply, 404, 'Podcast RSS feed request failed or invalid response data')
    return { podcast }
  })

  app.post('/podcasts/opml/parse', async (req, reply) => {
    if (!isAdminOrUp(req.user)) return sendStatus(reply, 403)
    const text = ((req.body ?? {}) as Body).opmlText
    if (!text) return sendStatus(reply, 400)
    return { feeds: opmlParser.parse(text) }
  })

  app.post('/podcasts/opml/create', async (req, reply) => {
    if (!isAdminOrUp(req.user)) return sendStatus(reply, 403)
    const body = (req.body ?? {}) as Body
    const feeds = body.feeds
    if (!Array.isArray(feeds) || !feeds.length || feeds.some((f) => !validateUrl(f))) {
      return sendText(reply, 400, 'Invalid request body. "feeds" must be an array of RSS feed URLs')
    }
    if (!body.libraryId || !body.folderId) return sendText(reply, 400, 'Invalid request body. "libraryId" and "folderId" are required')
    const folder = db.prepare('SELECT id, path, libraryId FROM libraryFolders WHERE id = ?').get(String(body.folderId)) as
      | { id: string; path: string; libraryId: string }
      | undefined
    if (!folder || folder.libraryId !== body.libraryId) return sendText(reply, 404, 'Folder not found')
    void ctx.podcasts.createPodcastsFromFeedUrls(feeds, folder, !!body.autoDownloadEpisodes).catch((err) => app.log.error({ err }, '[PodcastManager] OPML import failed'))
    return sendStatus(reply, 200)
  })

  app.get('/podcasts/:id/checknew', async (req, reply) => {
    const item = podcastFor(req, reply)
    if (!item) return reply
    if (!isAdminOrUp(req.user)) return sendStatus(reply, 403)
    if (!item.media.row.feedURL) return sendText(reply, 400, 'Podcast has no rss feed url')
    const raw = qs(req, 'limit')
    // Express's isNaN(req.query.limit): a missing limit is NaN, an empty one is 0.
    const limit = raw !== undefined && !isNaN(Number(raw)) ? Number(raw) : 3
    const episodes = await ctx.podcasts.checkAndDownloadNewEpisodes(item.row.id, limit)
    return { episodes: episodes || [] }
  })

  app.get('/podcasts/:id/clear-queue', async (req, reply) => {
    const item = podcastFor(req, reply)
    if (!item) return reply
    if (!isAdminOrUp(req.user)) return sendStatus(reply, 403)
    ctx.podcasts.clearDownloadQueue(item.row.id)
    return sendStatus(reply, 200)
  })

  app.get('/podcasts/:id/downloads', async (req, reply) => {
    const item = podcastFor(req, reply)
    if (!item) return reply
    return { downloads: ctx.podcasts.getEpisodeDownloadsInQueue(item.row.id).map((d) => d.toJSONForClient()) }
  })

  app.get('/podcasts/:id/search-episode', async (req, reply) => {
    const item = podcastFor(req, reply)
    if (!item) return reply
    const feedUrl = item.media.row.feedURL
    if (!feedUrl) return sendText(reply, 400, 'Podcast does not have an RSS feed URL')
    const title = (req.query as Record<string, unknown>).title
    if (!title || typeof title !== 'string') return sendStatus(reply, 500)
    return { episodes: (await podcastUtils.findMatchingEpisodes(feedUrl, title)) || [] }
  })

  app.post('/podcasts/:id/download-episodes', async (req, reply) => {
    const item = podcastFor(req, reply)
    if (!item) return reply
    if (!isAdminOrUp(req.user)) return sendStatus(reply, 403)
    const episodes = req.body
    if (!Array.isArray(episodes) || !episodes.length) return sendStatus(reply, 400)
    ctx.podcasts.downloadPodcastEpisodes(item.row.id, episodes as RssEpisode[])
    return sendStatus(reply, 200)
  })

  app.post('/podcasts/:id/match-episodes', async (req, reply) => {
    const item = podcastFor(req, reply)
    if (!item) return reply
    if (!isAdminOrUp(req.user)) return sendStatus(reply, 403)
    const updated = await quickMatchPodcastEpisodes(item, qs(req, 'override') === '1')
    if (updated) emitItem(ctx, 'item_updated', item.row.id)
    return { numEpisodesUpdated: updated }
  })

  /** Scanner.quickMatchPodcastEpisodes: episodes without an enclosure get the best title match from the feed. */
  async function quickMatchPodcastEpisodes(item: PodcastItem, overrideDetails: boolean): Promise<number> {
    const toMatch = item.media.episodes.filter((ep) => !ep.enclosureURL)
    if (!toMatch.length) return 0
    const feed = await podcastUtils.getPodcastFeed(item.media.row.feedURL ?? '')
    if (!feed) {
      app.log.error(`[Scanner] quickMatchPodcastEpisodes: Unable to quick match episodes feed not found for "${item.media.row.feedURL}"`)
      return 0
    }
    let updated = 0
    for (const ep of toMatch) {
      const match = podcastUtils.findMatchingEpisodesInFeed(feed, ep.title ?? '', 0.1)?.[0]?.episode
      if (match && updateEpisodeWithMatch(ep, match, overrideDetails)) updated++
    }
    return updated
  }

  function updateEpisodeWithMatch(ep: EpisodeRow, m: RssEpisode, overrideDetails: boolean): boolean {
    const transformed: Record<string, unknown> = {
      title: m.title || '',
      subtitle: m.subtitle || '',
      description: m.description || '',
      enclosureURL: m.enclosure?.url || null,
      enclosureSize: m.enclosure?.length || null,
      enclosureType: m.enclosure?.type || null,
      episode: m.episode || '',
      episodeType: m.episodeType || 'full',
      season: m.season || '',
      pubDate: m.pubDate || '',
      publishedAt: m.publishedAt
    }
    const current = (key: string) => (key === 'publishedAt' ? dbDateMs(ep.publishedAt) || null : (ep as unknown as Record<string, unknown>)[key])
    const changes: Record<string, unknown> = {}
    for (const key in transformed) {
      const value = transformed[key]
      if (!value) continue
      const cur = current(key)
      if (String(cur) !== String(value) && (!cur || overrideDetails)) changes[key] = key === 'publishedAt' ? toDbDate(value as number) : value
    }
    if (!Object.keys(changes).length) return false
    saveEpisode(ep.id, changes)
    return true
  }

  function saveEpisode(id: string, changes: Record<string, unknown>) {
    const keys = Object.keys(changes)
    db.prepare(`UPDATE podcastEpisodes SET ${keys.map((k) => `"${k}" = ?`).join(', ')}, updatedAt = ? WHERE id = ?`).run(...Object.values(changes), toDbDate(), id)
  }

  app.get('/podcasts/:id/episode/:episodeId', async (req, reply) => {
    const item = podcastFor(req, reply)
    if (!item) return reply
    const ep = item.media.episodes.find((e) => e.id === (req.params as { episodeId: string }).episodeId)
    if (!ep) return sendStatus(reply, 404)
    return episodeToOldJSON(ep, item.row.id)
  })

  app.patch('/podcasts/:id/episode/:episodeId', async (req, reply) => {
    const item = podcastFor(req, reply)
    if (!item) return reply
    const ep = item.media.episodes.find((e) => e.id === (req.params as { episodeId: string }).episodeId)
    if (!ep) return sendText(reply, 404, 'Episode not found')
    const body = (req.body ?? {}) as Body
    const update: Record<string, unknown> = {}
    for (const key in body) {
      if (['title', 'subtitle', 'description', 'pubDate', 'episode', 'season', 'episodeType'].includes(key) && typeof body[key] === 'string') {
        update[key] = (key === 'description' || key === 'subtitle') && body[key] ? sanitizeHtml(body[key]) : body[key]
      } else if (key === 'enclosure') {
        const enc = body.enclosure
        if (enc === null) Object.assign(update, { enclosureURL: null, enclosureSize: null, enclosureType: null })
        else if (typeof enc === 'object' && typeof enc.url === 'string') {
          update.enclosureURL = enc.url
          update.enclosureType = typeof enc.type === 'string' ? enc.type : null
          update.enclosureSize = enc.length !== undefined && enc.length !== null ? enc.length : null
        }
      } else if (key === 'chapters' && Array.isArray(body[key]) && body[key].every((ch: any) => typeof ch === 'object' && ch.title && ch.start)) {
        update.chapters = body[key]
      } else if (key === 'publishedAt' && typeof body[key] === 'number') {
        update.publishedAt = body[key]
      }
    }
    // Only what differs is saved (Sequelize's changed()).
    const changes: Record<string, unknown> = {}
    for (const [key, value] of Object.entries(update)) {
      if (key === 'chapters') {
        if (ep.chapters !== JSON.stringify(value)) changes.chapters = JSON.stringify(value)
      } else if (key === 'publishedAt') {
        if (dbDateMs(ep.publishedAt) !== value) changes.publishedAt = toDbDate(value as number)
      } else if ((ep as unknown as Record<string, unknown>)[key] !== value) {
        changes[key] = typeof value === 'object' && value !== null ? JSON.stringify(value) : value
      }
    }
    if (Object.keys(changes).length) {
      saveEpisode(ep.id, changes)
      emitItem(ctx, 'item_updated', item.row.id)
    }
    return expanded(loadItem(db, item.row.id)!)
  })

  app.delete('/podcasts/:id/episode/:episodeId', async (req, reply) => {
    const item = podcastFor(req, reply)
    if (!item) return reply
    const episodeId = (req.params as { episodeId: string }).episodeId
    const ep = item.media.episodes.find((e) => e.id === episodeId)
    if (!ep) return sendStatus(reply, 404)
    const audio = ep.audioFile ? (JSON.parse(ep.audioFile) as { ino?: string; metadata?: { path?: string } }) : null
    if (qs(req, 'hard') === '1' && audio?.metadata?.path) {
      try {
        fs.rmSync(audio.metadata.path, { recursive: true, force: true })
      } catch (err) {
        app.log.error({ err }, `[PodcastController] Failed to hard delete episode file at "${audio.metadata.path}"`)
      }
    }
    removeMediaItemsFromPlaylists(ctx, [episodeId])
    db.prepare('DELETE FROM mediaProgresses WHERE mediaItemId = ?').run(episodeId)
    db.prepare('DELETE FROM podcastEpisodes WHERE id = ?').run(episodeId)
    const files = (JSON.parse(item.row.libraryFiles || '[]') as { ino?: string }[]).filter((f) => f.ino !== audio?.ino)
    db.prepare('UPDATE libraryItems SET libraryFiles = ?, updatedAt = ? WHERE id = ?').run(JSON.stringify(files), toDbDate(), item.row.id)
    const count = item.media.episodes.length - 1
    if (item.media.row.numEpisodes !== count) db.prepare('UPDATE podcasts SET numEpisodes = ?, updatedAt = ? WHERE id = ?').run(count, toDbDate(), item.media.row.id)
    emitItem(ctx, 'item_updated', item.row.id)
    return itemToOldJSON(loadItem(db, item.row.id)!)
  })

  app.get('/libraries/:id/episode-downloads', async (req, reply) => {
    const lr = libraryMiddleware(ctx, req, reply)
    if (!lr) return reply
    return ctx.podcasts.getDownloadQueueDetails(lr.library.id)
  })

  app.get('/libraries/:id/opml', async (req, reply) => {
    const lr = libraryMiddleware(ctx, req, reply)
    if (!lr) return reply
    const perm = mediaPermissionWhere(req.user, 'p')
    const podcasts = db
      .prepare(
        `SELECT p.id, p.feedURL, p.title, p.description, p.itunesPageURL, p.language FROM podcasts p
         JOIN libraryItems li ON li.mediaId = p.id WHERE li.libraryId = ?${perm.sql.map((s) => ` AND ${s}`).join('')}`
      )
      .all(lr.library.id, ...perm.params) as Parameters<typeof opmlGenerator.generate>[0]
    return reply.type('application/xml; charset=utf-8').send(opmlGenerator.generate(podcasts))
  })

  app.get('/libraries/:id/podcast-titles', async (req, reply) => {
    const lr = libraryMiddleware(ctx, req, reply)
    if (!lr) return reply
    if (!isAdminOrUp(req.user)) return sendStatus(reply, 403)
    const rows = db
      .prepare('SELECT p.title, p.itunesId, li.id AS libraryItemId, li.libraryId FROM podcasts p JOIN libraryItems li ON li.mediaId = p.id WHERE li.libraryId = ?')
      .all(lr.library.id)
    return { podcasts: rows }
  })

  app.get('/search/podcast', async (req, reply) => {
    try {
      const term = queryString(req, 'term', '', true)
      const country = queryString(req, 'country', 'us')
      if (!term) return reply.type('application/json; charset=utf-8').send('null')
      return await iTunes.searchPodcasts(term, { country })
    } catch (err) {
      app.log.error(`[SearchController] findPodcasts: ${(err as Error).message}`)
      if (err instanceof ValidationError) return reply.code(400).send({ error: err.message })
      return reply.code(500).send({ error: 'Internal server error' })
    }
  })
}
