// Shelf Server: an Audiobookshelf-compatible server.
// Ported from Audiobookshelf's Book.updateFromRequest/updateAuthorsFromRequest/updateSeriesFromRequest,
// Podcast.updateFromRequest, LibraryItem.saveMetadataFile, Playlist.removeMediaItemsFromPlaylists and ApiRouter's
// handleDeleteLibraryItem/checkRemoveEmptySeries/checkRemoveAuthorsWithNoBooks
// (https://github.com/advplyr/audiobookshelf), GPL-3.0. Changes: raw SQL in place of Sequelize.
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type { Ctx } from '../context.js'
import type { Db } from '../db/index.js'
import { dbDateMs, parseJson, toDbBool, toDbDate } from '../db/values.js'
import { getTitleParts } from '../util/text.js'
import { dedupeNames, nameToLastFirst, sanitizeHtml } from '../vendor/abs.js'
import { playlistToOldJSONExpanded, playlists } from './collections.js'
import {
  authorToOldJSON,
  canAccessItem,
  itemToOldJSONExpanded,
  loadItem,
  loadItems,
  type AuthorRow,
  type LoadedBook,
  type LoadedItem,
  type LoadedPodcast,
  type SeriesRow
} from './media.js'

type Payload = Record<string, any>
const placeholders = (n: number) => Array(n).fill('?').join(', ')

/** Writes only the columns that changed, as Sequelize's save() does, with a new updatedAt when any did. */
function saveRow(db: Db, table: string, row: Record<string, unknown>, set: Record<string, unknown>): boolean {
  const changed = Object.keys(set).filter((k) => row[k] !== set[k])
  if (!changed.length) return false
  const now = toDbDate()
  db.prepare(`UPDATE ${table} SET ${changed.map((k) => `"${k}" = ?`).join(', ')}, updatedAt = ? WHERE id = ?`).run(...changed.map((k) => set[k]), now, row.id)
  for (const k of changed) row[k] = set[k]
  row.updatedAt = now
  return true
}

/** Bumps an item's updatedAt (the client puts it in cover URLs to refresh them). */
export function touchItem(db: Db, itemId: string) {
  db.prepare('UPDATE libraryItems SET updatedAt = ? WHERE id = ?').run(toDbDate(), itemId)
}

/** Upstream's SocketAuthority.libraryItemEmitter: the expanded item, to every client that may see it. */
export function emitItem(ctx: Ctx, event: string, itemId: string) {
  const item = loadItem(ctx.db, itemId)
  if (!item) return
  const json = itemToOldJSONExpanded(item, { sortingPrefixes: ctx.settings().sortingPrefixes })
  ctx.sockets.emitter(event, json, (u) => canAccessItem(u, item))
}

/** Upstream's libraryItemsEmitter: each client gets the expanded items its user may see. */
export function emitItems(ctx: Ctx, event: string, itemIds: string[]) {
  if (!itemIds.length) return
  const items = loadItems(ctx.db, itemIds, { episodes: true })
  const o = { sortingPrefixes: ctx.settings().sortingPrefixes }
  const json = new Map(items.map((i) => [i.row.id, itemToOldJSONExpanded(i, o)]))
  ctx.sockets.emitterEach(event, (u) => {
    const visible = items.filter((i) => canAccessItem(u, i))
    return visible.length ? visible.map((i) => json.get(i.row.id)) : undefined
  })
}

const BOOK_STRING_KEYS = ['title', 'subtitle', 'publishedYear', 'publishedDate', 'publisher', 'description', 'isbn', 'asin', 'language'] as const

