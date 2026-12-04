// Shelf Server: an Audiobookshelf-compatible server.
// Ported from Audiobookshelf's LibraryItemController (https://github.com/advplyr/audiobookshelf), GPL-3.0.
// Changes: Fastify routes and raw SQL in place of Express and Sequelize.
import fs from 'node:fs'
import path from 'node:path'
import archiver from 'archiver'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import type { Ctx } from '../../context.js'
import { downloadCoverFromUrl, uploadCover, validateCoverPath, type CoverResult } from '../../covers.js'
import { parseJson, toDbBool, toDbDate } from '../../db/values.js'
import { attachmentHeader, sendMediaFile } from '../../files.js'
import { sendStatus, sendText } from '../../http.js'
import {
  checkRemoveAuthorsWithNoBooks,
  checkRemoveEmptySeries,
  deleteLibraryItem,
  emitItem,
  purgeImageCache,
  removeMediaItemsFromPlaylists,
  saveMetadataFile,
  touchItem,
  updateAuthorsFromRequest,
  updateBookFromRequest,
  updatePodcastFromRequest,
  updateSeriesFromRequest
} from '../../models/itemWrites.js'
import {
  bookAuthorName,
  canAccessItem,
  hasAudioTracks,
  itemToOldJSON,
  itemToOldJSONExpanded,
  libraryFileByIno,
  loadItem,
  loadItems,
  type AudioFile,
  type LoadedItem
} from '../../models/media.js'
import { canDelete, canDownload, canUpdate, canUpload, isAdminOrUp } from '../../models/user.js'
import { ScanResult, audioFileScanner } from '../../scanner/abs.js'
import { serialiseOpts } from './libraryContext.js'
import { validateCron } from './misc.js'

type Params = { id: string; fileid?: string }
type Body = Record<string, any>

