import type { Db } from '../db/index.js'
import { librarySettings, libraryStats, type LibraryRow } from '../models/library.js'
import {
  authorToOldJSONExpanded,
  episodeToOldJSONExpanded,
  itemToOldJSON,
  itemToOldJSONExpanded,
  itemToOldJSONMinified,
  loadItems,
  podcastToOldJSON,
  seriesToOldJSON,
  type AuthorRow,
  type EpisodeRow,
  type LoadedBook,
  type LoadedPodcast,
  type SerialiseOpts,
  type SeriesRow
} from '../models/media.js'
import { isAdminOrUp, type User } from '../models/user.js'
import { unaccent } from '../db/sqlFunctions.js'
import { compareSequence, decodeFilterValue, naturalSortAsc } from '../util/text.js'
import { mediaPermissionWhere } from './permissions.js'

/**
 * Library sub-lists: series, authors, narrators, search, stats, recent episodes. Ported from upstream's
 * LibraryController, seriesFilters, authorFilters and the book/podcast filter modules (GPL-3.0).
 */

type Opts = SerialiseOpts & { sortingIgnorePrefix: boolean }
const andAll = (sql: string[]) => sql.map((c) => ` AND ${c}`).join('')

// ---------- Series ----------

export function filteredSeries(
  db: Db,
  library: LibraryRow,
  user: User,
  filterBy: string | undefined,
  sortBy: string | undefined,
  sortDesc: boolean,
  limit: number,
  offset: number,
  o: Opts
) {
  let group: string | null = null
  let value: string | null = null
  if (filterBy) {
    const groups = ['genres', 'tags', 'authors', 'progress', 'narrators', 'publishers', 'languages']
    const g = groups.find((x) => filterBy.startsWith(`${x}.`))
    group = g || filterBy
    value = g ? decodeFilterValue(filterBy.replace(`${g}.`, '')) : null
  }

  const where = ['s.libraryId = ?']
  const params: unknown[] = [library.id]
  if (librarySettings(library).hideSingleBookSeries) {
    where.push('(SELECT count(*) FROM books b, bookSeries bs WHERE bs.seriesId = s.id AND bs.bookId = b.id) > 1')
  }

  let attr: string | null = null
  const attrParams: unknown[] = []
  const progress = 'SELECT count(*) FROM books b, bookSeries bs LEFT OUTER JOIN mediaProgresses mp ON mp.mediaItemId = b.id AND mp.userId = ? WHERE bs.seriesId = s.id AND bs.bookId = b.id'
  if (group === 'genres' || group === 'tags' || group === 'narrators') {
    attr = `SELECT count(*) FROM books b, bookSeries bs WHERE bs.seriesId = s.id AND bs.bookId = b.id AND (SELECT count(*) FROM json_each(b.${group}) WHERE json_valid(b.${group}) AND json_each.value = ?) > 0`
    attrParams.push(value)
  } else if (group === 'authors') {
    attr = 'SELECT count(*) FROM books b, bookSeries bs, bookAuthors ba WHERE bs.seriesId = s.id AND bs.bookId = b.id AND ba.bookId = b.id AND ba.authorId = ?'
    attrParams.push(value)
  } else if (group === 'publishers') {
    attr = 'SELECT count(*) FROM books b, bookSeries bs WHERE bs.seriesId = s.id AND bs.bookId = b.id AND b.publisher = ?'
    attrParams.push(value)
  } else if (group === 'languages') {
    attr = 'SELECT count(*) FROM books b, bookSeries bs WHERE bs.seriesId = s.id AND bs.bookId = b.id AND b.language = ?'
    attrParams.push(value)
  } else if (group === 'progress') {
    if (value === 'not-finished') {
      attr = `${progress} AND (mp.isFinished IS NULL OR mp.isFinished = 0)`
      attrParams.push(user.id)
    } else if (value === 'finished') {
      where.push(`(${progress} AND (mp.isFinished IS NULL OR mp.isFinished = 0)) = 0`)
      params.push(user.id)
    } else if (value === 'not-started') {
      where.push(`(${progress} AND (mp.isFinished = 1 OR mp.currentTime > 0)) = 0`)
      params.push(user.id)
    } else if (value === 'in-progress') {
      attr = `${progress} AND (mp.currentTime > 0 OR mp.ebookProgress > 0) AND mp.isFinished = 0`
      attrParams.push(user.id)
    }
  }
  const perm = mediaPermissionWhere(user, 'b')
  if (perm.sql.length) {
    attr = `${attr ?? 'SELECT count(*) FROM books b, bookSeries bs WHERE bs.seriesId = s.id AND bs.bookId = b.id'}${andAll(perm.sql)}`
    attrParams.push(...perm.params)
  }
  if (attr) {
    where.push(`(${attr}) > 0`)
    params.push(...attrParams)
  }

  const dir = sortDesc ? 'DESC' : 'ASC'
  const cols: string[] = []
  const order: string[] = []
  if (sortBy === 'numBooks') {
    cols.push('(SELECT count(*) FROM bookSeries bs WHERE bs.seriesId = s.id) AS numBooks')
    order.push(`numBooks ${dir}`)
  } else if (sortBy === 'addedAt') order.push(`s.createdAt ${dir}`)
  else if (sortBy === 'name') order.push(`${o.sortingIgnorePrefix ? 's.nameIgnorePrefix' : 's.name'} COLLATE NOCASE ${dir}`)
  else if (sortBy === 'totalDuration') {
    cols.push('(SELECT SUM(b.duration) FROM books b, bookSeries bs WHERE bs.seriesId = s.id AND b.id = bs.bookId) AS totalDuration')
    order.push(`totalDuration ${dir}`)
  } else if (sortBy === 'lastBookAdded') {
    cols.push('(SELECT MAX(b.createdAt) FROM books b, bookSeries bs WHERE bs.seriesId = s.id AND b.id = bs.bookId) AS mostRecentBookAdded')
    order.push(`mostRecentBookAdded ${dir}`)
  } else if (sortBy === 'lastBookUpdated') {
    cols.push('(SELECT MAX(b.updatedAt) FROM books b, bookSeries bs WHERE bs.seriesId = s.id AND b.id = bs.bookId) AS mostRecentBookUpdated')
    order.push(`mostRecentBookUpdated ${dir}`)
  } else if (sortBy === 'random') order.push('random()')
  // Ties: insertion order in the sort's direction (see queries/books.ts).
  order.push(`s.rowid ${order.length && sortBy !== 'random' ? dir : 'ASC'}`)

  const whereSql = where.join(' AND ')
  const count = db.prepare(`SELECT count(DISTINCT s.id) FROM series s WHERE ${whereSql}`).pluck().get(...params) as number
  const rows = db
    .prepare(`SELECT s.*${cols.map((c) => `, ${c}`).join('')} FROM series s WHERE ${whereSql} ORDER BY ${order.join(', ')} LIMIT ?, ?`)
    .all(...params, offset, limit || 10000000000000) as (SeriesRow & { totalDuration?: number })[]

  const series = rows.map((s) => {
    const json: Record<string, unknown> = seriesToOldJSON(s, o)
    if (s.totalDuration) json.totalDuration = s.totalDuration
    const books = (
      db
        .prepare(
          `SELECT bs.sequence, li.id AS itemId FROM bookSeries bs JOIN books b ON b.id = bs.bookId JOIN libraryItems li ON li.mediaId = b.id
           WHERE bs.seriesId = ?${andAll(perm.sql)} ORDER BY bs.rowid`
        )
        .all(s.id, ...perm.params) as { sequence: string | null; itemId: string }[]
    ).sort((a, b) => compareSequence(a.sequence, b.sequence))
    json.books = loadItems(
      db,
      books.map((b) => b.itemId)
    ).map((item) => itemToOldJSONMinified(item, o))
    return json
  })
  return { series, count }
}