export function updateBookFromRequest(db: Db, prefixes: string[], book: LoadedBook, payload: Payload | null): boolean {
  if (!payload) return false
  let hasUpdates = false
  const row = book.row as unknown as Record<string, unknown>
  const set: Record<string, unknown> = {}
  const current = (k: string) => (k in set ? set[k] : row[k])
  const m = payload.metadata
  if (m) {
    for (const key of BOOK_STRING_KEYS) {
      if (typeof m[key] == 'number') m[key] = String(m[key])
      if ((typeof m[key] === 'string' || m[key] === null) && current(key) !== m[key]) {
        if (key === 'description' && m[key]) m[key] = sanitizeHtml(m[key])
        set[key] = m[key] || null
        if (key === 'title') set.titleIgnorePrefix = getTitleParts(set.title as string | null, prefixes)[0]
        hasUpdates = true
      }
    }
    for (const key of ['explicit', 'abridged'] as const) {
      if (m[key] !== undefined && !!row[key] !== !!m[key]) {
        set[key] = toDbBool(m[key])
        hasUpdates = true
      }
    }
    for (const key of ['narrators', 'genres'] as const) {
      const value = m[key]
      if (Array.isArray(value) && !value.some((i) => typeof i !== 'string') && JSON.stringify(book[key]) !== JSON.stringify(value)) {
        set[key] = JSON.stringify(value)
        book[key] = value
        hasUpdates = true
      }
    }
  }
  if (Array.isArray(payload.tags) && !payload.tags.some((t: unknown) => typeof t !== 'string') && JSON.stringify(book.tags) !== JSON.stringify(payload.tags)) {
    set.tags = JSON.stringify(payload.tags)
    book.tags = payload.tags
    hasUpdates = true
  }
  if (hasUpdates) saveRow(db, 'books', row, set)
  return hasUpdates
}

const PODCAST_STRING_KEYS: [string, string][] = [
  ['title', 'title'],
  ['author', 'author'],
  ['releaseDate', 'releaseDate'],
  ['feedUrl', 'feedURL'],
  ['imageUrl', 'imageURL'],
  ['description', 'description'],
  ['itunesPageUrl', 'itunesPageURL'],
  ['itunesId', 'itunesId'],
  ['itunesArtistId', 'itunesArtistId'],
  ['language', 'language'],
  ['type', 'podcastType']
]

export function updatePodcastFromRequest(db: Db, prefixes: string[], podcast: LoadedPodcast, payload: Payload | null): boolean {
  if (!payload) return false
  let hasUpdates = false
  const row = podcast.row as unknown as Record<string, unknown>
  const set: Record<string, unknown> = {}
  const current = (k: string) => (k in set ? set[k] : row[k])
  const m = payload.metadata
  if (m) {
    for (const [key, column] of PODCAST_STRING_KEYS) {
      if (typeof m[key] === 'number') m[key] = String(m[key])
      if ((typeof m[key] === 'string' || m[key] === null) && m[key] !== current(column)) {
        if (key === 'description' && m[key]) m[key] = sanitizeHtml(m[key])
        set[column] = m[key] || null
        if (key === 'title') set.titleIgnorePrefix = getTitleParts(set.title as string | null, prefixes)[0]
        hasUpdates = true
      }
    }
    // Upstream compares the raw value with the stored boolean.
    if (m.explicit !== undefined && m.explicit !== !!row.explicit) {
      set.explicit = toDbBool(m.explicit)
      hasUpdates = true
    }
    if (Array.isArray(m.genres) && !m.genres.some((i: unknown) => typeof i !== 'string') && JSON.stringify(podcast.genres) !== JSON.stringify(m.genres)) {
      set.genres = JSON.stringify(m.genres)
      podcast.genres = m.genres
      hasUpdates = true
    }
  }
  if (Array.isArray(payload.tags) && !payload.tags.some((t: unknown) => typeof t !== 'string') && JSON.stringify(podcast.tags) !== JSON.stringify(payload.tags)) {
    set.tags = JSON.stringify(payload.tags)
    podcast.tags = payload.tags
    hasUpdates = true
  }
  if (payload.autoDownloadEpisodes !== undefined && payload.autoDownloadEpisodes !== !!row.autoDownloadEpisodes) {
    set.autoDownloadEpisodes = toDbBool(payload.autoDownloadEpisodes)
    hasUpdates = true
  }
  if (typeof payload.autoDownloadSchedule === 'string' && payload.autoDownloadSchedule !== row.autoDownloadSchedule) {
    set.autoDownloadSchedule = payload.autoDownloadSchedule
    hasUpdates = true
  }
  if (typeof payload.lastEpisodeCheck === 'number' && payload.lastEpisodeCheck !== dbDateMs(row.lastEpisodeCheck)) {
    set.lastEpisodeCheck = toDbDate(payload.lastEpisodeCheck)
    hasUpdates = true
  }
  for (const key of ['maxEpisodesToKeep', 'maxNewEpisodesToDownload']) {
    if (typeof payload[key] === 'number' && payload[key] !== row[key]) {
      set[key] = payload[key]
      hasUpdates = true
    }
  }
  if (hasUpdates) saveRow(db, 'podcasts', row, set)
  return hasUpdates
}

