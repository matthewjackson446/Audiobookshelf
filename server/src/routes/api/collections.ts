// Talevault Server: an Audiobookshelf-compatible server.
// Ported from Audiobookshelf's CollectionController and PlaylistController (https://github.com/advplyr/audiobookshelf),
// GPL-3.0. Changes: Fastify routes and raw SQL in place of Express and Sequelize.
import { feedToOldJSON } from '../../feeds/manager.js'
import { randomUUID } from 'node:crypto'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import type { Ctx } from '../../context.js'
import type { Db } from '../../db/index.js'
import { toDbDate } from '../../db/values.js'
import { sendNull, sendStatus, sendText } from '../../http.js'
import { collectionToOldJSONExpanded, collections, playlistToOldJSONExpanded, playlists, type CollectionRow, type PlaylistRow } from '../../models/collections.js'
import { episodeToOldJSONExpanded, itemToOldJSONExpanded, itemToOldJSONMinified, loadItem, loadItems, type LoadedItem } from '../../models/media.js'
import { canAccessLibrary, canDelete, canUpdate } from '../../models/user.js'
import { stripAllTags } from '../../vendor/abs.js'
import { serialiseOpts } from './libraryContext.js'

type Body = Record<string, unknown>
const body = (req: FastifyRequest): Body => (req.body && typeof req.body === 'object' ? (req.body as Body) : {})
const params = (req: FastifyRequest) => req.params as Record<string, string>
const placeholders = (n: number) => Array(n).fill('?').join(', ')

/** Library items by id restricted as upstream's findAll({ where }) is: only those that exist and match. */
function itemRows(db: Db, ids: string[], where: { libraryId?: string | null; mediaType?: string } = {}) {
  if (!ids.length) return [] as { id: string; mediaId: string; mediaType: string; libraryId: string }[]
  let sql = `SELECT id, mediaId, mediaType, libraryId FROM libraryItems WHERE id IN (${placeholders(ids.length)})`
  const args: unknown[] = [...ids]
  if (where.libraryId !== undefined) {
    sql += ' AND libraryId IS ?'
    args.push(where.libraryId)
  }
  if (where.mediaType) {
    sql += ' AND mediaType = ?'
    args.push(where.mediaType)
  }
  return db.prepare(sql).all(...args) as { id: string; mediaId: string; mediaType: string; libraryId: string }[]
}

interface CollectionBookRow {
  id: string
  bookId: string
  order: number | null
}
interface PlaylistMediaItemRow {
  id: string
  mediaItemId: string
  mediaItemType: string
  order: number | null
  /** The library item the media belongs to, as upstream's mediaItem.libraryItem (null when it's gone). */
  libraryItemId: string | null
}

const collectionBooks = (db: Db, collectionId: string) =>
  db.prepare('SELECT id, bookId, "order" FROM collectionBooks WHERE collectionId = ? ORDER BY "order" ASC, rowid').all(collectionId) as CollectionBookRow[]

const playlistMediaItems = (db: Db, playlistId: string) =>
  db
    .prepare(
      `SELECT pmi.id, pmi.mediaItemId, pmi.mediaItemType, pmi."order", li.id AS libraryItemId FROM playlistMediaItems pmi
       LEFT JOIN libraryItems li ON pmi.mediaItemType = 'book' AND li.mediaId = pmi.mediaItemId
       WHERE pmi.playlistId = ? ORDER BY pmi."order" ASC, pmi.rowid`
    )
    .all(playlistId) as PlaylistMediaItemRow[]

/** The JSON upstream appends to a playlist's items when adding one, without reloading the playlist. */
function playlistItemJSON(ctx: Ctx, item: LoadedItem, episodeId?: string) {
  const o = serialiseOpts(ctx)
  if (episodeId && item.media.kind === 'podcast') {
    const ep = item.media.episodes?.find((e) => e.id === episodeId)
    return { episodeId, episode: ep ? episodeToOldJSONExpanded(ep, item.row.id) : null, libraryItemId: item.row.id, libraryItem: itemToOldJSONMinified(item, o) }
  }
  return { libraryItemId: item.row.id, libraryItem: itemToOldJSONExpanded(item, o) }
}