// ---------- Authors and narrators ----------

export function libraryAuthors(db: Db, library: LibraryRow, user: User, q: { sortBy?: string; sortDesc: boolean; limit?: number; page?: number }) {
  const perm = mediaPermissionWhere(user, 'b')
  const dir = q.sortDesc ? 'DESC' : 'ASC'
  const order: Record<string, string> = { name: `a.name COLLATE NOCASE ${dir}`, lastFirst: `a.lastFirst COLLATE NOCASE ${dir}`, addedAt: `a.createdAt ${dir}`, updatedAt: `a.updatedAt ${dir}` }
  const orderSql = q.sortBy && order[q.sortBy] ? `${order[q.sortBy]}, a.rowid ${dir}` : 'a.rowid ASC'
  // Admins also see authors with no books (upstream: the books include is optional for them).
  const required = !isAdminOrUp(user)
  const numBooks = `(SELECT count(*) FROM bookAuthors ba JOIN books b ON b.id = ba.bookId WHERE ba.authorId = a.id${andAll(perm.sql)})`
  const where = `a.libraryId = ?${required ? ` AND ${numBooks} > 0` : ''}`
  const params = [library.id, ...(required ? perm.params : [])]
  const count = db.prepare(`SELECT count(*) FROM authors a WHERE ${where}`).pluck().get(...params) as number
  const paginate = q.limit !== undefined && q.sortBy !== 'numBooks'
  const rows = db
    .prepare(`SELECT a.*, ${numBooks} AS _numBooks FROM authors a WHERE ${where} ORDER BY ${orderSql}${paginate ? ' LIMIT ? OFFSET ?' : ''}`)
    .all(...perm.params, ...params, ...(paginate ? [q.limit, (q.page ?? 0) * q.limit!] : [])) as (AuthorRow & { _numBooks: number })[]
  let authors = rows.map(({ _numBooks, ...a }) => ({ ...authorToOldJSONExpanded(a, _numBooks), lastFirst: a.lastFirst }))
  if (q.sortBy === 'numBooks') {
    authors.sort((x, y) => (q.sortDesc ? y.numBooks - x.numBooks : x.numBooks - y.numBooks))
    if (q.limit !== undefined) authors = authors.slice((q.page ?? 0) * q.limit, (q.page ?? 0) * q.limit + q.limit)
  }
  return { authors, count }
}