const countBooksForAuthor = (db: Db, authorId: string) => db.prepare('SELECT count(*) FROM bookAuthors WHERE authorId = ?').pluck().get(authorId) as number

/** Finds an author by name in a library (case-insensitively), or creates one. */
export function findOrCreateAuthor(db: Db, name: string, libraryId: string): { author: AuthorRow; created: boolean } {
  const existing = db.prepare('SELECT * FROM authors WHERE lower(name) = ? AND libraryId = ? LIMIT 1').get(name.toLowerCase(), libraryId) as AuthorRow | undefined
  if (existing) return { author: existing, created: false }
  const now = toDbDate()
  const id = randomUUID()
  db.prepare('INSERT INTO authors (id, name, lastFirst, asin, description, imagePath, createdAt, updatedAt, libraryId) VALUES (?, ?, ?, NULL, NULL, NULL, ?, ?, ?)').run(
    id,
    name,
    name ? nameToLastFirst(name) : null,
    now,
    now,
    libraryId
  )
  return { author: db.prepare('SELECT * FROM authors WHERE id = ?').get(id) as AuthorRow, created: true }
}

export function findOrCreateSeries(db: Db, name: string, libraryId: string, prefixes: string[]): SeriesRow {
  const existing = db.prepare('SELECT * FROM series WHERE lower(name) = ? AND libraryId = ? LIMIT 1').get(name.toLowerCase(), libraryId) as SeriesRow | undefined
  if (existing) return existing
  const now = toDbDate()
  const id = randomUUID()
  try {
    db.prepare('INSERT INTO series (id, name, nameIgnorePrefix, description, createdAt, updatedAt, libraryId) VALUES (?, ?, ?, NULL, ?, ?, ?)').run(
      id,
      name,
      getTitleParts(name, prefixes)[0],
      now,
      now,
      libraryId
    )
  } catch (err) {
    // The unique index is on the exact name, which lower() can miss.
    const same = db.prepare('SELECT * FROM series WHERE name = ? AND libraryId = ?').get(name, libraryId) as SeriesRow | undefined
    if (!same) throw err
    return same
  }
  return db.prepare('SELECT * FROM series WHERE id = ?').get(id) as SeriesRow
}

export function updateAuthorsFromRequest(ctx: Ctx, book: LoadedBook, names: unknown[], libraryId: string) {
  const { db, sockets } = ctx
  const authors = dedupeNames(names)
  const cleaned = authors.map((a) => a.toLowerCase()).filter((a) => a)
  const removed = book.authors.filter((au) => !cleaned.includes((au.name ?? '').toLowerCase()))
  const newNames = authors.filter((a) => !book.authors.some((au) => (au.name ?? '').toLowerCase() === a.toLowerCase()))
  for (const author of removed) {
    db.prepare('DELETE FROM bookAuthors WHERE authorId = ? AND bookId = ?').run(author.id, book.row.id)
    const numBooks = countBooksForAuthor(db, author.id)
    if (numBooks > 0) sockets.emitter('author_updated', { ...authorToOldJSON(author), numBooks })
    book.authors = book.authors.filter((au) => au.id !== author.id)
  }
  const added: AuthorRow[] = []
  for (const name of newNames) {
    const { author, created } = findOrCreateAuthor(db, name, libraryId)
    if (book.authors.some((au) => au.id === author.id)) continue
    try {
      db.prepare('INSERT INTO bookAuthors (id, createdAt, bookId, authorId) VALUES (?, ?, ?, ?)').run(randomUUID(), toDbDate(), book.row.id, author.id)
    } catch {
      book.authors.push(author)
      continue
    }
    if (created) sockets.emitter('author_added', authorToOldJSON(author))
    else sockets.emitter('author_updated', { ...authorToOldJSON(author), numBooks: countBooksForAuthor(db, author.id) })
    book.authors.push(author)
    added.push(author)
  }
  return { authorsRemoved: removed, authorsAdded: added }
}