export async function collectionRoutes(app: FastifyInstance, ctx: Ctx) {
  const { db, sockets } = ctx
  const now = () => toDbDate()

  // ---------- Collections ----------

  /** Upstream's CollectionController.middleware: 404s, then the update/delete permission checks. */
  const collectionMiddleware = (req: FastifyRequest, reply: FastifyReply): CollectionRow | null | false => {
    let c: CollectionRow | null = null
    const id = params(req).id
    if (id) {
      c = collections.byId(db, id) ?? null
      if (!c || !canAccessLibrary(req.user, c.libraryId as string)) {
        sendText(reply, 404, 'Collection not found')
        return false
      }
    }
    const method = req.method
    const bookId = params(req).bookId
    if (method === 'DELETE' && !bookId && !canDelete(req.user)) {
      sendStatus(reply, 403)
      return false
    } else if ((method === 'PATCH' || method === 'POST' || (method === 'DELETE' && bookId)) && !canUpdate(req.user)) {
      sendStatus(reply, 403)
      return false
    }
    return c
  }

  const expandCollection = (c: CollectionRow, user = undefined as FastifyRequest['user'] | undefined) =>
    collectionToOldJSONExpanded(db, collections.byId(db, c.id) ?? c, user ?? null, serialiseOpts(ctx))

  app.post('/collections', async (req, reply) => {
    if (collectionMiddleware(req, reply) === false) return reply
    const b = body(req)
    const nameCleaned = stripAllTags(b.name)
    if (!nameCleaned || !b.libraryId) return sendText(reply, 400, 'Invalid collection data')
    if (b.description && typeof b.description !== 'string') return sendText(reply, 400, 'Invalid collection description')
    if (!canAccessLibrary(req.user, b.libraryId as string)) return sendStatus(reply, 403)
    const libraryItemIds = (Array.isArray(b.books) ? b.books : []).filter((x): x is string => !!x && typeof x == 'string')
    if (!libraryItemIds.length) return sendText(reply, 400, 'Invalid collection data. No books')
    const rows = itemRows(db, libraryItemIds, { libraryId: b.libraryId as string, mediaType: 'book' })
    if (rows.length !== libraryItemIds.length) return sendText(reply, 400, 'Invalid collection data. Invalid books')

    const id = randomUUID()
    const ts = now()
    try {
      db.transaction(() => {
        db.prepare('INSERT INTO collections (id, name, description, createdAt, updatedAt, libraryId) VALUES (?, ?, ?, ?, ?, ?)').run(
          id,
          nameCleaned,
          (b.description as string) || null,
          ts,
          ts,
          b.libraryId
        )
        const insert = db.prepare('INSERT INTO collectionBooks (id, "order", createdAt, bookId, collectionId) VALUES (?, ?, ?, ?, ?)')
        libraryItemIds.forEach((lid, index) => insert.run(randomUUID(), index + 1, ts, rows.find((r) => r.id === lid)!.mediaId, id))
      })()
    } catch {
      return sendText(reply, 500, 'Failed to create collection')
    }
    const json = expandCollection(collections.byId(db, id)!, req.user)
    if (json) sockets.clientEmitter(req.user.id, 'collection_added', json)
    return json ?? sendNull(reply)
  })

  app.get('/collections', async (req) => {
    const o = serialiseOpts(ctx)
    const list = collections
      .all(db)
      .map((c) => collectionToOldJSONExpanded(db, c, req.user, o))
      .filter((c): c is NonNullable<typeof c> => !!c && canAccessLibrary(req.user, c.libraryId as string))
    return { collections: list }
  })

  app.get('/collections/:id', async (req, reply) => {
    const c = collectionMiddleware(req, reply)
    if (!c) return reply
    const json = expandCollection(c, req.user)
    if (!json) return sendStatus(reply, 404)
    // ?include=rssfeed adds the open feed, without its episodes (upstream loads the feed alone).
    if (String((req.query as Record<string, unknown>).include ?? '').split(',').includes('rssfeed')) {
      const feed = ctx.feeds.findFeedForEntityId(c.id)
      if (feed) (json as Record<string, unknown>).rssFeed = feedToOldJSON({ ...feed, feedEpisodes: [] })
    }
    return json
  })

  app.patch('/collections/:id', async (req, reply) => {
    const c = collectionMiddleware(req, reply)
    if (!c) return reply
    const b = body(req)
    let wasUpdated = false
    const set: Record<string, unknown> = {}
    if (b.description !== undefined && b.description !== c.description) {
      set.description = b.description
      wasUpdated = true
    }
    if (b.name !== undefined && typeof b.name === 'string') {
      const nameCleaned = stripAllTags(b.name)
      if (nameCleaned !== c.name) {
        set.name = nameCleaned
        wasUpdated = true
      }
    }
    if (wasUpdated) {
      const keys = Object.keys(set)
      db.prepare(`UPDATE collections SET ${keys.map((k) => `${k} = ?`).join(', ')}, updatedAt = ? WHERE id = ?`).run(
        ...keys.map((k) => (typeof set[k] === 'object' && set[k] !== null ? JSON.stringify(set[k]) : set[k])),
        now(),
        c.id
      )
    }

    // A books array reorders the collection.
    if (Array.isArray(b.books) && b.books.length) {
      const order = b.books as unknown[]
      const cbs = db
        .prepare(
          'SELECT cb.id, cb.bookId, cb."order", li.id AS libraryItemId FROM collectionBooks cb JOIN libraryItems li ON li.mediaId = cb.bookId WHERE cb.collectionId = ? ORDER BY cb."order" ASC, cb.rowid'
        )
        .all(c.id) as (CollectionBookRow & { libraryItemId: string })[]
      cbs.sort((x, y) => order.findIndex((lid) => lid === x.libraryItemId) - order.findIndex((lid) => lid === y.libraryItemId))
      let booksUpdated = false
      const update = db.prepare('UPDATE collectionBooks SET "order" = ? WHERE id = ?')
      cbs.forEach((cb, i) => {
        if (cb.order !== i + 1) {
          update.run(i + 1, cb.id)
          booksUpdated = true
        }
      })
      if (booksUpdated) {
        db.prepare('UPDATE collections SET updatedAt = ? WHERE id = ?').run(now(), c.id)
        wasUpdated = true
      }
    }

    const json = expandCollection(c, req.user)
    if (wasUpdated && json) sockets.clientEmitter(req.user.id, 'collection_updated', json)
    return json ?? sendNull(reply)
  })

  app.delete('/collections/:id', async (req, reply) => {
    const c = collectionMiddleware(req, reply)
    if (!c) return reply
    const json = expandCollection(c, req.user)
    ctx.feeds.closeFeedForEntityId(c.id)
    if (json) sockets.clientEmitter(req.user.id, 'collection_removed', json)
    db.prepare('DELETE FROM collections WHERE id = ?').run(c.id)
    return sendStatus(reply, 200)
  })

  app.post('/collections/:id/book', async (req, reply) => {
    const c = collectionMiddleware(req, reply)
    if (!c) return reply
    const b = body(req)
    const li = typeof b.id === 'string' ? (db.prepare('SELECT libraryId, mediaId FROM libraryItems WHERE id = ?').get(b.id) as { libraryId: string; mediaId: string } | undefined) : undefined
    if (!li) return sendText(reply, 404, 'Book not found')
    if (li.libraryId !== c.libraryId) return sendText(reply, 400, 'Book in different library')
    const cbs = collectionBooks(db, c.id)
    if (cbs.some((cb) => cb.bookId === li.mediaId)) return sendText(reply, 400, 'Book already in collection')
    try {
      db.prepare('INSERT INTO collectionBooks (id, "order", createdAt, bookId, collectionId) VALUES (?, ?, ?, ?, ?)').run(randomUUID(), cbs.length + 1, now(), li.mediaId, c.id)
    } catch {
      return sendText(reply, 400, 'Book already in collection')
    }
    const json = expandCollection(c, req.user)
    if (json) sockets.clientEmitter(req.user.id, 'collection_updated', json)
    return json ?? sendNull(reply)
  })

  app.delete('/collections/:id/book/:bookId', async (req, reply) => {
    const c = collectionMiddleware(req, reply)
    if (!c) return reply
    const li = db.prepare('SELECT mediaId FROM libraryItems WHERE id = ?').get(params(req).bookId) as { mediaId: string } | undefined
    if (!li) return sendStatus(reply, 404)
    const cbs = collectionBooks(db, c.id)
    const toRemove = cbs.find((cb) => cb.bookId === li.mediaId)
    if (toRemove) {
      db.prepare('DELETE FROM collectionBooks WHERE id = ?').run(toRemove.id)
      let order = 1
      const update = db.prepare('UPDATE collectionBooks SET "order" = ? WHERE id = ?')
      for (const cb of cbs) {
        if (cb.bookId === li.mediaId) continue
        if (cb.order !== order) update.run(order, cb.id)
        order++
      }
      const json = expandCollection(c, req.user)
      if (json) sockets.clientEmitter(req.user.id, 'collection_updated', json)
      return json ?? sendNull(reply)
    }
    return expandCollection(c, req.user) ?? sendNull(reply)
  })

  app.post('/collections/:id/batch/add', async (req, reply) => {
    const c = collectionMiddleware(req, reply)
    if (!c) return reply
    const b = body(req)
    const ids = (Array.isArray(b.books) ? b.books : []).filter((x): x is string => !!x && typeof x == 'string')
    if (!ids.length) return sendText(reply, 400, 'Invalid request body')
    const rows = itemRows(db, ids, { libraryId: c.libraryId, mediaType: 'book' })
    if (!rows.length) return sendText(reply, 400, 'Invalid request body. No valid books')
    const cbs = collectionBooks(db, c.id)
    let order = cbs.length + 1
    const toAdd: { bookId: string; order: number }[] = []
    for (const r of rows) {
      if (!cbs.some((cb) => cb.bookId === r.mediaId) && !toAdd.some((a) => a.bookId === r.mediaId)) toAdd.push({ bookId: r.mediaId, order: order++ })
    }
    if (toAdd.length) {
      const ts = now()
      const insert = db.prepare('INSERT OR IGNORE INTO collectionBooks (id, "order", createdAt, bookId, collectionId) VALUES (?, ?, ?, ?, ?)')
      db.transaction(() => toAdd.forEach((a) => insert.run(randomUUID(), a.order, ts, a.bookId, c.id)))()
      const json = expandCollection(c, req.user)
      if (json) sockets.clientEmitter(req.user.id, 'collection_updated', json)
      return json ?? sendNull(reply)
    }
    return expandCollection(c, req.user) ?? sendNull(reply)
  })

  app.post('/collections/:id/batch/remove', async (req, reply) => {
    const c = collectionMiddleware(req, reply)
    if (!c) return reply
    const b = body(req)
    const ids = (Array.isArray(b.books) ? b.books : []).filter((x): x is string => !!x && typeof x == 'string')
    if (!ids.length) return sendText(reply, 500, 'Invalid request body')
    const mediaIds = new Set(itemRows(db, ids).map((r) => r.mediaId))
    const cbs = collectionBooks(db, c.id)
    let order = 1
    let hasUpdated = false
    const del = db.prepare('DELETE FROM collectionBooks WHERE id = ?')
    const update = db.prepare('UPDATE collectionBooks SET "order" = ? WHERE id = ?')
    for (const cb of cbs) {
      if (mediaIds.has(cb.bookId)) {
        del.run(cb.id)
        hasUpdated = true
        continue
      } else if (cb.order !== order) {
        update.run(order, cb.id)
        hasUpdated = true
      }
      order++
    }
    const json = expandCollection(c, req.user)
    if (hasUpdated && json) sockets.clientEmitter(req.user.id, 'collection_updated', json)
    return json ?? sendNull(reply)
  })

  // ---------- Playlists ----------

  const playlistMiddleware = (req: FastifyRequest, reply: FastifyReply): PlaylistRow | false => {
    const p = playlists.byId(db, params(req).id!)
    if (!p) {
      sendText(reply, 404, 'Playlist not found')
      return false
    }
    if (p.userId !== req.user.id) {
      sendStatus(reply, 403)
      return false
    }
    if (!canAccessLibrary(req.user, p.libraryId as string)) {
      sendText(reply, 404, 'Playlist not found')
      return false
    }
    return p
  }

  const expandPlaylist = (p: PlaylistRow) => playlistToOldJSONExpanded(db, playlists.byId(db, p.id) ?? p, serialiseOpts(ctx)) as Record<string, unknown> & { items: unknown[] }

  const insertPlaylistItems = (playlistId: string, items: { mediaItemId: string; mediaItemType: string; order: number }[]) => {
    const ts = now()
    const insert = db.prepare('INSERT INTO playlistMediaItems (id, mediaItemId, mediaItemType, "order", createdAt, playlistId) VALUES (?, ?, ?, ?, ?, ?)')
    for (const i of items) insert.run(randomUUID(), i.mediaItemId, i.mediaItemType, i.order, ts, playlistId)
  }

  const validItems = (items: unknown) =>
    Array.isArray(items) &&
    items.length > 0 &&
    !items.some((i) => !i?.libraryItemId || typeof i.libraryItemId !== 'string' || (i.episodeId && typeof i.episodeId !== 'string'))

  app.post('/playlists', async (req, reply) => {
    const b = body(req)
    const nameCleaned = stripAllTags(b.name)
    if (!nameCleaned || !b.libraryId) return sendText(reply, 400, 'Invalid playlist data')
    if (b.description && typeof b.description !== 'string') return sendText(reply, 400, 'Invalid playlist description')
    if (!canAccessLibrary(req.user, b.libraryId as string)) return sendStatus(reply, 403)
    const items = (Array.isArray(b.items) ? b.items : []) as { libraryItemId?: unknown; episodeId?: unknown }[]
    const isPodcast = items.some((i) => i?.episodeId)
    const libraryItemIds = new Set<string>()
    for (const item of items) {
      if (!item?.libraryItemId || typeof item.libraryItemId !== 'string') return sendText(reply, 400, 'Invalid playlist item')
      if (isPodcast && (!item.episodeId || typeof item.episodeId !== 'string')) return sendText(reply, 400, 'Invalid playlist item episodeId')
      else if (!isPodcast && item.episodeId) return sendText(reply, 400, 'Invalid playlist item episodeId')
      libraryItemIds.add(item.libraryItemId)
    }
    const rows = itemRows(db, [...libraryItemIds], { libraryId: b.libraryId as string, mediaType: isPodcast ? 'podcast' : 'book' })
    if (rows.length !== libraryItemIds.size) return sendText(reply, 400, 'Invalid playlist data. Invalid items')
    if (isPodcast) {
      const epIds = items.map((i) => i.episodeId as string)
      const found = db.prepare(`SELECT COUNT(*) FROM podcastEpisodes WHERE id IN (${placeholders(epIds.length)})`).pluck().get(...epIds) as number
      if (found !== epIds.length) return sendText(reply, 400, 'Invalid playlist data. Invalid podcast episodes')
    }
    const id = randomUUID()
    const ts = now()
    try {
      db.transaction(() => {
        db.prepare('INSERT INTO playlists (id, name, description, createdAt, updatedAt, libraryId, userId) VALUES (?, ?, ?, ?, ?, ?, ?)').run(
          id,
          nameCleaned,
          (b.description as string) || null,
          ts,
          ts,
          b.libraryId,
          req.user.id
        )
        insertPlaylistItems(
          id,
          items.map((item, index) => ({
            mediaItemId: (item.episodeId as string) || rows.find((r) => r.id === item.libraryItemId)!.mediaId,
            mediaItemType: item.episodeId ? 'podcastEpisode' : 'book',
            order: index + 1
          }))
        )
      })()
    } catch {
      return sendText(reply, 500, 'Failed to create playlist')
    }
    const json = expandPlaylist(playlists.byId(db, id)!)
    sockets.clientEmitter(req.user.id, 'playlist_added', json)
    return json
  })

  app.get('/playlists', async (req) => {
    const o = serialiseOpts(ctx)
    const list = playlists
      .forUser(db, req.user.id)
      .filter((p) => canAccessLibrary(req.user, p.libraryId as string))
      .map((p) => playlistToOldJSONExpanded(db, p, o))
    return { playlists: list }
  })

  app.get('/playlists/:id', async (req, reply) => {
    const p = playlistMiddleware(req, reply)
    if (!p) return reply
    return expandPlaylist(p)
  })

  app.patch('/playlists/:id', async (req, reply) => {
    const p = playlistMiddleware(req, reply)
    if (!p) return reply
    const b = body(req)
    if (b.libraryId || b.userId) return sendText(reply, 400, 'Invalid playlist data. Cannot update libraryId or userId')
    if (b.name && typeof b.name !== 'string') return sendText(reply, 400, 'Invalid playlist name')
    if (b.description && typeof b.description !== 'string') return sendText(reply, 400, 'Invalid playlist description')
    if (b.items && (!Array.isArray(b.items) || !(b.items.length === 0 || validItems(b.items)))) return sendText(reply, 400, 'Invalid playlist items')

    const set: Record<string, string> = {}
    const nameCleaned = stripAllTags(b.name)
    if (nameCleaned && nameCleaned !== p.name) set.name = nameCleaned
    if (b.description && b.description !== p.description) set.description = b.description as string
    let wasUpdated = false
    const keys = Object.keys(set)
    if (keys.length) {
      db.prepare(`UPDATE playlists SET ${keys.map((k) => `${k} = ?`).join(', ')}, updatedAt = ? WHERE id = ?`).run(...keys.map((k) => set[k]), now(), p.id)
      wasUpdated = true
    }

    const items = b.items as { libraryItemId: string; episodeId?: string }[] | undefined
    if (items?.length) {
      const libraryItemIds = [...new Set(items.map((i) => i.libraryItemId))]
      const rows = itemRows(db, libraryItemIds)
      if (rows.length !== libraryItemIds.length) return sendText(reply, 400, 'Invalid playlist items. Items not found')
      const existing = playlistMediaItems(db, p.id)
      if (existing.length !== items.length) return sendText(reply, 400, 'Invalid playlist items. Length mismatch')
      const newOrder = items.map((i) => i.episodeId || rows.find((r) => r.id === i.libraryItemId)!.mediaId)
      existing.sort((x, y) => newOrder.findIndex((m) => m === x.mediaItemId) - newOrder.findIndex((m) => m === y.mediaItemId))
      const update = db.prepare('UPDATE playlistMediaItems SET "order" = ? WHERE id = ?')
      existing.forEach((pmi, index) => {
        if (pmi.order !== index + 1) {
          update.run(index + 1, pmi.id)
          wasUpdated = true
        }
      })
    }

    const json = expandPlaylist(p)
    if (wasUpdated) sockets.clientEmitter(p.userId, 'playlist_updated', json)
    return json
  })

  app.delete('/playlists/:id', async (req, reply) => {
    const p = playlistMiddleware(req, reply)
    if (!p) return reply
    const json = expandPlaylist(p)
    db.prepare('DELETE FROM playlists WHERE id = ?').run(p.id)
    sockets.clientEmitter(p.userId, 'playlist_removed', json)
    return sendStatus(reply, 200)
  })

  app.post('/playlists/:id/item', async (req, reply) => {
    const p = playlistMiddleware(req, reply)
    if (!p) return reply
    const b = body(req)
    if (!b.libraryItemId) return sendText(reply, 400, 'Request body has no libraryItemId')
    const item = typeof b.libraryItemId === 'string' ? loadItem(db, b.libraryItemId) : null
    if (!item) return sendText(reply, 400, 'Library item not found')
    if (item.row.libraryId !== p.libraryId) return sendText(reply, 400, 'Library item in different library')
    const isPodcast = item.media.kind === 'podcast'
    const episodeId = b.episodeId as string | undefined
    if ((episodeId && !isPodcast) || (isPodcast && !episodeId)) return sendText(reply, 400, 'Invalid item to add for this library type')
    if (episodeId && !(item.media.kind === 'podcast' && item.media.episodes?.some((e) => e.id === episodeId)))
      return sendText(reply, 400, 'Episode not found in library item')
    const pmis = playlistMediaItems(db, p.id)
    const has = episodeId ? pmis.some((pmi) => pmi.mediaItemId === episodeId) : pmis.some((pmi) => pmi.libraryItemId === item.row.id)
    if (has) return sendText(reply, 400, 'Item already in playlist')
    // Upstream builds the response before adding, then appends the new item, so lastUpdate is unchanged.
    const json = expandPlaylist(p)
    insertPlaylistItems(p.id, [{ mediaItemId: episodeId || item.row.mediaId, mediaItemType: episodeId ? 'podcastEpisode' : 'book', order: pmis.length + 1 }])
    json.items.push(playlistItemJSON(ctx, item, episodeId))
    sockets.clientEmitter(p.userId, 'playlist_updated', json)
    return json
  })

  const removeFromPlaylist = (p: PlaylistRow, pmis: PlaylistMediaItemRow[], target: { libraryItemId?: string; episodeId?: string }) => {
    const pmi = target.episodeId ? pmis.find((x) => x.mediaItemId === target.episodeId) : pmis.find((x) => x.libraryItemId && x.libraryItemId === target.libraryItemId)
    if (!pmi) return null
    db.prepare('DELETE FROM playlistMediaItems WHERE id = ?').run(pmi.id)
    return pmis.filter((x) => x.id !== pmi.id)
  }

  app.delete('/playlists/:id/item/:libraryItemId/:episodeId?', async (req, reply) => {
    const p = playlistMiddleware(req, reply)
    if (!p) return reply
    const { libraryItemId, episodeId } = params(req)
    const remaining = removeFromPlaylist(p, playlistMediaItems(db, p.id), { libraryItemId, episodeId })
    if (!remaining) return sendText(reply, 404, 'Media item not found in playlist')
    const update = db.prepare('UPDATE playlistMediaItems SET "order" = ? WHERE id = ?')
    remaining.forEach((pmi, index) => {
      if (pmi.order !== index + 1) update.run(index + 1, pmi.id)
    })
    const json = expandPlaylist(p)
    if (!json.items.length) {
      db.prepare('DELETE FROM playlists WHERE id = ?').run(p.id)
      sockets.clientEmitter(p.userId, 'playlist_removed', json)
    } else {
      sockets.clientEmitter(p.userId, 'playlist_updated', json)
    }
    return json
  })

  app.post('/playlists/:id/batch/add', async (req, reply) => {
    const p = playlistMiddleware(req, reply)
    if (!p) return reply
    const b = body(req)
    if (!validItems(b.items)) return sendText(reply, 400, 'Invalid request body items')
    const items = b.items as { libraryItemId: string; episodeId?: string }[]
    const ids = [...new Set(items.map((i) => i.libraryItemId).filter((i) => i))]
    const loaded = loadItems(db, itemRows(db, ids, { libraryId: p.libraryId }).map((r) => r.id), { episodes: true })
    if (loaded.length !== ids.length) return sendText(reply, 400, 'Invalid request body items')
    const pmis = playlistMediaItems(db, p.id)
    const json = expandPlaylist(p)
    let order = pmis.length + 1
    const toAdd: { mediaItemId: string; mediaItemType: string; order: number }[] = []
    for (const i of items) {
      const item = loaded.find((l) => l.row.id === i.libraryItemId)!
      const mediaItemId = i.episodeId || item.row.mediaId
      // Upstream checks only what was already there, so a duplicate within the request is added twice.
      if (pmis.some((pmi) => pmi.mediaItemId === mediaItemId)) continue
      toAdd.push({ mediaItemId, mediaItemType: i.episodeId ? 'podcastEpisode' : 'book', order: order++ })
      json.items.push(playlistItemJSON(ctx, item, i.episodeId))
    }
    if (toAdd.length) {
      insertPlaylistItems(p.id, toAdd)
      sockets.clientEmitter(p.userId, 'playlist_updated', json)
    }
    return json
  })

  app.post('/playlists/:id/batch/remove', async (req, reply) => {
    const p = playlistMiddleware(req, reply)
    if (!p) return reply
    const b = body(req)
    if (!validItems(b.items)) return sendText(reply, 400, 'Invalid request body items')
    let pmis = playlistMediaItems(db, p.id)
    let hasUpdated = false
    for (const i of b.items as { libraryItemId: string; episodeId?: string }[]) {
      const remaining = removeFromPlaylist(p, pmis, i)
      if (!remaining) continue
      pmis = remaining
      hasUpdated = true
    }
    const json = expandPlaylist(p)
    if (hasUpdated) {
      if (!pmis.length) {
        db.prepare('DELETE FROM playlists WHERE id = ?').run(p.id)
        sockets.clientEmitter(p.userId, 'playlist_removed', json)
      } else {
        sockets.clientEmitter(p.userId, 'playlist_updated', json)
      }
    }
    return json
  })

  app.post('/playlists/collection/:collectionId', async (req, reply) => {
    const c = collections.byId(db, params(req).collectionId!)
    if (!c || !canAccessLibrary(req.user, c.libraryId as string)) return sendText(reply, 404, 'Collection not found')
    const expanded = expandCollection(c, req.user)
    if (!expanded) return sendText(reply, 404, 'Collection not found')
    const books = expanded.books as { media: { id: string } }[]
    if (!books.length) return sendText(reply, 400, 'Collection has no books')
    const id = randomUUID()
    const ts = now()
    try {
      db.transaction(() => {
        db.prepare('INSERT INTO playlists (id, name, description, createdAt, updatedAt, libraryId, userId) VALUES (?, ?, ?, ?, ?, ?, ?)').run(
          id,
          c.name,
          c.description || null,
          ts,
          ts,
          c.libraryId,
          req.user.id
        )
        insertPlaylistItems(
          id,
          books.map((book, index) => ({ mediaItemId: book.media.id, mediaItemType: 'book', order: index + 1 }))
        )
      })()
    } catch {
      return sendText(reply, 500, 'Failed to create playlist')
    }
    const json = expandPlaylist(playlists.byId(db, id)!)
    sockets.clientEmitter(req.user.id, 'playlist_added', json)
    return json
  })
}