export function libraryNarrators(db: Db, library: LibraryRow) {
  const rows = db
    .prepare(
      `SELECT b.narrators FROM books b JOIN libraryItems li ON li.mediaId = b.id WHERE li.libraryId = ? AND json_array_length(b.narrators) > 0 ORDER BY b.rowid`
    )
    .pluck()
    .all(library.id) as string[]
  const narrators = new Map<string, { id: string; name: string; numBooks: number }>()
  for (const json of rows) {
    for (const n of JSON.parse(json) as unknown[]) {
      if (typeof n !== 'string') continue
      const existing = narrators.get(n)
      if (existing) existing.numBooks++
      else narrators.set(n, { id: encodeURIComponent(Buffer.from(n).toString('base64')), name: n, numBooks: 1 })
    }
  }
  return naturalSortAsc([...narrators.values()], (n) => n.name)
}

// ---------- Search ----------

/**
 * Upstream's TextSearchQuery with the nunicode extension its Docker image loads: if the query has accents, match
 * the column as is; otherwise match the column with accents removed. LIKE is Unicode case-insensitive.
 */
function textMatch(query: string) {
  const hasAccents = unaccent(query) !== query
  const pattern = `%${query}%`
  return { expr: (col: string) => `${hasAccents ? col : `unaccent(${col})`} LIKE ?`, pattern }
}