export function updateSeriesFromRequest(ctx: Ctx, book: LoadedBook, seriesObjects: any[], libraryId: string) {
  if (!Array.isArray(seriesObjects) || seriesObjects.some((se) => !se?.name || typeof se.name !== 'string')) return null
  const { db } = ctx
  const prefixes = ctx.settings().sortingPrefixes
  const names = seriesObjects.map((se) => se.name.toLowerCase())
  const removed = book.series.filter((s) => !names.includes((s.series.name ?? '').toLowerCase()))
  const added: SeriesRow[] = []
  let hasUpdates = false
  const setSequence = db.prepare('UPDATE bookSeries SET sequence = ? WHERE id = ?')
  for (const obj of seriesObjects) {
    const sequence = typeof obj.sequence === 'string' ? obj.sequence : null
    const existing = book.series.find((s) => (s.series.name ?? '').toLowerCase() === obj.name.toLowerCase())
    if (existing) {
      if (existing.sequence !== sequence) {
        setSequence.run(sequence, existing.bookSeriesId)
        existing.sequence = sequence
        hasUpdates = true
      }
      continue
    }
    const series = findOrCreateSeries(db, obj.name, libraryId, prefixes)
    const bookSeriesId = randomUUID()
    try {
      db.prepare('INSERT INTO bookSeries (id, sequence, createdAt, bookId, seriesId) VALUES (?, ?, ?, ?, ?)').run(bookSeriesId, sequence, toDbDate(), book.row.id, series.id)
      added.push(series)
      hasUpdates = true
      book.series.push({ series, sequence, bookSeriesId })
    } catch (err) {
      const bs = db.prepare('SELECT id, sequence FROM bookSeries WHERE bookId = ? AND seriesId = ?').get(book.row.id, series.id) as { id: string; sequence: string | null } | undefined
      if (!bs) throw err
      if (bs.sequence !== sequence) {
        setSequence.run(sequence, bs.id)
        hasUpdates = true
      }
      book.series.push({ series, sequence, bookSeriesId: bs.id })
    }
  }
  for (const s of removed) {
    db.prepare('DELETE FROM bookSeries WHERE seriesId = ? AND bookId = ?').run(s.series.id, book.row.id)
    book.series = book.series.filter((x) => x.series.id !== s.series.id)
    hasUpdates = true
  }
  return { seriesRemoved: removed.map((s) => s.series), seriesAdded: added, hasUpdates }
}

/** Removes series left with no books, and their RSS feeds. */
export function checkRemoveEmptySeries(ctx: Ctx, seriesIds: string[]) {
  if (!seriesIds.length) return
  const { db, sockets } = ctx
  const rows = db
    .prepare(`SELECT id, libraryId FROM series WHERE id IN (${placeholders(seriesIds.length)}) AND (SELECT count(*) FROM bookSeries bs WHERE bs.seriesId = series.id) = 0`)
    .all(...seriesIds) as { id: string; libraryId: string }[]
  if (!rows.length) return
  db.prepare(`DELETE FROM series WHERE id IN (${placeholders(rows.length)})`).run(...rows.map((r) => r.id))
  for (const r of rows) sockets.emitter('series_removed', { id: r.id, libraryId: r.libraryId })
  db.prepare(`DELETE FROM feeds WHERE entityId IN (${placeholders(rows.length)})`).run(...rows.map((r) => r.id))
}

/** Removes authors left with no books, unless they have an ASIN, description or image. */
export function checkRemoveAuthorsWithNoBooks(ctx: Ctx, authorIds: string[]) {
  if (!authorIds.length) return
  const { db, sockets } = ctx
  const rows = db
    .prepare(
      `SELECT id, libraryId FROM authors WHERE id IN (${placeholders(authorIds.length)})
       AND (asin IS NULL OR asin = '') AND (description IS NULL OR description = '') AND (imagePath IS NULL OR imagePath = '')
       AND (SELECT count(*) FROM bookAuthors ba WHERE ba.authorId = authors.id) = 0`
    )
    .all(...authorIds) as { id: string; libraryId: string }[]
  if (!rows.length) return
  db.prepare(`DELETE FROM authors WHERE id IN (${placeholders(rows.length)})`).run(...rows.map((r) => r.id))
  for (const r of rows) sockets.emitter('author_removed', { id: r.id, libraryId: r.libraryId })
}

