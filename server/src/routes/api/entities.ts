import path from 'node:path'
import type { FastifyInstance } from 'fastify'
import type { Ctx } from '../../context.js'
import { sendStatus } from '../../http.js'
import { serveImage } from '../../images.js'
import { collectionToOldJSONExpanded, collections, playlistToOldJSONExpanded, playlists } from '../../models/collections.js'
import { authorToOldJSON, canAccessItem, itemToOldJSON, itemToOldJSONExpanded, itemToOldJSONMinified, loadItem, loadItems, seriesToOldJSON, type AuthorRow, type LoadedBook, type SeriesRow } from '../../models/media.js'
import { toOldMediaProgress, type MediaProgressRow } from '../../models/mediaProgress.js'
import { canAccessLibrary } from '../../models/user.js'
import { queryBooks } from '../../queries/books.js'
import { naturalSortAsc } from '../../util/text.js'
import { qs, serialiseOpts } from './libraryContext.js'

/**
 * Read routes for single entities: items, covers, authors, series, collections, playlists (milestone 2). Ported
 * from upstream's LibraryItemController, AuthorController, SeriesController, CollectionController and
 * PlaylistController (GPL-3.0).
 */
export async function entityRoutes(app: FastifyInstance, ctx: Ctx) {
  const { db } = ctx
  const cacheDir = (kind: 'covers' | 'images') => path.join(ctx.config.metadataPath, 'cache', kind)

  // ---------- Items ----------

  app.get('/items/:id', async (req, reply) => {
    const item = loadItem(db, (req.params as { id: string }).id)
    if (!item) return sendStatus(reply, 404)
    if (!canAccessItem(req.user, item)) return sendStatus(reply, 403)
    if (qs(req, 'expanded') == '1') {
      const json = itemToOldJSONExpanded(item, serialiseOpts(ctx))
      const include = (qs(req, 'include') || '').split(',')
      if (include.includes('progress')) {
        const episodeId = qs(req, 'episode') || null
        const rows = db.prepare('SELECT * FROM mediaProgresses WHERE userId = ? ORDER BY rowid').all(req.user.id) as MediaProgressRow[]
        const match = rows.find((mp) => {
          if (episodeId && mp.mediaItemId !== episodeId) return false
          return toOldMediaProgress(mp).libraryItemId === item.row.id
        })
        json.userMediaProgress = match ? toOldMediaProgress(match) : null
      }
      // RSS feeds arrive in milestone 8; until then no item has one.
      if (include.includes('rssfeed')) json.rssFeed = null
      return json
    }
    return itemToOldJSON(item)
  })

  app.get('/items/:id/cover', async (req, reply) => {
    const id = (req.params as { id: string }).id
    return serveImage(req, reply, id, cacheDir('covers'), () => {
      const row = db
        .prepare('SELECT COALESCE(b.coverPath, p.coverPath) FROM libraryItems li LEFT JOIN books b ON b.id = li.mediaId LEFT JOIN podcasts p ON p.id = li.mediaId WHERE li.id = ?')
        .pluck()
        .get(id) as string | null | undefined
      return row
    })
  })

  // ---------- Authors ----------

  app.get('/authors/:id', async (req, reply) => {
    const author = db.prepare('SELECT * FROM authors WHERE id = ?').get((req.params as { id: string }).id) as AuthorRow | undefined
    if (!author || !canAccessLibrary(req.user, author.libraryId)) return sendStatus(reply, 404)
    const json: Record<string, unknown> = authorToOldJSON(author)
    const include = (qs(req, 'include') || '').split(',')
    if (include.includes('items')) {
      const o = serialiseOpts(ctx)
      const { rows } = queryBooks(db, {
        libraryId: author.libraryId ?? '',
        user: req.user,
        filterGroup: 'authors',
        filterValue: author.id,
        sortBy: 'addedAt',
        sortDesc: true,
        sortingIgnorePrefix: o.sortingIgnorePrefix
      })
      const items = loadItems(
        db,
        rows.map((r) => r.itemId)
      )
      if (include.includes('series')) {
        const seriesMap = new Map<string, { id: string; name: string | null; items: Record<string, any>[] }>()
        for (const item of items) {
          for (const s of (item.media as LoadedBook).series) {
            const withSeries = itemToOldJSONMinified(item, o)
            withSeries.media.metadata.series = { id: s.series.id, name: s.series.name, nameIgnorePrefix: s.series.nameIgnorePrefix, sequence: s.sequence }
            const entry = seriesMap.get(s.series.id)
            if (entry) entry.items.push(withSeries)
            else seriesMap.set(s.series.id, { id: s.series.id, name: s.series.name, items: [withSeries] })
          }
        }
        for (const entry of seriesMap.values()) entry.items = naturalSortAsc(entry.items, (li) => li.media.metadata.series.sequence)
        json.series = [...seriesMap.values()]
      }
      json.libraryItems = items.map((item) => itemToOldJSONMinified(item, o))
    }
    return json
  })

  app.get('/authors/:id/image', async (req, reply) => {
    const id = (req.params as { id: string }).id
    return serveImage(req, reply, id, cacheDir('images'), () => db.prepare('SELECT imagePath FROM authors WHERE id = ?').pluck().get(id) as string | null | undefined)
  })

  // ---------- Series ----------

  app.get('/series/:id', async (req, reply) => {
    const series = db.prepare('SELECT * FROM series WHERE id = ?').get((req.params as { id: string }).id) as SeriesRow | undefined
    if (!series || !canAccessLibrary(req.user, series.libraryId)) return sendStatus(reply, 404)
    const o = serialiseOpts(ctx)
    const { rows } = queryBooks(db, { libraryId: series.libraryId, user: req.user, filterGroup: 'series', filterValue: series.id, sortingIgnorePrefix: o.sortingIgnorePrefix })
    if (!rows.length) return sendStatus(reply, 404)
    const json: Record<string, unknown> = seriesToOldJSON(series, o)
    const include = (qs(req, 'include') || '')
      .split(',')
      .map((v) => v.trim())
      .filter((v) => !!v)
    if (include.includes('progress')) {
      const finishedBooks = new Set(db.prepare('SELECT mediaItemId FROM mediaProgresses WHERE userId = ? AND isFinished = 1').pluck().all(req.user.id) as string[])
      const finished = rows.filter((r) => finishedBooks.has(r.bookId))
      json.progress = {
        libraryItemIds: rows.map((r) => r.itemId),
        libraryItemIdsFinished: finished.map((r) => r.itemId),
        isFinished: finished.length === rows.length
      }
    }
    if (include.includes('rssfeed')) json.rssFeed = null // RSS feeds: milestone 8
    return json
  })

  // ---------- Collections ----------

  app.get('/collections', async (req) => {
    const o = serialiseOpts(ctx)
    const list = collections
      .all(db)
      .map((c) => collectionToOldJSONExpanded(db, c, req.user, o))
      .filter((c): c is NonNullable<typeof c> => !!c && canAccessLibrary(req.user, c.libraryId as string))
    return { collections: list }
  })

  app.get('/collections/:id', async (req, reply) => {
    const c = collections.byId(db, (req.params as { id: string }).id)
    if (!c || !canAccessLibrary(req.user, c.libraryId as string)) return reply.code(404).type('text/html; charset=utf-8').send('Collection not found')
    const json = collectionToOldJSONExpanded(db, c, req.user, serialiseOpts(ctx))
    if (!json) return sendStatus(reply, 404)
    return json
  })

  // ---------- Playlists ----------

  app.get('/playlists', async (req) => {
    const o = serialiseOpts(ctx)
    const list = playlists
      .forUser(db, req.user.id)
      .filter((p) => canAccessLibrary(req.user, p.libraryId as string))
      .map((p) => playlistToOldJSONExpanded(db, p, o))
    return { playlists: list }
  })

  app.get('/playlists/:id', async (req, reply) => {
    const p = playlists.byId(db, (req.params as { id: string }).id)
    if (!p) return reply.code(404).type('text/html; charset=utf-8').send('Playlist not found')
    if (p.userId !== req.user.id) return sendStatus(reply, 403)
    if (!canAccessLibrary(req.user, p.libraryId as string)) return reply.code(404).type('text/html; charset=utf-8').send('Playlist not found')
    return playlistToOldJSONExpanded(db, p, serialiseOpts(ctx))
  })
}