export function searchLibrary(db: Db, library: LibraryRow, user: User, query: string, limit: number, o: Opts) {
  const m = textMatch(query)
  const perm = mediaPermissionWhere(user, library.mediaType === 'book' ? 'b' : 'p')
  const sub = `%${query}%`
  const jsonValues = (table: 'books' | 'podcasts', col: string, ordered: boolean) =>
    db
      .prepare(
        `SELECT value, count(*) AS n FROM ${table} b, libraryItems li, json_each(b.${col}) WHERE json_valid(b.${col}) AND ${m.expr('json_each.value')}
         AND b.id = li.mediaId AND li.libraryId = ? GROUP BY value ${ordered ? 'ORDER BY n DESC ' : ''}LIMIT ? OFFSET 0`
      )
      .all(m.pattern, library.id, limit) as { value: string; n: number }[]

  if (library.mediaType === 'podcast') {
    const ids = db
      .prepare(
        `SELECT li.id FROM podcasts p JOIN libraryItems li ON li.mediaId = p.id AND li.libraryId = ?
         WHERE (${m.expr('p.title')} OR ${m.expr('p.author')} OR p.itunesId LIKE ? OR p.itunesArtistId LIKE ?)${andAll(perm.sql)} ORDER BY li.rowid LIMIT ?`
      )
      .pluck()
      .all(library.id, m.pattern, m.pattern, sub, sub, ...perm.params, limit) as string[]
    const podcast = loadItems(db, ids).map((item) => ({ libraryItem: itemToOldJSONExpanded(item, o) }))
    const epRows = db
      .prepare(
        `SELECT pe.*, li.id AS _itemId FROM podcastEpisodes pe JOIN podcasts p ON p.id = pe.podcastId JOIN libraryItems li ON li.mediaId = p.id
         WHERE ${m.expr('pe.title')} AND li.libraryId = ?${andAll(perm.sql)} ORDER BY pe.rowid LIMIT ?`
      )
      .all(m.pattern, library.id, ...perm.params, limit) as (EpisodeRow & { _itemId: string })[]
    const items = new Map(loadItems(db, [...new Set(epRows.map((e) => e._itemId))]).map((i) => [i.row.id, i]))
    const episodes = epRows.map(({ _itemId, ...ep }) => {
      const json = itemToOldJSONExpanded(items.get(_itemId)!, o)
      json.recentEpisode = episodeToOldJSONExpanded(ep as EpisodeRow, _itemId)
      return { libraryItem: json }
    })
    return {
      podcast,
      tags: jsonValues('podcasts', 'tags', true).map((r) => ({ name: r.value, numItems: r.n })),
      genres: jsonValues('podcasts', 'genres', true).map((r) => ({ name: r.value, numItems: r.n })),
      episodes
    }
  }

  const bookIds = db
    .prepare(
      `SELECT li.id FROM books b JOIN libraryItems li ON li.mediaId = b.id AND li.libraryId = ?
       WHERE (${m.expr('b.title')} OR ${m.expr('b.subtitle')} OR b.asin LIKE ? OR b.isbn LIKE ?)${andAll(perm.sql)} ORDER BY li.rowid LIMIT ?`
    )
    .pluck()
    .all(library.id, m.pattern, m.pattern, sub, sub, ...perm.params, limit) as string[]
  const book = loadItems(db, bookIds).map((item) => ({ libraryItem: itemToOldJSONExpanded(item, o) }))

  const seriesRows = db
    .prepare(`SELECT s.* FROM series s WHERE ${m.expr('s.name')} AND s.libraryId = ? ORDER BY s.rowid LIMIT ?`)
    .all(m.pattern, library.id, limit) as SeriesRow[]
  const series = seriesRows
    .map((s) => {
      const ids = db
        .prepare(`SELECT li.id FROM bookSeries bs JOIN books b ON b.id = bs.bookId JOIN libraryItems li ON li.mediaId = b.id WHERE bs.seriesId = ?${andAll(perm.sql)} ORDER BY bs.rowid`)
        .pluck()
        .all(s.id, ...perm.params) as string[]
      const books = loadItems(db, ids, { bookRelations: false }).map((item) => itemToOldJSON(item))
      return books.length ? { series: seriesToOldJSON(s, o), books } : null
    })
    .filter((x) => x)

  const authors = (
    db
      .prepare(
        `SELECT a.*, (SELECT count(*) FROM bookAuthors ba WHERE ba.authorId = a.id) AS _numBooks FROM authors a WHERE ${m.expr('a.name')} AND a.libraryId = ? ORDER BY a.rowid LIMIT ?`
      )
      .all(m.pattern, library.id, limit) as (AuthorRow & { _numBooks: number })[]
  ).map(({ _numBooks, ...a }) => authorToOldJSONExpanded(a, _numBooks))

  return {
    book,
    narrators: jsonValues('books', 'narrators', false).map((r) => ({ name: r.value, numBooks: r.n })),
    tags: jsonValues('books', 'tags', true).map((r) => ({ name: r.value, numItems: r.n })),
    genres: jsonValues('books', 'genres', true).map((r) => ({ name: r.value, numItems: r.n })),
    series,
    authors
  }
}

// ---------- Stats and recent episodes ----------