export async function itemRoutes(app: FastifyInstance, ctx: Ctx) {
  const { db } = ctx
  const prefixes = () => ctx.settings().sortingPrefixes

  /** Upstream's LibraryItemController.middleware: 404/403, the library file for :fileid, and write permissions. */
  function itemFor(req: FastifyRequest, reply: FastifyReply): LoadedItem | null {
    const { id, fileid } = req.params as Params
    const item = loadItem(db, id)
    if (!item) return void sendStatus(reply, 404), null
    if (!canAccessItem(req.user, item)) return void sendStatus(reply, 403), null
    if (fileid !== undefined && !libraryFileByIno(item, fileid)) return void sendStatus(reply, 404), null
    if (req.method === 'DELETE' && !canDelete(req.user)) return void sendStatus(reply, 403), null
    if ((req.method === 'PATCH' || req.method === 'POST') && !canUpdate(req.user)) return void sendStatus(reply, 403), null
    return item
  }

  /** Ids of a book's authors and series (for clean-up after a delete), or a podcast's episode ids. */
  function relatedIds(item: LoadedItem) {
    if (item.media.kind === 'podcast') return { authorIds: [], seriesIds: [] }
    return { authorIds: item.media.authors.map((a) => a.id), seriesIds: item.media.series.map((s) => s.series.id) }
  }

  function removeItem(item: LoadedItem, hard: boolean) {
    const { authorIds, seriesIds } = relatedIds(item)
    deleteLibraryItem(ctx, item)
    if (hard && item.row.path) {
      try {
        fs.rmSync(item.row.path, { recursive: true, force: true })
      } catch (err) {
        app.log.error({ err }, `Failed to delete library item from file system at "${item.row.path}"`)
      }
    }
    return { authorIds, seriesIds }
  }

  app.delete('/items/:id', async (req, reply) => {
    const item = itemFor(req, reply)
    if (!item) return reply
    const { authorIds, seriesIds } = removeItem(item, (req.query as { hard?: string }).hard == '1')
    checkRemoveAuthorsWithNoBooks(ctx, authorIds)
    checkRemoveEmptySeries(ctx, seriesIds)
    return sendStatus(reply, 200)
  })

  app.get('/items/:id/download', async (req, reply) => {
    const item = itemFor(req, reply)
    if (!item) return reply
    if (!canDownload(req.user)) return sendStatus(reply, 403)
    const itemPath = item.row.path!
    if (item.row.isFile) {
      if (!fs.existsSync(itemPath)) return sendText(reply, 404, 'File not found')
      return sendMediaFile(reply, itemPath, { download: item.row.relPath ?? path.basename(itemPath) })
    }
    if (!fs.existsSync(itemPath)) return sendText(reply, 404, 'File not found')
    // Stored, not compressed, as upstream (audio doesn't compress).
    const archive = archiver('zip', { zlib: { level: 0 } })
    archive.on('warning', (err) => app.log.warn({ err }, 'Archiver warning'))
    archive.on('error', (err) => {
      app.log.error({ err }, 'Archiver error')
      reply.raw.destroy(err)
    })
    archive.directory(itemPath, false)
    void archive.finalize()
    return reply
      .header('content-disposition', attachmentHeader(`${item.media.row.title}.zip`))
      .type('application/zip')
      .send(archive)
  })

  /** The media update shared by PATCH /items/:id/media and batch update. Returns whether anything changed. */
  function applyMediaUpdate(item: LoadedItem, payload: Body) {
    const media = item.media
    let hasUpdates =
      media.kind === 'book' ? updateBookFromRequest(db, prefixes(), media, payload) : updatePodcastFromRequest(db, prefixes(), media, payload)
    const removedSeries: string[] = []
    const removedAuthors: string[] = []
    if (media.kind === 'book' && Array.isArray(payload.metadata?.series)) {
      const result = updateSeriesFromRequest(ctx, media, payload.metadata.series, item.row.libraryId)
      if (result?.seriesRemoved.length) removedSeries.push(...result.seriesRemoved.map((s) => s.id))
      if (result?.hasUpdates) hasUpdates = true
    }
    if (media.kind === 'book' && Array.isArray(payload.metadata?.authors)) {
      const names = payload.metadata.authors.map((au: any) => (typeof au?.name === 'string' ? au.name.trim() : null)).filter((n: unknown) => n)
      const result = updateAuthorsFromRequest(ctx, media, names, item.row.libraryId)
      if (result.authorsRemoved.length) {
        removedAuthors.push(...result.authorsRemoved.map((a) => a.id))
        hasUpdates = true
      }
      if (result.authorsAdded.length) hasUpdates = true
    }
    return { hasUpdates, removedSeries, removedAuthors }
  }

  function afterMediaUpdate(item: LoadedItem) {
    touchItem(db, item.row.id)
    saveMetadataFile(ctx, item.row.id)
    emitItem(ctx, 'item_updated', item.row.id)
  }

  async function coverFromRequest(req: FastifyRequest, item: LoadedItem, body: Body, file?: { path: string; name: string }): Promise<CoverResult | 'none'> {
    if (body?.url) return downloadCoverFromUrl(ctx, String(body.url), item.row)
    if (file) return uploadCover(ctx, item.row, file.path, file.name)
    return 'none'
  }

  function setCoverPath(item: LoadedItem, cover: string | null) {
    const table = item.media.kind === 'book' ? 'books' : 'podcasts'
    db.prepare(`UPDATE ${table} SET coverPath = ?, updatedAt = ? WHERE id = ?`).run(cover, toDbDate(), item.media.row.id)
  }

  app.patch('/items/:id/media', async (req, reply) => {
    const item = itemFor(req, reply)
    if (!item) return reply
    const payload = (req.body ?? {}) as Body
    if (payload.url) {
      if (!canUpload(req.user)) return sendStatus(reply, 403)
      const result = await coverFromRequest(req, item, payload)
      if (result === 'none') return sendText(reply, 400, 'Invalid request no file or url')
      if ('error' in result) return sendText(reply, 400, result.error)
      setCoverPath(item, result.cover)
    }
    const autoDownloadChanged =
      item.media.kind === 'podcast' &&
      ((payload.autoDownloadEpisodes !== undefined && !!item.media.row.autoDownloadEpisodes !== payload.autoDownloadEpisodes) ||
        (payload.autoDownloadSchedule !== undefined && item.media.row.autoDownloadSchedule !== payload.autoDownloadSchedule))
    if (item.media.kind === 'podcast' && payload.autoDownloadSchedule && !validateCron(payload.autoDownloadSchedule)) {
      return sendText(reply, 400, 'Invalid auto download schedule cron expression')
    }
    const { hasUpdates: changed, removedSeries, removedAuthors } = applyMediaUpdate(item, payload)
    checkRemoveEmptySeries(ctx, removedSeries)
    checkRemoveAuthorsWithNoBooks(ctx, removedAuthors)
    const hasUpdates = changed || payload.url
    if (hasUpdates) afterMediaUpdate(item)
    if (hasUpdates && autoDownloadChanged) ctx.podcasts.crons.checkUpdate(item.row.id)
    return { updated: hasUpdates, libraryItem: itemToOldJSON(loadItem(db, item.row.id)!) }
  })

  app.post('/items/:id/cover', async (req, reply) => {
    const item = itemFor(req, reply)
    if (!item) return reply
    if (!canUpload(req.user)) return sendStatus(reply, 403)
    let body: Body = (req.body ?? {}) as Body
    let file: { path: string; name: string } | undefined
    let parsedFiles: Record<string, { path: string }[]> = {}
    if (req.isMultipart()) {
      const parsed = await readMultipart(ctx, req)
      body = parsed.fields
      parsedFiles = parsed.files
      file = parsed.files.cover?.[0]
    }
    try {
      const result = await coverFromRequest(req, item, body, file)
      if (result === 'none') return sendText(reply, 400, 'Invalid request no file or url')
      if ('error' in result) return sendText(reply, 400, result.error)
      if (!result.cover) return sendText(reply, 500, 'Unknown error occurred')
      setCoverPath(item, result.cover)
      touchItem(db, item.row.id)
      emitItem(ctx, 'item_updated', item.row.id)
      return { success: true, cover: result.cover }
    } finally {
      for (const f of Object.values(parsedFiles).flat()) fs.rmSync(f.path, { force: true })
    }
  })

  app.patch('/items/:id/cover', async (req, reply) => {
    const item = itemFor(req, reply)
    if (!item) return reply
    const cover = ((req.body ?? {}) as Body).cover
    if (!cover) return sendText(reply, 400, 'Invalid request no cover path')
    const files = parseJson<{ metadata?: { path?: string } }[]>(item.row.libraryFiles, [])
    const result = validateCoverPath(ctx, cover, item.row, files, item.media.row.coverPath)
    if ('error' in result) return sendText(reply, 500, result.error)
    if (result.updated) {
      setCoverPath(item, result.cover)
      touchItem(db, item.row.id)
      emitItem(ctx, 'item_updated', item.row.id)
    }
    return { success: true, cover: result.cover }
  })

  app.delete('/items/:id/cover', async (req, reply) => {
    const item = itemFor(req, reply)
    if (!item) return reply
    if (item.media.row.coverPath) {
      setCoverPath(item, null)
      touchItem(db, item.row.id)
      purgeImageCache(ctx, item.row.id)
      emitItem(ctx, 'item_updated', item.row.id)
    }
    return sendStatus(reply, 200)
  })

  app.patch('/items/:id/tracks', async (req, reply) => {
    const item = itemFor(req, reply)
    if (!item) return reply
    const ordered = ((req.body ?? {}) as Body).orderedFileData
    if (item.media.kind !== 'book') return sendStatus(reply, 400)
    const audioFiles = item.media.audioFiles
    if (!Array.isArray(ordered) || !ordered.length) return sendStatus(reply, 400)
    if (ordered.some((fd) => !fd?.ino || !audioFiles.some((af) => af.ino === fd.ino))) return sendStatus(reply, 400)
    let index = 1
    const updated = ordered.map((fd) => {
      const af = audioFiles.find((a) => a.ino === fd.ino)!
      af.manuallyVerified = true
      af.exclude = !!fd.exclude
      af.index = af.exclude ? -1 : index++
      return af
    })
    updated.sort((a, b) => (a.index ?? 0) - (b.index ?? 0))
    db.prepare('UPDATE books SET audioFiles = ?, updatedAt = ? WHERE id = ?').run(JSON.stringify(updated), toDbDate(), item.media.row.id)
    emitItem(ctx, 'item_updated', item.row.id)
    return itemToOldJSON(loadItem(db, item.row.id)!)
  })

  app.get('/items/:id/metadata-object', async (req, reply) => {
    const item = itemFor(req, reply)
    if (!item) return reply
    if (!isAdminOrUp(req.user)) return sendStatus(reply, 403)
    const media = item.media
    if (item.row.isMissing || media.kind !== 'book') return sendStatus(reply, 400)
    const included = media.audioFiles.filter((af) => !af.exclude)
    if (!included.length) return sendStatus(reply, 400)
    const b = media.row
    const author = bookAuthorName(media)
    const meta: Record<string, unknown> = {
      title: b.title,
      artist: author,
      album_artist: author,
      album: (b.title || '') + (b.subtitle ? `: ${b.subtitle}` : ''),
      TIT3: b.subtitle,
      genre: media.genres?.join('; '),
      date: b.publishedYear,
      comment: b.description,
      description: b.description,
      composer: (media.narrators || []).join(', '),
      copyright: b.publisher,
      publisher: b.publisher,
      TRACKTOTAL: `${included.length}`,
      grouping: media.series.map((s) => s.series.name + (s.sequence ? ` #${s.sequence}` : '')).join('; ')
    }
    for (const k of Object.keys(meta)) if (!meta[k]) delete meta[k]
    return meta
  })

  app.post('/items/:id/chapters', async (req, reply) => {
    const item = itemFor(req, reply)
    if (!item) return reply
    if (!canUpdate(req.user)) return sendStatus(reply, 403)
    if (item.row.isMissing || item.media.kind !== 'book' || !hasAudioTracks(item)) return sendStatus(reply, 500)
    const chapters = ((req.body ?? {}) as Body).chapters
    if (
      !Array.isArray(chapters) ||
      chapters.some((c) => !c?.title || typeof c.title !== 'string' || c.start === undefined || typeof c.start !== 'number' || c.end === undefined || typeof c.end !== 'number')
    ) {
      return sendStatus(reply, 400)
    }
    const current = item.media.chapters as { title: string; start: number; end: number }[]
    let hasUpdates = false
    let next = current
    if (chapters.length !== current.length) {
      next = chapters.map((c, index) => ({ id: index, title: c.title, start: c.start, end: c.end }))
      hasUpdates = true
    } else {
      for (const [index, chapter] of chapters.entries()) {
        const cur = current[index]!
        if (cur.title !== chapter.title || cur.start !== chapter.start || cur.end !== chapter.end) {
          cur.title = chapter.title
          cur.start = chapter.start
          cur.end = chapter.end
          hasUpdates = true
        }
      }
    }
    if (hasUpdates) {
      db.prepare('UPDATE books SET chapters = ?, updatedAt = ? WHERE id = ?').run(JSON.stringify(next), toDbDate(), item.media.row.id)
      saveMetadataFile(ctx, item.row.id)
      emitItem(ctx, 'item_updated', item.row.id)
    }
    return { success: true, updated: hasUpdates }
  })

  app.delete('/items/:id/file/:fileid', async (req, reply) => {
    const item = itemFor(req, reply)
    if (!item) return reply
    const { fileid } = req.params as Params
    const file = libraryFileByIno(item, fileid!)!
    if (file.metadata.path) fs.rmSync(file.metadata.path, { recursive: true, force: true })
    const libraryFiles = parseJson<{ ino: string }[]>(item.row.libraryFiles, []).filter((lf) => lf.ino !== fileid)
    let isMissing = item.row.isMissing
    const media = item.media
    if (media.kind === 'book') {
      let changed = false
      if (media.audioFiles.some((af) => af.ino === fileid)) {
        media.audioFiles = media.audioFiles.filter((af) => af.ino !== fileid)
        changed = true
      } else if (media.ebookFile?.ino === fileid) {
        media.ebookFile = null
        changed = true
      }
      if (changed) {
        db.prepare('UPDATE books SET audioFiles = ?, ebookFile = ?, updatedAt = ? WHERE id = ?').run(
          JSON.stringify(media.audioFiles),
          media.ebookFile ? JSON.stringify(media.ebookFile) : null,
          toDbDate(),
          media.row.id
        )
      }
      if (!media.audioFiles.some((af) => !af.exclude) && !media.ebookFile) isMissing = 1
    } else {
      const episode = media.episodes?.find((ep) => parseJson<AudioFile | null>(ep.audioFile, null)?.ino === fileid)
      if (episode) {
        removeMediaItemsFromPlaylists(ctx, [episode.id])
        db.prepare('DELETE FROM mediaProgresses WHERE mediaItemId = ?').run(episode.id)
        db.prepare('DELETE FROM podcastEpisodes WHERE id = ?').run(episode.id)
      }
    }
    db.prepare('UPDATE libraryItems SET libraryFiles = ?, isMissing = ?, updatedAt = ? WHERE id = ?').run(JSON.stringify(libraryFiles), isMissing, toDbDate(), item.row.id)
    emitItem(ctx, 'item_updated', item.row.id)
    return sendStatus(reply, 200)
  })

  app.patch('/items/:id/ebook/:fileid/status', async (req, reply) => {
    const item = itemFor(req, reply)
    if (!item) return reply
    if (item.media.kind !== 'book') return sendStatus(reply, 400)
    const { fileid } = req.params as Params
    const file = libraryFileByIno(item, fileid!)
    if (file?.fileType !== 'ebook') return sendText(reply, 400, 'Invalid ebook file id')
    const raw = parseJson<{ ino: string; isSupplementary?: boolean | null; metadata?: { ext?: string } }[]>(item.row.libraryFiles, [])
    const ebookInos = libraryFilesOfType(item, 'ebook')
    let primary: Record<string, unknown> | null = null
    if (file.isSupplementary) {
      const { isSupplementary: _s, fileType: _t, ...rest } = file
      primary = { ...rest, ebookFormat: (file.metadata.ext ?? '').slice(1).toLowerCase() }
    }
    db.prepare('UPDATE books SET ebookFile = ?, updatedAt = ? WHERE id = ?').run(primary ? JSON.stringify(primary) : null, toDbDate(), item.media.row.id)
    for (const lf of raw) if (ebookInos.includes(lf.ino)) lf.isSupplementary = lf.ino !== primary?.ino
    const hasMedia = item.media.audioFiles.some((af) => !af.exclude) || !!primary
    db.prepare('UPDATE libraryItems SET libraryFiles = ?, isMissing = ?, updatedAt = ? WHERE id = ?').run(JSON.stringify(raw), toDbBool(!hasMedia), toDbDate(), item.row.id)
    emitItem(ctx, 'item_updated', item.row.id)
    return sendStatus(reply, 200)
  })

  function libraryFilesOfType(item: LoadedItem, type: string) {
    return (itemToOldJSON(item).libraryFiles as { ino: string; fileType: string }[]).filter((lf) => lf.fileType === type).map((lf) => lf.ino)
  }

  // ---------- Batch ----------

  function batchItems(req: FastifyRequest, reply: FastifyReply, ids: string[]): LoadedItem[] | null {
    const items = loadItems(db, [...new Set(ids)], { episodes: true })
    if (items.some((item) => !canAccessItem(req.user, item))) return void sendStatus(reply, 403), null
    return items
  }

  app.post('/items/batch/delete', async (req, reply) => {
    if (!canDelete(req.user)) return sendStatus(reply, 403)
    const ids = ((req.body ?? {}) as Body).libraryItemIds
    if (!ids?.length || !Array.isArray(ids)) return sendText(reply, 400, 'Invalid request body')
    const items = loadItems(db, ids.filter((id) => typeof id === 'string'), { episodes: true })
    if (!items.length) return sendStatus(reply, 404)
    if (items.some((item) => !canAccessItem(req.user, item))) return sendStatus(reply, 403)
    const hard = (req.query as { hard?: string }).hard == '1'
    for (const item of items) {
      const { authorIds, seriesIds } = removeItem(item, hard)
      checkRemoveEmptySeries(ctx, seriesIds)
      checkRemoveAuthorsWithNoBooks(ctx, authorIds)
    }
    return sendStatus(reply, 200)
  })

  app.post('/items/batch/update', async (req, reply) => {
    if (!canUpdate(req.user)) return sendStatus(reply, 403)
    const payloads = req.body
    if (!Array.isArray(payloads) || !payloads.length) return sendStatus(reply, 400)
    const ids = [...new Set(payloads.map((p) => p?.id).filter((id) => id))]
    if (!ids.length || ids.length !== payloads.length) return sendStatus(reply, 400)
    const items = loadItems(db, ids, { episodes: true })
    if (items.length !== payloads.length) return sendStatus(reply, 404)
    if (items.some((item) => !canAccessItem(req.user, item))) return sendStatus(reply, 403)
    let updates = 0
    const removedSeries: string[] = []
    const removedAuthors: string[] = []
    for (const payload of payloads) {
      const item = items.find((i) => i.row.id === payload.id)!
      const mediaPayload = payload.mediaPayload
      if (item.media.kind === 'podcast' && mediaPayload?.autoDownloadSchedule && !validateCron(mediaPayload.autoDownloadSchedule)) continue
      const result = applyMediaUpdate(item, mediaPayload)
      removedSeries.push(...result.removedSeries)
      removedAuthors.push(...result.removedAuthors)
      if (result.hasUpdates) {
        afterMediaUpdate(item)
        updates++
      }
    }
    checkRemoveEmptySeries(ctx, removedSeries)
    checkRemoveAuthorsWithNoBooks(ctx, removedAuthors)
    return { success: true, updates }
  })

  // Scanning (milestone 5). Single-file items can't be rescanned, as upstream.
  app.post('/items/batch/scan', async (req, reply) => {
    if (!isAdminOrUp(req.user)) return sendStatus(reply, 403)
    const ids = (req.body as Body | undefined)?.libraryItemIds
    if (!Array.isArray(ids) || !ids.length) return sendStatus(reply, 400)
    const rows = db
      .prepare(`SELECT id, isFile FROM libraryItems WHERE id IN (${ids.map(() => '?').join(', ')})`)
      .all(...ids.map(String)) as { id: string; isFile: number }[]
    if (!rows.length) return sendStatus(reply, 400)
    sendStatus(reply, 200)
    for (const row of rows) {
      if (row.isFile) app.log.warn('[LibraryItemController] Re-scanning file library items not yet supported')
      else await ctx.scanner.scanLibraryItem(row.id).catch((err) => app.log.error({ err }, `Failed to scan library item "${row.id}"`))
    }
    return reply
  })

  app.post('/items/:id/scan', async (req, reply) => {
    const item = itemFor(req, reply)
    if (!item) return reply
    if (!isAdminOrUp(req.user)) return sendStatus(reply, 403)
    if (item.row.isFile) return sendStatus(reply, 500)
    const result = await ctx.scanner.scanLibraryItem(item.row.id)
    return { result: Object.keys(ScanResult).find((key) => ScanResult[key as keyof typeof ScanResult] == result) }
  })

  app.get('/items/:id/ffprobe/:fileid', async (req, reply) => {
    const { fileid } = req.params as Params
    const item = itemFor(req, reply)
    if (!item) return reply
    if (!isAdminOrUp(req.user)) return sendStatus(reply, 403)
    const audioFiles: AudioFile[] =
      item.media.kind === 'book'
        ? item.media.audioFiles
        : (db.prepare('SELECT audioFile FROM podcastEpisodes WHERE podcastId = ?').pluck().all(item.media.row.id) as (string | null)[])
            .map((a) => parseJson<AudioFile | null>(a, null))
            .filter((a): a is AudioFile => !!a)
    const audioFile = audioFiles.find((af) => af.ino === fileid)
    if (!audioFile) return sendStatus(reply, 404)
    return audioFileScanner.probeAudioFile(audioFile.metadata.path)
  })

  app.post('/items/batch/get', async (req, reply) => {
    const ids = ((req.body ?? {}) as Body).libraryItemIds || []
    if (!ids.length) return sendText(reply, 403, 'Invalid payload')
    const items = batchItems(req, reply, ids)
    if (!items) return reply
    const o = serialiseOpts(ctx)
    return { libraryItems: items.map((i) => itemToOldJSONExpanded(i, o)) }
  })
}

/** express-fileupload's shape: form fields, and uploaded files written to metadata/tmp. */
export async function readMultipart(ctx: Ctx, req: FastifyRequest, _multiple = false) {
  const fields: Record<string, string> = {}
  const files: Record<string, { path: string; name: string; size: number }[]> = {}
  const tmpDir = path.join(ctx.config.metadataPath, 'tmp')
  fs.mkdirSync(tmpDir, { recursive: true })
  for await (const part of req.parts()) {
    if (part.type === 'file') {
      const dest = path.join(tmpDir, `tmp-${Date.now()}-${Math.random().toString(36).slice(2)}`)
      await new Promise<void>((resolve, reject) => {
        const out = fs.createWriteStream(dest)
        part.file.pipe(out)
        out.on('finish', resolve)
        out.on('error', reject)
        part.file.on('error', reject)
      })
      ;(files[part.fieldname] ??= []).push({ path: dest, name: part.filename, size: fs.statSync(dest).size })
    } else {
      fields[part.fieldname] = String(part.value)
    }
  }
  return { fields, files }
}
