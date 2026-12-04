import type { Db } from '../db/index.js'
import type { LibraryRow } from '../models/library.js'
import { librarySettings } from '../models/library.js'
import {
  authorToOldJSONExpanded,
  episodeToOldJSON,
  itemToOldJSONMinified,
  loadItems,
  seriesToOldJSON,
  type AuthorRow,
  type EpisodeRow,
  type LoadedBook,
  type SerialiseOpts,
  type SeriesRow
} from '../models/media.js'
import type { User } from '../models/user.js'
import { compareSequence } from '../util/text.js'
import { queryBooks } from './books.js'
import { mediaPermissionWhere } from './permissions.js'
import { queryPodcasts } from './podcasts.js'

/**
 * The home page shelves. Ported from upstream's LibraryItem.getPersonalizedShelves and the libraryFilters /
 * libraryItemsBookFilters / libraryItemsPodcastFilters helpers it calls (GPL-3.0).
 */

type Opts = SerialiseOpts & { sortingIgnorePrefix: boolean }
type Json = Record<string, any>

const SIXTY_DAYS = 60 * 24 * 60 * 60 * 1000
const sixtyDaysAgo = () => `${new Date(Date.now() - SIXTY_DAYS).toISOString().replace('T', ' ').replace('Z', '')} +00:00`
const marks = (n: number) => Array.from({ length: n }, () => '?').join(', ')

/** Library items for book ids, minified, in the order given. */
function bookItemsJson(db: Db, rows: { itemId: string }[], o: Opts) {
  return loadItems(
    db,
    rows.map((r) => r.itemId)
  ).map((item) => itemToOldJSONMinified(item, o))
}

function booksInProgress(db: Db, library: LibraryRow, user: User, value: 'in-progress' | 'finished', limit: number, o: Opts, isHomePage: boolean) {
  const { rows, count } = queryBooks(db, {
    libraryId: library.id,
    user,
    filterGroup: 'progress',
    filterValue: value,
    sortBy: 'progress',
    sortDesc: true,
    limit,
    offset: 0,
    isHomePage,
    sortingIgnorePrefix: o.sortingIgnorePrefix
  })
  return { items: bookItemsJson(db, rows, o), count }
}

/** Upstream's getFilteredPodcastEpisodes: one entry per episode, its podcast item with `recentEpisode`. */
function podcastEpisodes(
  db: Db,
  library: LibraryRow,
  user: User,
  group: 'progress' | 'recent',
  value: string | null,
  sortBy: 'progress' | 'createdAt',
  limit: number,
  o: Opts,
  isHomePage = false
) {
  if (sortBy === 'progress' && group !== 'progress') sortBy = 'createdAt'
  const joins = ['podcastEpisodes pe', 'INNER JOIN podcasts p ON p.id = pe.podcastId', 'INNER JOIN libraryItems li ON li.mediaId = p.id AND li.libraryId = ?']
  const params: unknown[] = [library.id]
  const where: string[] = []
  if (group === 'progress') {
    joins.push(`INNER JOIN mediaProgresses mp ON mp.mediaItemId = pe.id AND mp.userId = ? AND mp.mediaItemType = 'podcastEpisode'${isHomePage ? ' AND mp.hideFromContinueListening = 0' : ''}`)
    params.push(user.id)
    if (value === 'in-progress') where.push('mp.isFinished = 0', 'mp.currentTime > 0')
    else if (value === 'finished') where.push('mp.isFinished = 1')
  } else if (group === 'recent') {
    where.push('pe.createdAt >= ?')
    params.push(sixtyDaysAgo())
  }
  const perm = mediaPermissionWhere(user, 'p')
  where.push(...perm.sql)
  params.push(...perm.params)
  const whereSql = where.length ? ` WHERE ${where.join(' AND ')}` : ''
  const order = sortBy === 'createdAt' ? 'pe.createdAt DESC' : 'mp.updatedAt DESC'
  const from = joins.join(' ')
  const count = db.prepare(`SELECT count(*) FROM ${from}${whereSql}`).pluck().get(...params) as number
  const rows = db.prepare(`SELECT pe.*, li.id AS _itemId FROM ${from}${whereSql} ORDER BY ${order}, pe.rowid DESC LIMIT ?`).all(...params, limit) as (EpisodeRow & {
    _itemId: string
  })[]
  const items = new Map(loadItems(db, [...new Set(rows.map((r) => r._itemId))]).map((i) => [i.row.id, i]))
  return {
    count,
    items: rows.map(({ _itemId, ...ep }) => {
      const json = itemToOldJSONMinified(items.get(_itemId)!, o)
      json.recentEpisode = episodeToOldJSON(ep as EpisodeRow, _itemId)
      return json
    })
  }
}