export function libraryStatsDetail(db: Db, library: LibraryRow) {
  const largestItems = (
    db
      .prepare(
        `SELECT li.id, COALESCE(b.title, p.title) AS title, li.size FROM libraryItems li LEFT JOIN books b ON b.id = li.mediaId LEFT JOIN podcasts p ON p.id = li.mediaId
         WHERE li.libraryId = ? ORDER BY li.size DESC, li.rowid ASC LIMIT 10`
      )
      .all(library.id) as { id: string; title: string | null; size: number }[]
  ).map((r) => ({ id: r.id, title: r.title, size: r.size }))
  const stats: Record<string, unknown> = { largestItems }
  const table = library.mediaType === 'book' ? 'books' : 'podcasts'
  const genres = (
    db
      .prepare(
        `SELECT value, count(*) AS n FROM ${table} b, libraryItems li, json_each(b.genres) WHERE json_valid(b.genres) AND b.id = li.mediaId AND li.libraryId = ? GROUP BY value ORDER BY n DESC`
      )
      .all(library.id) as { value: string; n: number }[]
  ).map((r) => ({ genre: r.value, count: r.n }))
  const s = libraryStats(db, library)
  if (library.mediaType === 'book') {
    stats.totalAuthors = db.prepare('SELECT count(*) FROM authors WHERE libraryId = ?').pluck().get(library.id)
    stats.authorsWithCount = (
      db
        .prepare(
          `SELECT ba.authorId AS id, a.name, count(ba.authorId) AS count FROM bookAuthors ba JOIN authors a ON a.id = ba.authorId AND a.libraryId = ?
           GROUP BY ba.authorId, a.id ORDER BY count DESC LIMIT 10`
        )
        .all(library.id) as { id: string; name: string; count: number }[]
    ).map((r) => ({ id: r.id, name: r.name, count: r.count }))
  }
  stats.totalGenres = genres.length
  stats.genresWithCount = genres
  stats.totalItems = s.totalItems
  stats.longestItems =
    library.mediaType === 'book'
      ? db
          .prepare('SELECT li.id, b.title, b.duration FROM books b JOIN libraryItems li ON li.mediaId = b.id AND li.libraryId = ? ORDER BY b.duration DESC, b.rowid ASC LIMIT 10')
          .all(library.id)
      : db
          .prepare(
            `SELECT li.id, p.title, (SELECT SUM(json_extract(pe.audioFile, '$.duration')) FROM podcastEpisodes pe WHERE pe.podcastId = p.id) AS duration
             FROM podcasts p JOIN libraryItems li ON li.mediaId = p.id AND li.libraryId = ? ORDER BY duration DESC, p.rowid ASC LIMIT 10`
          )
          .all(library.id)
  stats.totalSize = s.totalSize
  stats.totalDuration = s.totalDuration
  stats.numAudioTracks = s.numAudioFiles
  return stats
}

export function recentEpisodes(db: Db, library: LibraryRow, user: User, limit: number, offset: number) {
  const perm = mediaPermissionWhere(user, 'p')
  const rows = db
    .prepare(
      `SELECT pe.*, li.id AS _itemId, li.libraryId AS _libraryId FROM podcastEpisodes pe
       JOIN podcasts p ON p.id = pe.podcastId JOIN libraryItems li ON li.mediaId = p.id AND li.libraryId = ?
       LEFT JOIN mediaProgresses mp ON mp.mediaItemId = pe.id AND mp.userId = ? AND mp.mediaItemType = 'podcastEpisode'
       WHERE (mp.isFinished IS NULL OR mp.isFinished = 0)${andAll(perm.sql)} ORDER BY pe.publishedAt DESC, pe.rowid DESC LIMIT ?, ?`
    )
    .all(library.id, user.id, ...perm.params, offset, limit || 10000000000000) as (EpisodeRow & { _itemId: string; _libraryId: string })[]
  const items = new Map(loadItems(db, [...new Set(rows.map((r) => r._itemId))]).map((i) => [i.row.id, i]))
  return rows.map(({ _itemId, _libraryId, ...ep }) => {
    const json: Record<string, unknown> = episodeToOldJSONExpanded(ep as EpisodeRow, _itemId)
    const podcast = items.get(_itemId)!.media as LoadedPodcast
    json.podcast = podcastToOldJSON({ ...podcast, episodes: [] }, _itemId)
    json.libraryId = _libraryId
    return json
  })
}

export type { LoadedBook }