/** Removes media from every playlist; playlists left empty go too. */
export function removeMediaItemsFromPlaylists(ctx: Ctx, mediaItemIds: string[]) {
  if (!mediaItemIds.length) return
  const { db, sockets } = ctx
  const ids = new Set(mediaItemIds)
  const playlistIds = db
    .prepare(`SELECT DISTINCT playlistId FROM playlistMediaItems WHERE mediaItemId IN (${placeholders(mediaItemIds.length)})`)
    .pluck()
    .all(...mediaItemIds) as string[]
  for (const playlistId of playlistIds) {
    const items = db.prepare('SELECT id, mediaItemId, "order" FROM playlistMediaItems WHERE playlistId = ? ORDER BY "order" ASC, rowid').all(playlistId) as {
      id: string
      mediaItemId: string
      order: number
    }[]
    let remaining = items.length
    let order = 1
    for (const pmi of items) {
      if (ids.has(pmi.mediaItemId)) {
        db.prepare('DELETE FROM playlistMediaItems WHERE id = ?').run(pmi.id)
        remaining--
      } else {
        if (pmi.order !== order) db.prepare('UPDATE playlistMediaItems SET "order" = ? WHERE id = ?').run(order, pmi.id)
        order++
      }
    }
    const playlist = playlists.byId(db, playlistId)
    if (!playlist) continue
    const json = playlistToOldJSONExpanded(db, playlist, { sortingPrefixes: ctx.settings().sortingPrefixes })
    if (!remaining) {
      db.prepare('DELETE FROM playlists WHERE id = ?').run(playlistId)
      sockets.clientEmitter(playlist.userId, 'playlist_removed', json)
    } else {
      sockets.clientEmitter(playlist.userId, 'playlist_updated', json)
    }
  }
}

/** Deletes the cached copies of an item's cover (or an author's image). */
export function purgeImageCache(ctx: Ctx, entityId: string, kind: 'covers' | 'images' = 'covers') {
  const dir = path.join(ctx.config.metadataPath, 'cache', kind)
  let files: string[] = []
  try {
    files = fs.readdirSync(dir)
  } catch {
    return
  }
  for (const f of files) if (f.startsWith(entityId)) fs.rmSync(path.join(dir, f), { force: true })
}

/** Upstream's ApiRouter.handleDeleteLibraryItem: everything that hangs off an item, then the item and its media. */
export function deleteLibraryItem(ctx: Ctx, item: LoadedItem) {
  const { db, sockets } = ctx
  const mediaItemIds = item.media.kind === 'podcast' ? (item.media.episodes ?? []).map((e) => e.id) : [item.media.row.id]
  if (mediaItemIds.length) db.prepare(`DELETE FROM mediaProgresses WHERE mediaItemId IN (${placeholders(mediaItemIds.length)})`).run(...mediaItemIds)
  removeMediaItemsFromPlaylists(ctx, mediaItemIds)
  db.prepare('DELETE FROM feeds WHERE entityId = ?').run(item.row.id)
  purgeImageCache(ctx, item.row.id)
  fs.rmSync(path.join(ctx.config.metadataPath, 'items', item.row.id), { recursive: true, force: true })
  db.transaction(() => {
    db.prepare('DELETE FROM libraryItems WHERE id = ?').run(item.row.id)
    db.prepare(`DELETE FROM ${item.row.mediaType === 'book' ? 'books' : 'podcasts'} WHERE id = ?`).run(item.row.mediaId)
  })()
  sockets.emitter('item_removed', { id: item.row.id, libraryId: item.row.libraryId })
}

interface FileStamp {
  size: number
  mtimeMs: number
  ctimeMs: number
  birthtimeMs: number
  ino: string
}
export function fileTimestampsWithIno(p: string): FileStamp | null {
  try {
    const s = fs.statSync(p, { bigint: true })
    return { size: Number(s.size), mtimeMs: Number(s.mtimeMs), ctimeMs: Number(s.ctimeMs), birthtimeMs: Number(s.birthtimeMs), ino: String(s.ino) }
  } catch {
    return null
  }
}