function recentlyAdded(db: Db, library: LibraryRow, user: User, limit: number, o: Opts) {
  const query = { libraryId: library.id, user, filterGroup: 'recent', filterValue: null, sortBy: 'addedAt', sortDesc: true, limit, offset: 0, sortingIgnorePrefix: o.sortingIgnorePrefix }
  const { rows, count } = library.mediaType === 'book' ? queryBooks(db, query) : queryPodcasts(db, query)
  const items = loadItems(
    db,
    rows.map((r) => r.itemId)
  ).map((item) => {
    const json = itemToOldJSONMinified(item, o)
    if (item.row.size && !json.media.size) json.media.size = item.row.size
    return json
  })
  return { items, count }
}

/** Upstream's getContinueSeriesLibraryItems. */
function continueSeries(db: Db, library: LibraryRow, user: User, limit: number, o: Opts) {
  const onlyLater = !!librarySettings(library).onlyShowLaterBooksInContinueSeries
  const maxSequence = `(SELECT CAST(max(bs.sequence) as FLOAT) FROM bookSeries bs, mediaProgresses mp WHERE mp.mediaItemId = bs.bookId AND mp.isFinished = 1 AND mp.userId = @userId AND bs.seriesId = s.id)`
  let notFinished = `SELECT count(*) FROM bookSeries bs LEFT OUTER JOIN mediaProgresses mp ON mp.mediaItemId = bs.bookId AND mp.userId = @userId WHERE bs.seriesId = s.id AND (mp.isFinished = 0 OR mp.isFinished IS NULL)`
  if (onlyLater) notFinished += ` AND CAST(bs.sequence as FLOAT) > ${maxSequence}`
  const hidden = user.extraData?.seriesHideFromContinueListening || []
  const hiddenParams = Object.fromEntries(hidden.map((id, i) => [`h${i}`, id]))
  const where = `${hidden.length ? `s.id NOT IN (${hidden.map((_, i) => `@h${i}`).join(', ')}) AND ` : ''}s.libraryId = @libraryId
    AND (SELECT count(*) FROM mediaProgresses mp, bookSeries bs WHERE bs.seriesId = s.id AND mp.mediaItemId = bs.bookId AND mp.userId = @userId AND mp.isFinished = 1) >= 1
    AND (${notFinished}) >= 1
    AND (SELECT count(*) FROM mediaProgresses mp, bookSeries bs WHERE mp.mediaItemId = bs.bookId AND mp.userId = @userId AND bs.seriesId = s.id AND mp.isFinished = 0 AND mp.currentTime > 0) = 0`
  const named = { userId: user.id, libraryId: library.id, ...hiddenParams }
  const count = db.prepare(`SELECT count(DISTINCT s.id) FROM series s WHERE ${where}`).pluck().get(named) as number
  const series = db
    .prepare(
      `SELECT s.*, (SELECT max(mp.updatedAt) FROM bookSeries bs, mediaProgresses mp WHERE mp.mediaItemId = bs.bookId AND mp.userId = @userId AND bs.seriesId = s.id) AS recent_progress
       ${onlyLater ? `, ${maxSequence} AS maxSequence` : ''}
       FROM series s WHERE ${where} ORDER BY recent_progress DESC, s.rowid DESC LIMIT @limit`
    )
    .all({ ...named, limit }) as (SeriesRow & { maxSequence?: number | null })[]

  const perm = mediaPermissionWhere(user, 'b')
  const picks: { itemId: string; series: SeriesRow; sequence: string | null }[] = []
  for (const s of series) {
    const books = db
      .prepare(
        `SELECT bs.bookId, bs.sequence, li.id AS itemId FROM bookSeries bs
         JOIN books b ON b.id = bs.bookId
         LEFT JOIN libraryItems li ON li.mediaId = b.id
         LEFT JOIN mediaProgresses mp ON mp.mediaItemId = b.id AND mp.userId = ? AND mp.mediaItemType = 'book'
         WHERE bs.seriesId = ? AND (mp.isFinished IS NULL OR mp.isFinished = 0)${perm.sql.map((c) => ` AND ${c}`).join('')}
         ORDER BY CAST(bs.sequence AS FLOAT) ASC NULLS LAST, bs.rowid`
      )
      .all(user.id, s.id, ...perm.params) as { bookId: string; sequence: string | null; itemId: string | null }[]
    if (!books.length) continue
    let index = 0
    if (onlyLater) {
      index = books.findIndex((b) => Number.parseFloat(b.sequence as string) > (s.maxSequence as number))
      if (index === -1) continue
    }
    const pick = books[index]!
    if (pick.itemId) picks.push({ itemId: pick.itemId, series: s, sequence: pick.sequence })
  }
  const items = loadItems(
    db,
    picks.map((p) => p.itemId)
  )
  return {
    count,
    items: items.map((item, i) => {
      ;(item.media as LoadedBook).series = []
      const json = itemToOldJSONMinified(item, o)
      const p = picks[i]!
      json.media.metadata.series = { id: p.series.id, name: p.series.name, sequence: p.sequence }
      return json
    })
  }
}

