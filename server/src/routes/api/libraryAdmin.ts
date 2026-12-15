// Talevault Server: an Audiobookshelf-compatible server.
// Ported from Audiobookshelf's LibraryController (create, update, delete, reorder, removeLibraryItemsWithIssues,
// updateNarrator, removeNarrator, removeAllMetadataFiles) (https://github.com/advplyr/audiobookshelf), GPL-3.0.
// Changes: Fastify routes and raw SQL in place of Express and Sequelize.
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import archiver from 'archiver'
import type { FastifyInstance } from 'fastify'
import type { Ctx } from '../../context.js'
import { toPosix } from '../../covers.js'
import { parseJson, toDbDate } from '../../db/values.js'
import { attachmentHeader } from '../../files.js'
import { sendStatus, sendText } from '../../http.js'
import { libraries, libraryToOldJSON, type LibraryRow } from '../../models/library.js'
import { checkRemoveAuthorsWithNoBooks, checkRemoveEmptySeries, deleteLibraryItem, emitItems } from '../../models/itemWrites.js'
import { canAccessItem, loadItems } from '../../models/media.js'
import { canAccessLibrary, canDownload, canUpdate, isAdminOrUp } from '../../models/user.js'
import { decodeFilterValue } from '../../util/text.js'
import { loadScanLibrary } from '../../scanner/libraryScanner.js'
import { libraryMiddleware } from './libraryContext.js'

type Body = Record<string, any>

export const DEFAULT_METADATA_PRECEDENCE = ['folderStructure', 'audioMetatags', 'nfoFile', 'txtFiles', 'opfFile', 'absMetadata']

export function defaultLibrarySettings(mediaType: string): Record<string, unknown> {
  if (mediaType === 'podcast') {
    return {
      coverAspectRatio: 1,
      disableWatcher: false,
      autoScanCronExpression: null,
      podcastSearchRegion: 'us',
      markAsFinishedPercentComplete: null,
      markAsFinishedTimeRemaining: 10
    }
  }
  return {
    coverAspectRatio: 1,
    disableWatcher: false,
    autoScanCronExpression: null,
    skipMatchingMediaWithAsin: false,
    skipMatchingMediaWithIsbn: false,
    audiobooksOnly: false,
    epubsAllowScriptedContent: false,
    hideSingleBookSeries: false,
    onlyShowLaterBooksInContinueSeries: false,
    metadataPrecedence: [...DEFAULT_METADATA_PRECEDENCE],
    markAsFinishedPercentComplete: null,
    markAsFinishedTimeRemaining: 10
  }
}

/** Path.resolve, kept POSIX-style. A POSIX absolute path stays as it is on Windows too. */
export function resolveFolderPath(p: string) {
  return p.startsWith('/') ? path.posix.resolve(p) : toPosix(path.resolve(p))
}

const isNaNLoose = (v: unknown) => isNaN(v as number)

/** Ids of everything hanging off the items (for clean-up after they go). */
function deleteItems(ctx: Ctx, itemIds: string[]) {
  const items = loadItems(ctx.db, itemIds, { episodes: true })
  const authorIds: string[] = []
  const seriesIds: string[] = []
  for (const item of items) {
    if (item.media.kind === 'book') {
      authorIds.push(...item.media.authors.map((a) => a.id))
      seriesIds.push(...item.media.series.map((s) => s.series.id))
    }
    deleteLibraryItem(ctx, item)
  }
  return { authorIds, seriesIds }
}

