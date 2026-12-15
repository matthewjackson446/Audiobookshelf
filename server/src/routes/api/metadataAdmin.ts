// Talevault Server: an Audiobookshelf-compatible server.
// Ported from Audiobookshelf's AuthorController (update, delete, uploadImage, deleteImage, match), AuthorFinder.saveAuthorImage, SeriesController.update
// and MiscController (renameTag, deleteTag, renameGenre, deleteGenre) (https://github.com/advplyr/audiobookshelf),
// GPL-3.0. Changes: Fastify routes and raw SQL in place of Express and Sequelize.
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import type { Ctx } from '../../context.js'
import { toPosix } from '../../covers.js'
import { parseJson, toDbDate } from '../../db/values.js'
import { sendStatus, sendText } from '../../http.js'
import { emitItem, emitItems, purgeImageCache, saveMetadataFile } from '../../models/itemWrites.js'
import { authorToOldJSON, authorToOldJSONExpanded, seriesToOldJSON, type AuthorRow, type SeriesRow } from '../../models/media.js'
import { authorFinder, isValidASIN, type AuthorSearchResult } from '../../metadata/abs.js'
import { downloadImageFile } from '../../net/download.js'
import { queryBooks } from '../../queries/books.js'
import { canAccessLibrary, canDelete, canUpdate, canUpload, isAdminOrUp } from '../../models/user.js'
import { nameToLastFirst, sanitizeHtml } from '../../vendor/abs.js'
import { serialiseOpts } from './libraryContext.js'

type Body = Record<string, any>