/** Upstream's getSeriesMostRecentlyAdded (the "Recent Series" shelf, 5 series). */
function recentSeries(db: Db, library: LibraryRow, user: User, limit: number, o: Opts) {
  const where = ['s.libraryId = ?', 's.createdAt >= ?']
  const params: unknown[] = [library.id, sixtyDaysAgo()]
  if (librarySettings(library).hideSingleBookSeries) {
    where.push('(SELECT count(*) FROM books b, bookSeries bs WHERE bs.seriesId = s.id AND bs.bookId = b.id) > 1')
  }
  const perm = mediaPermissionWhere(user, 'b')
  if (perm.sql.length) {
    where.push(`(SELECT count(*) FROM books b, bookSeries bs WHERE bs.seriesId = s.id AND bs.bookId = b.id${perm.sql.map((c) => ` AND ${c}`).join('')}) > 0`)
    params.push(...perm.params)
  }
  const whereSql = where.join(' AND ')
  const count = db.prepare(`SELECT count(DISTINCT s.id) FROM series s WHERE ${whereSql}`).pluck().get(...params) as number
  const series = db.prepare(`SELECT s.* FROM series s WHERE ${whereSql} ORDER BY s.createdAt DESC, s.rowid DESC LIMIT ?`).all(...params, limit) as SeriesRow[]
  return {
    count,
    series: series.map((s) => {
      const json: Json = seriesToOldJSON(s, o)
      let books = db
        .prepare(
          `SELECT bs.sequence, li.id AS itemId FROM bookSeries bs JOIN books b ON b.id = bs.bookId LEFT JOIN libraryItems li ON li.mediaId = b.id
           WHERE bs.seriesId = ?${perm.sql.map((c) => ` AND ${c}`).join('')} ORDER BY bs.rowid`
        )
        .all(s.id, ...perm.params) as { sequence: string | null; itemId: string | null }[]
      books = books.sort((a, b) => compareSequence(a.sequence, b.sequence))
      json.books = loadItems(
        db,
        books.filter((b) => b.itemId).map((b) => b.itemId!),
        { bookRelations: false }
      ).map((item) => itemToOldJSONMinified(item, o))
      return json
    })
  }
}