export async function libraryAdminRoutes(app: FastifyInstance, ctx: Ctx) {
  const { db } = ctx
  const emitLibrary = (event: string, l: LibraryRow) => ctx.sockets.emitter(event, libraryToOldJSON(db, l), (u) => canAccessLibrary(u, l.id))

  app.post('/libraries', async (req, reply) => {
    if (!isAdminOrUp(req.user)) return sendStatus(reply, 403)
    const body = (req.body ?? {}) as Body
    if (!body.name || typeof body.name !== 'string') return sendText(reply, 400, 'Invalid request. Name must be a string')
    if (
      !Array.isArray(body.folders) ||
      body.folders.some((f: any) => {
        const p = f?.fullPath || f?.path
        return !p || typeof p !== 'string'
      })
    ) {
      return sendText(reply, 400, 'Invalid request. Folders must be a non-empty array of objects with path string')
    }
    for (const field of ['mediaType', 'icon', 'provider']) {
      if (body[field] && typeof body[field] !== 'string') return sendText(reply, 400, `Invalid request. ${field} must be a string`)
    }
    if (body.settings && (typeof body.settings !== 'object' || Array.isArray(body.settings))) return sendText(reply, 400, 'Invalid request. Settings must be an object')

    const mediaType = body.mediaType || 'book'
    const settings = defaultLibrarySettings(mediaType)
    if (body.settings) {
      for (const key in body.settings) {
        if (settings[key] === undefined) continue
        const v = body.settings[key]
        if (key === 'metadataPrecedence') {
          if (!Array.isArray(v)) return sendText(reply, 400, 'Invalid request. Settings "metadataPrecedence" must be an array')
          settings[key] = [...v]
        } else if (key === 'autoScanCronExpression' || key === 'podcastSearchRegion') {
          if (!v) continue
          if (typeof v !== 'string') return sendText(reply, 400, `Invalid request. Settings "${key}" must be a string`)
          settings[key] = v
        } else if (key === 'markAsFinishedPercentComplete' || key === 'markAsFinishedTimeRemaining') {
          if (v !== null && isNaNLoose(v)) return sendText(reply, 400, `Invalid request. Setting "${key}" must be a number`)
          if (key === 'markAsFinishedPercentComplete' && v !== null && (Number(v) < 0 || Number(v) > 100))
            return sendText(reply, 400, `Invalid request. Setting "${key}" must be between 0 and 100`)
          if (key === 'markAsFinishedTimeRemaining' && v !== null && Number(v) < 0)
            return sendText(reply, 400, `Invalid request. Setting "${key}" must be greater than or equal to 0`)
          settings[key] = v === null ? null : Number(v)
        } else {
          if (typeof v !== typeof settings[key]) return sendText(reply, 400, `Invalid request. Setting "${key}" must be of type ${typeof settings[key]}`)
          settings[key] = v
        }
      }
    }
    const provider = body.provider || 'google'
    if (provider.startsWith('custom-')) {
      const exists = db.prepare('SELECT 1 FROM customMetadataProviders WHERE id = ?').get(provider.replace('custom-', ''))
      if (!exists) return sendText(reply, 400, 'Invalid request. Custom metadata provider does not exist')
    }
    const folders: string[] = body.folders.map((f: any) => resolveFolderPath(f.fullPath || f.path))
    for (const folder of folders) {
      try {
        fs.mkdirSync(folder, { recursive: true })
      } catch {
        return sendText(reply, 400, `Invalid request. Invalid folder directory "${folder}"`)
      }
    }
    const max = db.prepare('SELECT max(displayOrder) FROM libraries').pluck().get() as number | null
    const id = randomUUID()
    const now = toDbDate()
    db.transaction(() => {
      db.prepare(
        'INSERT INTO libraries (id, name, displayOrder, icon, mediaType, provider, lastScan, lastScanVersion, settings, extraData, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?, ?, NULL, NULL, ?, NULL, ?, ?)'
      ).run(id, body.name, (max == null || isNaN(max) ? 0 : max) + 1, body.icon || 'database', mediaType, provider, JSON.stringify(settings), now, now)
      const insert = db.prepare('INSERT INTO libraryFolders (id, path, createdAt, updatedAt, libraryId) VALUES (?, ?, ?, ?, ?)')
      for (const folder of folders) insert.run(randomUUID(), folder, now, now, id)
    })()
    // Upstream answers with the instance it just created, which has no lastScanVersion yet.
    const { lastScanVersion: _v, ...json } = libraryToOldJSON(db, libraries.byId(db, id)!)
    ctx.sockets.emitter('library_added', json, (u) => canAccessLibrary(u, id))
    ctx.watcher.addLibrary(id)
    // Upstream only starts a new library's scan cron on the next restart; ours starts now.
    ctx.libraryCrons.update(id)
    return json
  })

  app.patch('/libraries/:id', async (req, reply) => {
    const lr = libraryMiddleware(ctx, req, reply)
    if (!lr) return reply
    if (!isAdminOrUp(req.user)) return sendStatus(reply, 403)
    const library = lr.library
    const body = (req.body ?? {}) as Body
    const update: Record<string, unknown> = {}
    for (const key of ['name', 'provider', 'mediaType', 'icon']) {
      if (!body[key]) continue
      if (typeof body[key] !== 'string') return sendText(reply, 400, `Invalid request. ${key} must be a string`)
      update[key] = body[key]
    }
    if (body.displayOrder !== undefined) {
      if (isNaNLoose(body.displayOrder)) return sendText(reply, 400, 'Invalid request. displayOrder must be a number')
      update.displayOrder = body.displayOrder
    }
    if (body.provider?.startsWith?.('custom-')) {
      const exists = db.prepare('SELECT 1 FROM customMetadataProviders WHERE id = ?').get(body.provider.replace('custom-', ''))
      if (!exists) return sendText(reply, 400, 'Custom metadata provider does not exist')
    }

    const defaults = defaultLibrarySettings(library.mediaType)
    const settings: Record<string, unknown> = { ...(parseJson<Record<string, unknown> | null>(library.settings, null) || defaults) }
    for (const key in defaults) if (settings[key] === undefined) settings[key] = defaults[key]
    let hasUpdates = false
    let settingsChanged = false
    if (body.settings) {
      for (const key in body.settings) {
        if (!(key in defaults)) continue
        const v = body.settings[key]
        if (key === 'metadataPrecedence') {
          if (!Array.isArray(v)) return sendText(reply, 400, 'Invalid request. Settings "metadataPrecedence" must be an array')
          if (JSON.stringify(v) !== JSON.stringify(settings[key])) {
            settingsChanged = true
            settings[key] = [...v]
          }
        } else if (key === 'autoScanCronExpression' || key === 'podcastSearchRegion') {
          if (v !== null && typeof v !== 'string') return sendText(reply, 400, `Invalid request. Settings "${key}" must be a string`)
          if (v !== settings[key]) {
            settingsChanged = true
            settings[key] = v
          }
        } else if (key === 'markAsFinishedPercentComplete') {
          if (v !== null && isNaNLoose(v)) return sendText(reply, 400, `Invalid request. Setting "${key}" must be a number`)
          if (v !== null && (Number(v) < 0 || Number(v) > 100)) return sendText(reply, 400, `Invalid request. Setting "${key}" must be between 0 and 100`)
          if (v !== settings[key]) {
            settingsChanged = true
            settings[key] = v === null ? null : Number(v)
          }
        } else if (key === 'markAsFinishedTimeRemaining') {
          if (v !== null && isNaNLoose(v)) return sendText(reply, 400, `Invalid request. Setting "${key}" must be a number`)
          if (v !== null && Number(v) < 0) return sendText(reply, 400, `Invalid request. Setting "${key}" must be greater than or equal to 0`)
          if (v !== settings[key]) {
            settingsChanged = true
            settings[key] = v === null ? null : Number(v)
          }
        } else {
          if (typeof v !== typeof settings[key]) return sendText(reply, 400, `Invalid request. Setting "${key}" must be of type ${typeof settings[key]}`)
          if (v !== settings[key]) {
            settingsChanged = true
            settings[key] = v
          }
        }
      }
      if (settingsChanged) {
        hasUpdates = true
        update.settings = JSON.stringify(settings)
      }
    }

    if (Array.isArray(body.folders)) {
      const now = toDbDate()
      for (const f of body.folders) {
        if (f?.id) continue
        const folderPath = resolveFolderPath(f?.fullPath || f?.path)
        if (!fs.existsSync(folderPath)) {
          try {
            fs.mkdirSync(folderPath, { recursive: true })
          } catch {
            return sendText(reply, 400, `Invalid folder directory "${folderPath}"`)
          }
        }
        db.prepare('INSERT INTO libraryFolders (id, path, createdAt, updatedAt, libraryId) VALUES (?, ?, ?, ?, ?)').run(randomUUID(), folderPath, now, now, library.id)
        hasUpdates = true
      }
      const existing = db.prepare('SELECT id FROM libraryFolders WHERE libraryId = ? ORDER BY rowid').pluck().all(library.id) as string[]
      for (const folderId of existing) {
        if (body.folders.some((f: any) => f?.id === folderId)) continue
        const itemIds = db.prepare('SELECT id FROM libraryItems WHERE libraryFolderId = ?').pluck().all(folderId) as string[]
        const { authorIds, seriesIds } = deleteItems(ctx, itemIds)
        checkRemoveAuthorsWithNoBooks(ctx, authorIds)
        checkRemoveEmptySeries(ctx, seriesIds)
        db.prepare('DELETE FROM libraryFolders WHERE id = ?').run(folderId)
        hasUpdates = true
      }
    }

    const row = library as unknown as Record<string, unknown>
    const changed = Object.keys(update).filter((k) => (k === 'settings' ? true : row[k] !== update[k]))
    if (changed.length) {
      const now = toDbDate()
      db.prepare(`UPDATE libraries SET ${changed.map((k) => `"${k}" = ?`).join(', ')}, updatedAt = ? WHERE id = ?`).run(...changed.map((k) => update[k] as never), now, library.id)
      hasUpdates = true
    }
    const fresh = libraries.byId(db, library.id)!
    if (hasUpdates) {
      // Both compare against what they run now, so calling them on any change is enough.
      ctx.libraryCrons.update(lr.library.id)
      ctx.watcher.updateLibrary(lr.library.id)
      emitLibrary('library_updated', fresh)
    }
    return libraryToOldJSON(db, fresh)
  })

  app.delete('/libraries/:id', async (req, reply) => {
    const lr = libraryMiddleware(ctx, req, reply)
    if (!lr) return reply
    if (!isAdminOrUp(req.user)) return sendStatus(reply, 403)
    const library = lr.library
    ctx.watcher.removeLibrary(library.id, library.name ?? '')
    // Upstream leaves a deleted library's scan cron running until restart (it then finds no library).
    ctx.libraryCrons.remove(library.id)
    db.prepare('DELETE FROM collections WHERE libraryId = ?').run(library.id)
    const itemIds = db.prepare('SELECT id FROM libraryItems WHERE libraryId = ?').pluck().all(library.id) as string[]
    for (const item of loadItems(db, itemIds, { episodes: true, bookRelations: false })) deleteLibraryItem(ctx, item)
    db.prepare('UPDATE playbackSessions SET libraryId = NULL WHERE libraryId = ?').run(library.id)
    const json = libraryToOldJSON(db, library)
    db.prepare('DELETE FROM libraries WHERE id = ?').run(library.id)
    // Upstream's resetDisplayOrder: 1..n in the current order.
    const rows = db.prepare('SELECT id, displayOrder FROM libraries ORDER BY displayOrder ASC').all() as { id: string; displayOrder: number }[]
    rows.forEach((r, i) => {
      if (r.displayOrder !== i + 1) db.prepare('UPDATE libraries SET displayOrder = ?, updatedAt = ? WHERE id = ?').run(i + 1, toDbDate(), r.id)
    })
    ctx.sockets.emitter('library_removed', json)
    return json
  })

  app.delete('/libraries/:id/issues', async (req, reply) => {
    const lr = libraryMiddleware(ctx, req, reply)
    if (!lr) return reply
    if (!isAdminOrUp(req.user)) return sendStatus(reply, 403)
    const itemIds = db.prepare('SELECT id FROM libraryItems WHERE libraryId = ? AND (isMissing = 1 OR isInvalid = 1)').pluck().all(lr.library.id) as string[]
    if (!itemIds.length) return sendStatus(reply, 200)
    const { authorIds, seriesIds } = deleteItems(ctx, itemIds)
    checkRemoveAuthorsWithNoBooks(ctx, authorIds)
    checkRemoveEmptySeries(ctx, seriesIds)
    return sendStatus(reply, 200)
  })

  app.post('/libraries/:id/scan', async (req, reply) => {
    const lr = libraryMiddleware(ctx, req, reply)
    if (!lr) return reply
    if (!isAdminOrUp(req.user)) return sendStatus(reply, 403)
    sendStatus(reply, 200)
    const library = loadScanLibrary(ctx, lr.library.id)
    if (library) await ctx.scanner.scan(library, (req.query as { force?: string }).force === '1')
    app.log.info('[LibraryController] Scan complete')
    return reply
  })

  app.post('/libraries/order', async (req, reply) => {
    if (!isAdminOrUp(req.user)) return sendStatus(reply, 403)
    const all = libraries.all(db)
    const order = req.body
    if (!Array.isArray(order) || order.some((o) => typeof o?.id !== 'string' || typeof o?.newOrder !== 'number')) {
      return sendText(reply, 400, 'Invalid request. Request body must be an array of objects')
    }
    for (const o of order) {
      const library = all.find((l) => l.id === o.id)
      if (!library) return sendText(reply, 400, `Library not found with id ${o.id}`)
      if (library.displayOrder === o.newOrder) continue
      library.displayOrder = o.newOrder
      library.updatedAt = toDbDate()
      db.prepare('UPDATE libraries SET displayOrder = ?, updatedAt = ? WHERE id = ?').run(o.newOrder, library.updatedAt, library.id)
    }
    // Upstream sorts only when something changed; it is already sorted otherwise. A stable sort either way.
    all.sort((a, b) => (a.displayOrder ?? 0) - (b.displayOrder ?? 0))
    return { libraries: all.map((l) => libraryToOldJSON(db, l)) }
  })

  /** Books in a library with any of these narrators. */
  const booksWithNarrator = (libraryId: string, name: string) =>
    db
      .prepare(
        `SELECT li.id AS itemId, b.id AS bookId, b.narrators FROM books b JOIN libraryItems li ON li.mediaId = b.id
         WHERE li.libraryId = ? AND (SELECT count(*) FROM json_each(b.narrators) WHERE json_valid(b.narrators) AND json_each.value = ?) >= 1`
      )
      .all(libraryId, name) as { itemId: string; bookId: string; narrators: string }[]

  app.patch('/libraries/:id/narrators/:narratorId', async (req, reply) => {
    const lr = libraryMiddleware(ctx, req, reply)
    if (!lr) return reply
    if (!canUpdate(req.user)) return sendStatus(reply, 403)
    const name = decodeFilterValue((req.params as { narratorId: string }).narratorId) ?? ''
    const updated = ((req.body ?? {}) as Body).name
    if (!updated) return sendText(reply, 400, 'Invalid request payload. Name not specified.')
    const rows = booksWithNarrator(lr.library.id, name)
    for (const r of rows) {
      const narrators = parseJson<string[]>(r.narrators, []).filter((n) => n !== name)
      if (!narrators.includes(updated)) narrators.push(updated)
      db.prepare('UPDATE books SET narrators = ?, updatedAt = ? WHERE id = ?').run(JSON.stringify(narrators), toDbDate(), r.bookId)
    }
    emitItems(ctx, 'items_updated', rows.map((r) => r.itemId))
    return { updated: rows.length }
  })

  app.delete('/libraries/:id/narrators/:narratorId', async (req, reply) => {
    const lr = libraryMiddleware(ctx, req, reply)
    if (!lr) return reply
    if (!canUpdate(req.user)) return sendStatus(reply, 403)
    const name = decodeFilterValue((req.params as { narratorId: string }).narratorId) ?? ''
    const rows = booksWithNarrator(lr.library.id, name)
    for (const r of rows) {
      const narrators = parseJson<string[]>(r.narrators, []).filter((n) => n !== name)
      db.prepare('UPDATE books SET narrators = ?, updatedAt = ? WHERE id = ?').run(JSON.stringify(narrators), toDbDate(), r.bookId)
    }
    emitItems(ctx, 'items_updated', rows.map((r) => r.itemId))
    return { updated: rows.length }
  })

  app.get('/libraries/:id/download', async (req, reply) => {
    const lr = libraryMiddleware(ctx, req, reply)
    if (!lr) return reply
    if (!canDownload(req.user)) return sendStatus(reply, 403)
    const ids = (req.query as { ids?: unknown }).ids
    if (!ids || typeof ids !== 'string') return sendText(reply, 400, 'Invalid request. ids must be a string')
    const items = loadItems(db, ids.split(',')).filter((i) => i.row.libraryId === lr.library.id)
    if (items.some((i) => !canAccessItem(req.user, i))) return sendStatus(reply, 403)
    if (!items.length) return sendText(reply, 404, 'Library items not found')
    const archive = archiver('zip', { zlib: { level: 0 } })
    archive.on('warning', (err) => app.log.warn({ err }, 'Archiver warning'))
    archive.on('error', (err) => {
      app.log.error({ err }, 'Archiver error')
      reply.raw.destroy(err)
    })
    for (const i of items) {
      if (!i.row.path) continue
      if (i.row.isFile) archive.file(i.row.path, { name: path.basename(i.row.path) })
      else archive.directory(i.row.path, path.basename(i.row.path))
    }
    void archive.finalize()
    return reply.header('content-disposition', attachmentHeader(`LibraryItems-${Date.now()}.zip`)).type('application/zip').send(archive)
  })

  app.post('/libraries/:id/remove-metadata', async (req, reply) => {
    const lr = libraryMiddleware(ctx, req, reply)
    if (!lr) return reply
    if (!isAdminOrUp(req.user)) return sendStatus(reply, 403)
    const filename = `metadata.${(req.query as { ext?: string }).ext === 'abs' ? 'abs' : 'json'}`
    const rows = db
      .prepare(
        `SELECT id, libraryFiles FROM libraryItems WHERE libraryId = ?
         AND (SELECT count(*) FROM json_each(libraryFiles) WHERE json_valid(libraryFiles) AND json_extract(json_each.value, '$.metadata.filename') = ?) >= 1`
      )
      .all(lr.library.id, filename) as { id: string; libraryFiles: string }[]
    if (!rows.length) return { found: 0 }
    let removed = 0
    for (const r of rows) {
      const file = parseJson<{ metadata?: { filename?: string; path?: string } }[]>(r.libraryFiles, []).find((lf) => lf.metadata?.filename === filename)?.metadata?.path
      if (!file) continue
      try {
        fs.rmSync(file)
        removed++
      } catch {
        // upstream's removeFile logs and moves on
      }
    }
    return { found: rows.length, removed }
  })
}
