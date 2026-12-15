// TaleVault Server: an Audiobookshelf-compatible server.
// Ported from Audiobookshelf's SearchController, CustomMetadataProviderController, LibraryItemController.match and
// batchQuickMatch, and LibraryController.matchAll (https://github.com/advplyr/audiobookshelf), GPL-3.0.
// Changes: Fastify routes and raw SQL in place of Express and Sequelize.
import { randomUUID } from 'node:crypto'
import type { FastifyInstance } from 'fastify'
import type { Ctx } from '../../context.js'
import { fromDbDate, parseJson, toDbDate } from '../../db/values.js'
import { sendStatus, sendText } from '../../http.js'
import { authorFinder, bookFinder, isValidASIN, podcastFinder, providerNames } from '../../metadata/abs.js'
import type { QuickMatchOptions } from '../../metadata/quickMatch.js'
import { canAccessItem, loadItem, loadItems } from '../../models/media.js'
import { canUpdate, isAdminOrUp } from '../../models/user.js'
import { libraryMiddleware } from './libraryContext.js'
import { ValidationError, queryString, validateUrl } from './query.js'

type Body = Record<string, any>

interface ProviderRow {
  id: string
  name: string | null
  mediaType: string | null
  url: string | null
  authHeaderValue: string | null
  extraData: string | null
  createdAt: string
  updatedAt: string
}

const slugOf = (p: ProviderRow) => `custom-${p.id}`
const providerToClientJson = (p: ProviderRow) => ({ id: p.id, name: p.name, mediaType: p.mediaType, slug: slugOf(p) })
/** The model's toJSON, as upstream sends it to admins (auth header included). */
const providerToJSON = (p: ProviderRow) => ({
  id: p.id,
  name: p.name,
  mediaType: p.mediaType,
  url: p.url,
  authHeaderValue: p.authHeaderValue,
  extraData: parseJson(p.extraData, null),
  createdAt: fromDbDate(p.createdAt),
  updatedAt: fromDbDate(p.updatedAt)
})
const formatProvider = (value: string) => ({ value, text: providerNames[value] || value })

class NotFoundError extends Error {}