/** Upstream's getDiscoverLibraryItems: unstarted standalone books and the first book of unstarted series, at random. */
function discover(db: Db, library: LibraryRow, user: User, limit: number, o: Opts) {
  const perm = mediaPermissionWhere(user, 'b')
  const permSql = perm.sql.map((c) => ` AND ${c}`).join('')
  const seriesIds = db
    .prepare(
      `SELECT s.id FROM series s WHERE s.libraryId = ? AND (SELECT count(*) FROM bookSeries bs LEFT OUTER JOIN mediaProgresses mp ON mp.mediaItemId = bs.bookId
       WHERE bs.seriesId = s.id AND mp.userId = ? AND (mp.isFinished = 1 OR mp.currentTime > 0)) = 0 ORDER BY random() LIMIT ?`
    )
    .pluck()
    .all(library.id, user.id, limit) as string[]
  const firstBooks: string[] = []
  for (const id of seriesIds) {
    const first = db
      .prepare(`SELECT bs.bookId FROM bookSeries bs JOIN books b ON b.id = bs.bookId WHERE bs.seriesId = ?${permSql} ORDER BY CAST(bs.sequence AS FLOAT) ASC NULLS LAST LIMIT 1`)
      .pluck()
      .get(id, ...perm.params) as string | undefined
    if (first) firstBooks.push(first)
  }
  const from = `books b INNER JOIN libraryItems li ON b.id = li.mediaId AND li.libraryId = ?
    LEFT OUTER JOIN mediaProgresses mp ON b.id = mp.mediaItemId AND mp.userId = ? AND mp.mediaItemType = 'book'`
  const where = `(mp.isFinished IS NULL OR mp.isFinished = 0) AND (mp.currentTime IS NULL OR mp.currentTime = 0)
    AND ((SELECT COUNT(*) FROM bookSeries bs WHERE bs.bookId = b.id) = 0 OR b.id IN (${marks(firstBooks.length) || "''"}))${permSql}`
  const params = [library.id, user.id, ...firstBooks, ...perm.params]
  const count = db.prepare(`SELECT count(DISTINCT b.id) FROM ${from} WHERE ${where}`).pluck().get(...params) as number
  const ids = db.prepare(`SELECT DISTINCT li.id FROM ${from} WHERE ${where} ORDER BY random() LIMIT ?`).pluck().all(...params, limit) as string[]
  return { count, items: loadItems(db, ids).map((item) => itemToOldJSONMinified(item, o)) }
}

/** Upstream's getNewestAuthors: authors added in the last 60 days with a book the user can see. */
function newestAuthors(db: Db, library: LibraryRow, user: User, limit: number) {
  const perm = mediaPermissionWhere(user, 'b')
  const from = `authors a JOIN bookAuthors ba ON ba.authorId = a.id JOIN books b ON b.id = ba.bookId
    WHERE a.libraryId = ? AND a.createdAt >= ?${perm.sql.map((c) => ` AND ${c}`).join('')}`
  const params = [library.id, sixtyDaysAgo(), ...perm.params]
  const count = db.prepare(`SELECT count(DISTINCT a.id) FROM ${from}`).pluck().get(...params) as number
  const rows = db.prepare(`SELECT a.*, count(b.id) AS _numBooks FROM ${from} GROUP BY a.id ORDER BY a.createdAt DESC, a.rowid DESC LIMIT ?`).all(...params, limit) as (AuthorRow & {
    _numBooks: number
  })[]
  return { count, authors: rows.map(({ _numBooks, ...a }) => authorToOldJSONExpanded(a, _numBooks || 0)) }
}