const toPosix = (p: string) => p.replace(/\\/g, '/')

/** The metadata.json contents for an item (keys and order as upstream's abmetadataGenerator). */
export function metadataFileJson(item: LoadedItem): Record<string, unknown> {
  const media = item.media
  let json: Record<string, unknown>
  if (media.kind === 'book') {
    const b = media.row
    json = {
      tags: media.tags || [],
      chapters: (media.chapters as object[] | undefined)?.map((c) => ({ ...c })) || [],
      title: b.title,
      subtitle: b.subtitle,
      authors: media.authors.map((a) => a.name),
      narrators: media.narrators,
      series: media.series.map((s) => (s.sequence ? `${s.series.name} #${s.sequence}` : s.series.name)),
      genres: media.genres || [],
      publishedYear: b.publishedYear,
      publishedDate: b.publishedDate,
      publisher: b.publisher,
      description: b.description,
      isbn: b.isbn,
      asin: b.asin,
      language: b.language,
      explicit: !!b.explicit,
      abridged: !!b.abridged
    }
  } else {
    const p = media.row
    json = {
      tags: media.tags || [],
      title: p.title,
      author: p.author,
      description: p.description,
      releaseDate: p.releaseDate,
      genres: media.genres || [],
      feedURL: p.feedURL,
      imageURL: p.imageURL,
      itunesPageURL: p.itunesPageURL,
      itunesId: p.itunesId,
      itunesArtistId: p.itunesArtistId,
      asin: (p as unknown as { asin?: string | null }).asin,
      language: p.language,
      explicit: !!p.explicit,
      podcastType: p.podcastType
    }
  }
  return json
}

/**
 * Writes metadata.json for an item: into /metadata/items/<id>, or next to the item when the server stores metadata
 * with items (and then lists it among the item's files).
 */
export function saveMetadataFile(ctx: Ctx, itemId: string) {
  const { db } = ctx
  const item = loadItem(db, itemId)
  if (!item) return
  const settings = ctx.settings()
  let dir = path.join(ctx.config.metadataPath, 'items', item.row.id)
  let withItem = settings.storeMetadataWithItem
  if (withItem && !item.row.isFile && item.row.path) dir = item.row.path
  else {
    withItem = false
    fs.mkdirSync(dir, { recursive: true })
  }
  const filePath = path.join(dir, `metadata.${settings.metadataFileFormat}`)
  fs.writeFileSync(filePath, JSON.stringify(metadataFileJson(item), null, 2))
  if (!withItem) return

  // Stored with the item: list metadata.json among its files, and refresh the folder's times and size.
  const files = parseJson<any[]>(item.row.libraryFiles, [])
  let file = files.find((f) => f.metadata?.path === toPosix(filePath))
  const stamp = fileTimestampsWithIno(filePath)
  if (!file && stamp) {
    const now = Date.now()
    file = {
      ino: stamp.ino,
      metadata: { filename: 'metadata.json', ext: '.json', path: toPosix(filePath), relPath: 'metadata.json', size: stamp.size, mtimeMs: stamp.mtimeMs, ctimeMs: stamp.ctimeMs, birthtimeMs: stamp.birthtimeMs },
      isSupplementary: null,
      addedAt: now,
      updatedAt: now,
      fileType: 'metadata'
    }
    files.push(file)
  } else if (file && stamp) {
    Object.assign(file.metadata, { mtimeMs: stamp.mtimeMs, ctimeMs: stamp.ctimeMs, size: stamp.size })
    file.ino = stamp.ino
  }
  const dirStamp = fileTimestampsWithIno(item.row.path!)
  if (dirStamp) {
    const size = files.reduce((n, f) => n + (!isNaN(f.metadata?.size) ? Number(f.metadata.size) : 0), 0)
    db.prepare('UPDATE libraryItems SET libraryFiles = ?, mtime = ?, ctime = ?, size = ?, updatedAt = ? WHERE id = ?').run(
      JSON.stringify(files),
      toDbDate(dirStamp.mtimeMs),
      toDbDate(dirStamp.ctimeMs),
      size,
      toDbDate(),
      item.row.id
    )
  }
}