export async function metadataRoutes(app: FastifyInstance, ctx: Ctx) {
  const { db } = ctx
  const allProviders = () => db.prepare('SELECT * FROM customMetadataProviders ORDER BY rowid').all() as ProviderRow[]

  // ---------- Search ----------

  app.get('/search/books', async (req, reply) => {
    try {
      const provider = queryString(req, 'provider', 'google')
      const title = queryString(req, 'title', '')
      const author = queryString(req, 'author', '')
      const id = queryString(req, 'id', undefined as unknown as string) as string | undefined
      let finderItem = null
      if (id) {
        const item = loadItem(db, id, { episodes: false })
        if (!item) throw new NotFoundError(`library item "${id}" not found`)
        finderItem = { media: { duration: item.media.kind === 'book' ? item.media.row.duration : null } }
      }
      return await bookFinder.search(finderItem, provider, title, author)
    } catch (err) {
      app.log.error(`[SearchController] findBooks: ${(err as Error).message}`)
      if (err instanceof ValidationError) return reply.code(400).send({ error: err.message })
      if (err instanceof NotFoundError) return reply.code(404).send({ error: err.message })
      return reply.code(500).send({ error: 'Internal server error' })
    }
  })

  app.get('/search/covers', async (req, reply) => {
    try {
      const query = req.query as Record<string, unknown>
      const podcast = query.podcast === '1'
      const title = queryString(req, 'title', '', true)
      const author = queryString(req, 'author', '')
      const provider = queryString(req, 'provider', 'google')
      const results = podcast ? await podcastFinder.findCovers(title) : await bookFinder.findCovers(provider, title, author)
      return { results }
    } catch (err) {
      app.log.error(`[SearchController] findCovers: ${(err as Error).message}`)
      if (err instanceof ValidationError) return reply.code(400).send({ error: err.message })
      return reply.code(500).send({ error: 'Internal server error' })
    }
  })

  app.get('/search/authors', async (req, reply) => {
    try {
      const q = queryString(req, 'q', '', true)
      const author = await authorFinder.findAuthorByName(q)
      return reply.type('application/json; charset=utf-8').send(JSON.stringify(author))
    } catch (err) {
      app.log.error(`[SearchController] findAuthor: ${(err as Error).message}`)
      if (err instanceof ValidationError) return reply.code(400).send({ error: err.message })
      return reply.code(500).send({ error: 'Internal server error' })
    }
  })

  app.get('/search/chapters', async (req, reply) => {
    try {
      const asin = queryString(req, 'asin', '', true)
      const region = queryString(req, 'region', 'us').toLowerCase()
      if (!isValidASIN(asin.toUpperCase())) throw new ValidationError('asin', 'is invalid')
      const chapterData = await bookFinder.findChapters(asin, region)
      if (!chapterData) return { error: 'Chapters not found', stringKey: 'MessageChaptersNotFound' }
      return reply.type('application/json; charset=utf-8').send(JSON.stringify(chapterData))
    } catch (err) {
      app.log.error(`[SearchController] findChapters: ${(err as Error).message}`)
      if (err instanceof ValidationError) {
        if (err.paramName === 'asin') return { error: 'Invalid ASIN', stringKey: 'MessageInvalidAsin' }
        if (err.paramName === 'region') return { error: 'Invalid region', stringKey: 'MessageInvalidRegion' }
      }
      return reply.code(500).send({ error: 'Internal server error' })
    }
  })

  app.get('/search/providers', async () => {
    const custom = allProviders()
    const book = custom.filter((p) => p.mediaType === 'book').map((p) => ({ value: slugOf(p), text: p.name }))
    const podcast = custom.filter((p) => p.mediaType === 'podcast').map((p) => ({ value: slugOf(p), text: p.name }))
    return {
      providers: {
        books: [...bookFinder.providers.filter((p) => p !== 'audiobookcovers').map(formatProvider), ...book],
        booksCovers: [formatProvider('best'), ...bookFinder.providers.map(formatProvider), ...book, formatProvider('all')],
        podcasts: [formatProvider('itunes'), ...podcast]
      }
    }
  })

  // ---------- Custom metadata providers ----------

  app.get('/custom-metadata-providers', async (req, reply) => {
    if (!isAdminOrUp(req.user)) return sendStatus(reply, 403)
    return { providers: allProviders().map(providerToJSON) }
  })

  app.post('/custom-metadata-providers', async (req, reply) => {
    if (!isAdminOrUp(req.user)) return sendStatus(reply, 403)
    const { name, url, mediaType, authHeaderValue } = (req.body ?? {}) as Body
    if (!name || !url || !mediaType) return sendText(reply, 400, 'Invalid request body')
    if (!validateUrl(url)) {
      app.log.error(`[CustomMetadataProviderController] Invalid url "${url}"`)
      return sendText(reply, 400, 'Invalid url')
    }
    const now = toDbDate()
    const id = randomUUID()
    db.prepare('INSERT INTO customMetadataProviders (id, name, mediaType, url, authHeaderValue, extraData, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?, NULL, ?, ?)').run(
      id,
      String(name),
      String(mediaType),
      String(url),
      !authHeaderValue ? null : String(authHeaderValue),
      now,
      now
    )
    const row = db.prepare('SELECT * FROM customMetadataProviders WHERE id = ?').get(id) as ProviderRow
    ctx.sockets.emitter('custom_metadata_provider_added', providerToClientJson(row))
    // A new model's JSON has no extraData (it was never set).
    const { extraData: _unset, ...json } = providerToJSON(row)
    return { provider: json }
  })

  app.delete('/custom-metadata-providers/:id', async (req, reply) => {
    if (!isAdminOrUp(req.user)) return sendStatus(reply, 403)
    const row = db.prepare('SELECT * FROM customMetadataProviders WHERE id = ?').get((req.params as { id: string }).id) as ProviderRow | undefined
    if (!row) return sendStatus(reply, 404)
    const fallback = row.mediaType === 'book' ? 'google' : 'itunes'
    db.prepare('DELETE FROM customMetadataProviders WHERE id = ?').run(row.id)
    // Libraries using it go back to the default provider.
    db.prepare('UPDATE libraries SET provider = ?, updatedAt = ? WHERE provider = ?').run(fallback, toDbDate(), slugOf(row))
    ctx.sockets.emitter('custom_metadata_provider_removed', providerToClientJson(row))
    return sendStatus(reply, 200)
  })

  // ---------- Matching ----------

  /** The body's match options: provider/title/author/isbn/asin strings and the two override flags. */
  function matchOptions(body: Body): QuickMatchOptions {
    const options: QuickMatchOptions = {}
    for (const key of ['provider', 'title', 'author', 'isbn', 'asin'] as const) {
      if (body[key] && typeof body[key] === 'string') options[key] = body[key]
    }
    if (body.overrideCover !== undefined) options.overrideCover = !!body.overrideCover
    if (body.overrideDetails !== undefined) options.overrideDetails = !!body.overrideDetails
    return options
  }

  app.post('/items/:id/match', async (req, reply) => {
    const item = loadItem(db, (req.params as { id: string }).id)
    if (!item) return sendStatus(reply, 404)
    if (!canAccessItem(req.user, item)) return sendStatus(reply, 403)
    if (!canUpdate(req.user)) return sendStatus(reply, 403)
    return ctx.matcher.quickMatchLibraryItem(item, matchOptions((req.body ?? {}) as Body))
  })

  app.post('/items/batch/quickmatch', async (req, reply) => {
    if (!isAdminOrUp(req.user)) return sendStatus(reply, 403)
    const body = (req.body ?? {}) as Body
    const ids = body.libraryItemIds
    if (!Array.isArray(ids) || !ids.length) return sendStatus(reply, 400)
    const found = db
      .prepare(`SELECT id FROM libraryItems WHERE id IN (${ids.map(() => '?').join(', ')}) ORDER BY rowid`)
      .pluck()
      .all(...ids.map(String)) as string[]
    if (!found.length) return sendStatus(reply, 400)
    sendStatus(reply, 200)

    const reqOptions = (body.options ?? {}) as Body
    const options: QuickMatchOptions = {}
    if (reqOptions.provider && typeof reqOptions.provider === 'string') options.provider = reqOptions.provider
    if (reqOptions.overrideCover !== undefined) options.overrideCover = !!reqOptions.overrideCover
    if (reqOptions.overrideDetails !== undefined) options.overrideDetails = !!reqOptions.overrideDetails
    let updates = 0
    let unmatched = 0
    const items = new Map(loadItems(db, found, { episodes: true }).map((i) => [i.row.id, i]))
    for (const id of found) {
      const item = items.get(id)
      if (!item) continue
      try {
        // Each item gets its own copy: the server setting may fill in the overrides.
        const result = await ctx.matcher.quickMatchLibraryItem(item, { ...options })
        if ('warning' in result) unmatched++
        else if (result.updated) updates++
      } catch (err) {
        app.log.error({ err }, `[LibraryItemController] batchQuickMatch failed for "${id}"`)
      }
    }
    ctx.sockets.clientEmitter(req.user.id, 'batch_quickmatch_complete', { success: updates > 0, updates, unmatched })
    return reply
  })

  app.get('/libraries/:id/matchall', async (req, reply) => {
    const lr = libraryMiddleware(ctx, req, reply)
    if (!lr) return reply
    if (!isAdminOrUp(req.user)) return sendStatus(reply, 403)
    void ctx.matcher.matchLibraryItems(lr.library.id)
    return sendStatus(reply, 200)
  })
}