const isEbookOnly = (li: Json) => li.media.ebookFormat && !li.media.numTracks
const isAudio = (li: Json) => li.media.numTracks || li.mediaType === 'podcast'

export function personalizedShelves(db: Db, library: LibraryRow, user: User, limit: number, o: Opts) {
  const shelves: Json[] = []
  const isPodcast = library.mediaType === 'podcast'

  const inProgress = isPodcast ? podcastEpisodes(db, library, user, 'progress', 'in-progress', 'progress', limit, o, true) : booksInProgress(db, library, user, 'in-progress', limit, o, true)
  const pushSplit = (src: { items: Json[]; count: number }, audio: [string, string, string, string], reading: [string, string, string]) => {
    const ebooks = src.items.filter(isEbookOnly)
    const audios = src.items.filter(isAudio)
    if (audios.length) shelves.push({ id: audio[0], label: audio[1], labelStringKey: audio[2], type: audio[3], entities: audios, total: src.count })
    if (ebooks.length) shelves.push({ id: reading[0], label: reading[1], labelStringKey: reading[2], type: 'book', entities: ebooks, total: src.count })
  }
  if (inProgress.items.length) {
    pushSplit(inProgress, ['continue-listening', 'Continue Listening', 'LabelContinueListening', isPodcast ? 'episode' : 'book'], ['continue-reading', 'Continue Reading', 'LabelContinueReading'])
  }

  if (!isPodcast) {
    const cs = continueSeries(db, library, user, limit, o)
    if (cs.items.length) shelves.push({ id: 'continue-series', label: 'Continue Series', labelStringKey: 'LabelContinueSeries', type: 'book', entities: cs.items, total: cs.count })
    const recent = recentlyAdded(db, library, user, limit, o)
    if (recent.items.length) shelves.push({ id: 'recently-added', label: 'Recently Added', labelStringKey: 'LabelRecentlyAdded', type: library.mediaType, entities: recent.items, total: recent.count })
    const rs = recentSeries(db, library, user, 5, o)
    if (rs.series.length) shelves.push({ id: 'recent-series', label: 'Recent Series', labelStringKey: 'LabelRecentSeries', type: 'series', entities: rs.series, total: rs.count })
    const disc = discover(db, library, user, limit, o)
    if (disc.items.length) shelves.push({ id: 'discover', label: 'Discover', labelStringKey: 'LabelDiscover', type: library.mediaType, entities: disc.items, total: disc.count })
    const finished = booksInProgress(db, library, user, 'finished', limit, o, false)
    if (finished.items.length) pushSplit(finished, ['listen-again', 'Listen Again', 'LabelListenAgain', 'book'], ['read-again', 'Read Again', 'LabelReadAgain'])
    const authors = newestAuthors(db, library, user, limit)
    if (authors.authors.length) shelves.push({ id: 'newest-authors', label: 'Newest Authors', labelStringKey: 'LabelNewestAuthors', type: 'authors', entities: authors.authors, total: authors.count })
  } else {
    const newest = podcastEpisodes(db, library, user, 'recent', null, 'createdAt', limit, o)
    if (newest.items.length) shelves.push({ id: 'newest-episodes', label: 'Newest Episodes', labelStringKey: 'LabelNewestEpisodes', type: 'episode', entities: newest.items, total: newest.count })
    const recent = recentlyAdded(db, library, user, limit, o)
    if (recent.items.length) shelves.push({ id: 'recently-added', label: 'Recently Added', labelStringKey: 'LabelRecentlyAdded', type: library.mediaType, entities: recent.items, total: recent.count })
    const finished = podcastEpisodes(db, library, user, 'progress', 'finished', 'progress', limit, o)
    if (finished.items.length) pushSplit(finished, ['listen-again', 'Listen Again', 'LabelListenAgain', 'episode'], ['read-again', 'Read Again', 'LabelReadAgain'])
  }
  return shelves
}