export async function metadataAdminRoutes(app: FastifyInstance, ctx: Ctx) {
  const { db } = ctx
  const numBooks = (authorId: string) => db.prepare('SELECT count(*) FROM bookAuthors WHERE authorId = ?').pluck().get(authorId) as number
  /** Upstream's getAllLibraryItemsForAuthor: library item ids for the author's books. */
  const itemIdsForAuthor = (authorId: string) =>
    db.prepare('SELECT li.id FROM bookAuthors ba JOIN libraryItems li ON li.mediaId = ba.bookId WHERE ba.authorId = ? ORDER BY ba.rowid').pluck().all(authorId) as string[]

  // ---------- Authors ----------

  function authorFor(req: FastifyRequest, reply: FastifyReply): AuthorRow | null {
    const author = db.prepare('SELECT * FROM authors WHERE id = ?').get((req.params as { id: string }).id) as AuthorRow | undefined
    if (!author || !canAccessLibrary(req.user, author.libraryId)) return void sendStatus(reply, 404), null
    if (req.method === 'DELETE' && !canDelete(req.user)) return void sendStatus(reply, 403), null
    if ((req.method === 'PATCH' || req.method === 'POST') && !canUpdate(req.user)) return void sendStatus(reply, 403), null
    return author
  }

  const reloadAuthor = (id: string) => db.prepare('SELECT * FROM authors WHERE id = ?').get(id) as AuthorRow

  app.patch('/authors/:id', async (req, reply) => {
    const author = authorFor(req, reply)
    if (!author) return reply
    const body = (req.body ?? {}) as Body
    const payload: Record<string, string | null> = {}
    for (const key in body) {
      if (['name', 'description', 'asin'].includes(key) && (typeof body[key] === 'string' || body[key] === null)) payload[key] = body[key]
    }
    if (payload.description) payload.description = sanitizeHtml(payload.description) || null
    if (!Object.keys(payload).length) return sendText(reply, 400, 'Invalid request payload. No valid keys found')

    const nameUpdate = payload.name !== undefined && payload.name !== author.name
    if (nameUpdate) payload.lastFirst = payload.name ? nameToLastFirst(payload.name) : null

    const existing = nameUpdate
      ? (db.prepare('SELECT * FROM authors WHERE id != ? AND name = ? AND libraryId = ? LIMIT 1').get(author.id, payload.name, author.libraryId) as AuthorRow | undefined)
      : undefined
    if (existing) {
      // Merge into the author that already has the name.
      const itemIds = itemIdsForAuthor(author.id)
      if (itemIds.length) {
        const bookIds = db.prepare('SELECT bookId FROM bookAuthors WHERE authorId = ? ORDER BY rowid').pluck().all(author.id) as string[]
        db.prepare('DELETE FROM bookAuthors WHERE authorId = ?').run(author.id)
        const insert = db.prepare('INSERT OR IGNORE INTO bookAuthors (id, createdAt, bookId, authorId) VALUES (?, ?, ?, ?)')
        for (const bookId of bookIds) insert.run(randomUUID(), toDbDate(), bookId, existing.id)
        for (const id of itemIds) saveMetadataFile(ctx, id)
        emitItems(ctx, 'items_updated', itemIds)
      }
      const oldJson = authorToOldJSON(author)
      db.prepare('DELETE FROM authors WHERE id = ?').run(author.id)
      ctx.sockets.emitter('author_removed', oldJson)
      ctx.sockets.emitter('author_updated', authorToOldJSONExpanded(existing, numBooks(existing.id)))
      return { author: authorToOldJSON(existing), merged: true }
    }

    if (!nameUpdate && !author.lastFirst) payload.lastFirst = author.name ? nameToLastFirst(author.name) : null
    const row = author as unknown as Record<string, unknown>
    const changed = Object.keys(payload).filter((k) => row[k] !== payload[k])
    let updated = false
    if (changed.length) {
      db.prepare(`UPDATE authors SET ${changed.map((k) => `"${k}" = ?`).join(', ')}, updatedAt = ? WHERE id = ?`).run(...changed.map((k) => payload[k]), toDbDate(), author.id)
      updated = true
    }
    const fresh = reloadAuthor(author.id)
    if (updated) {
      let count: number
      if (nameUpdate) {
        const itemIds = itemIdsForAuthor(author.id)
        count = itemIds.length
        for (const id of itemIds) saveMetadataFile(ctx, id)
        emitItems(ctx, 'items_updated', itemIds)
      } else count = numBooks(author.id)
      ctx.sockets.emitter('author_updated', authorToOldJSONExpanded(fresh, count))
    }
    return { author: authorToOldJSON(fresh), updated }
  })

  app.delete('/authors/:id', async (req, reply) => {
    const author = authorFor(req, reply)
    if (!author) return reply
    if (author.imagePath) purgeImageCache(ctx, author.id, 'images')
    const itemIds = itemIdsForAuthor(author.id)
    db.prepare('DELETE FROM authors WHERE id = ?').run(author.id)
    for (const id of itemIds) saveMetadataFile(ctx, id)
    ctx.sockets.emitter('author_removed', authorToOldJSON(author))
    return sendStatus(reply, 200)
  })

  app.post('/authors/:id/image', async (req, reply) => {
    const author = authorFor(req, reply)
    if (!author) return reply
    if (!canUpload(req.user)) return sendStatus(reply, 403)
    const url = ((req.body ?? {}) as Body).url
    if (!url) return sendText(reply, 400, `Invalid request payload. 'url' not in request body`)
    if (!url.startsWith?.('http:') && !url.startsWith?.('https:')) return sendText(reply, 400, `Invalid request payload. Invalid url "${url}"`)
    const dir = path.join(ctx.config.metadataPath, 'authors')
    fs.mkdirSync(dir, { recursive: true })
    const ext = String(url).toLowerCase().split('.').pop() === 'png' ? 'png' : 'jpg'
    const out = path.join(dir, `${author.id}.${ext}`)
    try {
      await downloadImageFile(url, out)
    } catch (err) {
      return sendText(reply, 400, (err as Error).message || 'Unknown error')
    }
    if (author.imagePath) purgeImageCache(ctx, author.id, 'images')
    db.prepare('UPDATE authors SET imagePath = ?, updatedAt = ? WHERE id = ?').run(toPosix(out), toDbDate(), author.id)
    const fresh = reloadAuthor(author.id)
    ctx.sockets.emitter('author_updated', authorToOldJSONExpanded(fresh, numBooks(author.id)))
    return { author: authorToOldJSON(fresh) }
  })

  app.delete('/authors/:id/image', async (req, reply) => {
    const author = authorFor(req, reply)
    if (!author) return reply
    if (!author.imagePath) return sendText(reply, 400, 'Author has no image path set')
    purgeImageCache(ctx, author.id, 'images')
    fs.rmSync(author.imagePath, { force: true })
    db.prepare('UPDATE authors SET imagePath = NULL, updatedAt = ? WHERE id = ?').run(toDbDate(), author.id)
    const fresh = reloadAuthor(author.id)
    ctx.sockets.emitter('author_updated', authorToOldJSONExpanded(fresh, numBooks(author.id)))
    return { author: authorToOldJSON(fresh) }
  })

  /** AuthorFinder.saveAuthorImage: downloads into /metadata/authors as <id>.png or .jpg (by the URL's extension). */
  async function saveAuthorImage(authorId: string, url: string): Promise<{ path?: string; error?: string }> {
    const dir = path.join(ctx.config.metadataPath, 'authors')
    fs.mkdirSync(dir, { recursive: true })
    const ext = url.toLowerCase().split('.').pop() === 'png' ? 'png' : 'jpg'
    const out = toPosix(path.join(dir, `${authorId}.${ext}`))
    try {
      await downloadImageFile(url, out)
      return { path: out }
    } catch (err) {
      const message = (err as Error).message || 'Unknown error'
      app.log.error(`[AuthorFinder] Download image file failed for "${url}" ${message}`)
      return { error: message }
    }
  }

  app.post('/authors/:id/match', async (req, reply) => {
    const author = authorFor(req, reply)
    if (!author) return reply
    const body = (req.body ?? {}) as Body
    const region = body.region || 'us'
    let authorData: AuthorSearchResult | null
    if (body.asin && isValidASIN(body.asin.toUpperCase?.())) authorData = await authorFinder.findAuthorByASIN(body.asin, region)
    else authorData = await authorFinder.findAuthorByName(body.q, region)
    if (!authorData) return sendText(reply, 404, 'Author not found')

    const set: Record<string, unknown> = {}
    let hasUpdates = false
    if (authorData.asin && author.asin !== authorData.asin) {
      set.asin = authorData.asin
      hasUpdates = true
    }
    // The image only changes when there was none or the ASIN changed.
    if (authorData.image && (!author.imagePath || hasUpdates)) {
      purgeImageCache(ctx, author.id, 'images')
      const image = await saveAuthorImage(author.id, authorData.image)
      if (image.path) {
        set.imagePath = image.path
        hasUpdates = true
      }
    }
    if (authorData.description && author.description !== authorData.description) {
      set.description = authorData.description
      hasUpdates = true
    }
    if (hasUpdates) {
      const keys = Object.keys(set)
      db.prepare(`UPDATE authors SET ${keys.map((k) => `"${k}" = ?`).join(', ')}, updatedAt = ? WHERE id = ?`).run(...Object.values(set), toDbDate(), author.id)
      ctx.sockets.emitter('author_updated', authorToOldJSONExpanded(reloadAuthor(author.id), numBooks(author.id)))
    }
    return { updated: hasUpdates, author: authorToOldJSON(reloadAuthor(author.id)) }
  })

  // ---------- Series ----------

  app.patch('/series/:id', async (req, reply) => {
    const series = db.prepare('SELECT * FROM series WHERE id = ?').get((req.params as { id: string }).id) as SeriesRow | undefined
    if (!series || !canAccessLibrary(req.user, series.libraryId)) return sendStatus(reply, 404)
    const o = serialiseOpts(ctx)
    const { rows } = queryBooks(db, { libraryId: series.libraryId, user: req.user, filterGroup: 'series', filterValue: series.id, sortingIgnorePrefix: o.sortingIgnorePrefix })
    if (!rows.length) return sendStatus(reply, 404)
    if (!canUpdate(req.user)) return sendStatus(reply, 403)
    const body = (req.body ?? {}) as Body
    const payload: Record<string, string> = {}
    for (const key of ['name', 'description']) if (body[key] !== undefined && typeof body[key] === 'string') payload[key] = body[key]
    if (!Object.keys(payload).length) return sendText(reply, 400, 'No valid fields to update')
    const row = series as unknown as Record<string, unknown>
    // As upstream, nameIgnorePrefix is left as it was (PATCH /api/sorting-prefixes recomputes it).
    const set: Record<string, unknown> = { ...payload }
    const changed = Object.keys(set).filter((k) => row[k] !== set[k])
    if (changed.length) {
      db.prepare(`UPDATE series SET ${changed.map((k) => `"${k}" = ?`).join(', ')}, updatedAt = ? WHERE id = ?`).run(...changed.map((k) => set[k] as never), toDbDate(), series.id)
      const fresh = db.prepare('SELECT * FROM series WHERE id = ?').get(series.id) as SeriesRow
      ctx.sockets.emitter('series_updated', seriesToOldJSON(fresh, o))
      return seriesToOldJSON(fresh, o)
    }
    return seriesToOldJSON(series, o)
  })

  // ---------- Tags and genres ----------

  type MediaRow = { itemId: string; mediaId: string; table: 'books' | 'podcasts'; value: string }
  /** Books, then podcasts, that have any of these values in a JSON list column. */
  function itemsWithValues(column: 'tags' | 'genres', values: string[]): MediaRow[] {
    const ph = values.map(() => '?').join(', ')
    const out: MediaRow[] = []
    for (const table of ['books', 'podcasts'] as const) {
      const rows = db
        .prepare(
          `SELECT li.id AS itemId, m.id AS mediaId, m.${column} AS value FROM ${table} m JOIN libraryItems li ON li.mediaId = m.id
           WHERE (SELECT count(*) FROM json_each(m.${column}) WHERE json_valid(m.${column}) AND json_each.value IN (${ph})) >= 1 ORDER BY m.rowid`
        )
        .all(...values) as Omit<MediaRow, 'table'>[]
      out.push(...rows.map((r) => ({ ...r, table })))
    }
    return out
  }

  function setValues(r: MediaRow, column: 'tags' | 'genres', list: string[]) {
    db.prepare(`UPDATE ${r.table} SET ${column} = ?, updatedAt = ? WHERE id = ?`).run(JSON.stringify(list), toDbDate(), r.mediaId)
    saveMetadataFile(ctx, r.itemId)
    emitItem(ctx, 'item_updated', r.itemId)
  }

  function rename(column: 'tags' | 'genres', from: string, to: string) {
    let merged = false
    let numItemsUpdated = 0
    for (const r of itemsWithValues(column, [from, to])) {
      let list = parseJson<string[]>(r.value, [])
      if (list.includes(to)) merged = true
      if (list.includes(from)) {
        list = list.filter((t) => t !== from)
        if (!list.includes(to)) list.push(to)
        setValues(r, column, list)
        numItemsUpdated++
      }
    }
    return { merged, numItemsUpdated }
  }

  function remove(column: 'tags' | 'genres', value: string) {
    const rows = itemsWithValues(column, [value])
    for (const r of rows) setValues(r, column, parseJson<string[]>(r.value, []).filter((t) => t !== value))
    return { numItemsUpdated: rows.length }
  }

  const decodeParam = (v: string) => {
    try {
      return Buffer.from(decodeURIComponent(v), 'base64').toString()
    } catch {
      return Buffer.from(v, 'base64').toString()
    }
  }

  /** Every value in a JSON list column, books first; upstream sorts tags (case-insensitively) but not genres. */
  function allValues(column: 'tags' | 'genres') {
    const out: string[] = []
    for (const table of ['books', 'podcasts']) {
      for (const v of db.prepare(`SELECT ${column} FROM ${table} WHERE json_array_length(${column}) > 0`).pluck().all() as string[]) {
        for (const x of parseJson<string[]>(v, [])) if (!out.includes(x)) out.push(x)
      }
    }
    return out
  }

  app.get('/tags', async (req, reply) => {
    if (!isAdminOrUp(req.user)) return sendStatus(reply, 403)
    return { tags: allValues('tags').sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase())) }
  })

  app.get('/genres', async (req, reply) => {
    if (!isAdminOrUp(req.user)) return sendStatus(reply, 403)
    return { genres: allValues('genres') }
  })

  app.post('/tags/rename', async (req, reply) => {
    if (!isAdminOrUp(req.user)) return sendStatus(reply, 403)
    const { tag, newTag } = (req.body ?? {}) as Body
    if (!tag || !newTag) return sendStatus(reply, 400)
    const r = rename('tags', tag, newTag)
    return { tagMerged: r.merged, numItemsUpdated: r.numItemsUpdated }
  })

  app.delete('/tags/:tag', async (req, reply) => {
    if (!isAdminOrUp(req.user)) return sendStatus(reply, 403)
    return remove('tags', decodeParam((req.params as { tag: string }).tag))
  })

  app.post('/genres/rename', async (req, reply) => {
    if (!isAdminOrUp(req.user)) return sendStatus(reply, 403)
    const { genre, newGenre } = (req.body ?? {}) as Body
    if (!genre || !newGenre) return sendStatus(reply, 400)
    const r = rename('genres', genre, newGenre)
    return { genreMerged: r.merged, numItemsUpdated: r.numItemsUpdated }
  })

  app.delete('/genres/:genre', async (req, reply) => {
    if (!isAdminOrUp(req.user)) return sendStatus(reply, 403)
    return remove('genres', decodeParam((req.params as { genre: string }).genre))
  })
}
