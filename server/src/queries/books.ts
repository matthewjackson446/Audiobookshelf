import type { Db } from '../db/index.js'
import type { User } from '../models/user.js'
import { mediaPermissionWhere } from './permissions.js'

/**
 * Filtering, sorting and paging a book library. Ported from upstream's libraryItemsBookFilters.getFilteredLibraryItems
 * (GPL-3.0), written as plain SQL instead of Sequelize includes.
 */

export interface BookQuery {
  libraryId: string
  user: User
  filterGroup: string | null
  filterValue: string | null
  sortBy?: string | null
  sortDesc?: boolean
  collapseSeries?: boolean
  limit?: number
  offset?: number
  /** Home page "Continue listening": skip progress hidden from it. */
  isHomePage?: boolean
  sortingIgnorePrefix: boolean
}

export interface CollapsedSeries {
  id: string
  name: string | null
  nameIgnorePrefix: string | null
  sequence: string | null
  numBooks: number
  libraryItemIds: string[]
}

export interface BookQueryRow {
  itemId: string
  bookId: string
  /** Set when filtering by one series: that series and this book's place in it. */
  filterSeries?: { id: string; name: string | null; sequence: string | null }
  collapsedSeries?: CollapsedSeries
}

const whereClause = (where: string[]) => (where.length ? ` WHERE ${where.join(' AND ')}` : '')

const SIXTY_DAYS = 60 * 24 * 60 * 60 * 1000

/** Dates compare as strings in Sequelize's format, as upstream's queries do. */
const sqliteDate = (d: Date) => `${d.toISOString().replace('T', ' ').replace('Z', '')} +00:00`

interface Built {
  from: string
  where: string[]
  params: unknown[]
  /** Columns available for ORDER BY. */
  progressJoined: boolean
  seriesJoined: boolean
}

/** FROM/WHERE for the books that match the filter and the user's permissions. */
function buildFilter(q: BookQuery, withPermissions = true): Built {
  // The joins Sequelize writes for upstream, in the same shape.
  const joins: string[] = ['books b', "INNER JOIN libraryItems li ON b.id = li.mediaId AND (li.libraryId = ? AND li.mediaType = 'book')"]
  const where: string[] = []
  const joinParams: unknown[] = [q.libraryId]
  const params: unknown[] = []
  const { filterGroup: group, filterValue: value } = q
  let progressJoined = false
  let seriesJoined = false

  const joinProgress = (homePage: boolean) => {
    joins.push(`LEFT OUTER JOIN mediaProgresses mp ON b.id = mp.mediaItemId AND (mp.userId = ? AND mp.mediaItemType = 'book'${homePage ? ' AND mp.hideFromContinueListening = 0' : ''})`)
    joinParams.push(q.user.id)
    progressJoined = true
  }

  if (group === 'feed-open') {
    where.push("EXISTS (SELECT 1 FROM feeds f WHERE f.entityId = li.id AND f.entityType = 'libraryItem')")
  } else if (group === 'share-open') {
    where.push("EXISTS (SELECT 1 FROM mediaItemShares s WHERE s.mediaItemId = b.id AND s.mediaItemType = 'book')")
  } else if (group === 'ebooks' && value === 'supplementary') {
    where.push(`li.libraryFiles LIKE '%"isSupplementary":true%'`)
  } else if (group === 'ebooks' && value === 'no-supplementary') {
    where.push(`li.libraryFiles NOT LIKE '%"isSupplementary":true%'`)
  } else if (group === 'authors') {
    joins.push('INNER JOIN (bookAuthors fba INNER JOIN authors fa ON fa.id = fba.authorId) ON b.id = fba.bookId AND fa.id = ?')
    joinParams.push(value)
  } else if (group === 'series' && value !== 'no-series') {
    joins.push('INNER JOIN (bookSeries fbs INNER JOIN series fs ON fs.id = fbs.seriesId) ON b.id = fbs.bookId AND fs.id = ?')
    joinParams.push(value)
    seriesJoined = true
  } else if (group === 'issues') {
    where.push('(li.isMissing = 1 OR li.isInvalid = 1)')
  } else if (group === 'progress') {
    joinProgress(!!q.isHomePage)
  } else if (group === 'recent') {
    where.push('li.createdAt >= ?')
    params.push(sqliteDate(new Date(Date.now() - SIXTY_DAYS)))
  }

  if (!progressJoined && ['progress', 'progress.createdAt', 'progress.finishedAt'].includes(q.sortBy ?? '')) joinProgress(false)

  // Media conditions (upstream's getMediaGroupQuery)
  if (group === 'progress') {
    if (value === 'not-finished') where.push('(mp.isFinished IS NULL OR mp.isFinished = 0)')
    else if (value === 'not-started') where.push('(mp.currentTime IS NULL OR mp.currentTime = 0) AND (mp.isFinished IS NULL OR mp.isFinished = 0)')
    else if (value === 'finished') where.push('mp.isFinished = 1')
    else if (value === 'in-progress') where.push('(mp.currentTime > 0 OR mp.ebookProgress > 0) AND mp.isFinished = 0')
    else if (value === 'audio-in-progress') where.push('mp.currentTime > 0 AND mp.isFinished = 0')
    else if (value === 'ebook-in-progress') where.push('json_array_length(b.audioFiles) = 0 AND mp.ebookProgress > 0 AND mp.isFinished = 0')
    else if (value === 'ebook-finished') where.push('json_array_length(b.audioFiles) = 0 AND mp.isFinished = 1 AND b.ebookFile IS NOT NULL')
  } else if ((group === 'series' && value === 'no-series') || (group === 'missing' && value === 'series')) {
    where.push('NOT EXISTS (SELECT 1 FROM bookSeries x WHERE x.bookId = b.id)')
  } else if (group === 'abridged') {
    where.push('b.abridged = 1')
  } else if (group === 'explicit') {
    where.push('b.explicit = 1')
  } else if (group === 'genres' || group === 'tags' || group === 'narrators') {
    where.push(`(SELECT count(*) FROM json_each(b.${group}) WHERE json_valid(b.${group}) AND json_each.value = ?) >= 1`)
    params.push(value)
  } else if (group === 'publishers') {
    where.push('b.publisher = ?')
    params.push(value)
  } else if (group === 'languages') {
    where.push('b.language = ?')
    params.push(value)
  } else if (group === 'tracks') {
    if (value === 'none') where.push('json_array_length(b.audioFiles) = 0')
    else if (value === 'multi') where.push('json_array_length(b.audioFiles) > 1')
    else where.push('json_array_length(b.audioFiles) = 1')
  } else if (group === 'ebooks') {
    if (value === 'ebook') where.push('b.ebookFile IS NOT NULL')
    else if (value === 'no-ebook') where.push('b.ebookFile IS NULL')
  } else if (group === 'missing') {
    const columns: Record<string, string> = {
      asin: 'asin',
      isbn: 'isbn',
      subtitle: 'subtitle',
      publishedYear: 'publishedYear',
      description: 'description',
      publisher: 'publisher',
      language: 'language',
      cover: 'coverPath'
    }
    if (value && columns[value]) where.push(`(b.${columns[value]} IS NULL OR b.${columns[value]} = '')`)
    else if (value && ['genres', 'tags', 'narrators', 'chapters'].includes(value)) where.push(`(b.${value} IS NULL OR json_array_length(b.${value}) = 0)`)
    else if (value === 'authors') where.push('NOT EXISTS (SELECT 1 FROM bookAuthors x WHERE x.bookId = b.id)')
  } else if (group === 'publishedDecades') {
    const start = Number.parseInt(value ?? '')
    where.push('CAST(b.publishedYear AS INTEGER) BETWEEN ? AND ?')
    params.push(start, start + 9)
  }

  if (withPermissions) {
    const perm = mediaPermissionWhere(q.user, 'b')
    where.push(...perm.sql)
    params.push(...perm.params)
  }

  return { from: joins.join(' '), where, params: [...joinParams, ...params], progressJoined, seriesJoined }
}

function orderBy(q: BookQuery, b: Built, collapse: boolean): string[] {
  const dir = q.sortDesc ? 'DESC' : 'ASC'
  const title = `${q.sortingIgnorePrefix ? 'li.titleIgnorePrefix' : 'li.title'} COLLATE NOCASE ${dir}`
  const order: string[] = []
  switch (q.sortBy) {
    case 'addedAt':
      order.push(`li.createdAt ${dir}`)
      break
    case 'size':
      order.push(`li.size ${dir}`)
      break
    case 'birthtimeMs':
      order.push(`li.birthtime ${dir}`)
      break
    case 'mtimeMs':
      order.push(`li.mtime ${dir}`)
      break
    case 'media.duration':
      order.push(`b.duration ${dir}`)
      break
    case 'media.metadata.publishedYear':
      order.push(`CAST(b.publishedYear AS INTEGER) ${dir}`)
      break
    case 'media.metadata.authorNameLF':
      order.push(`li.authorNamesLastFirst COLLATE NOCASE ${dir}`, title)
      break
    case 'media.metadata.authorName':
      order.push(`li.authorNamesFirstLast COLLATE NOCASE ${dir}`, title)
      break
    case 'media.metadata.title':
      order.push(collapse ? `display_title COLLATE NOCASE ${dir}` : title)
      break
    case 'sequence':
      if (b.seriesJoined) order.push(`CAST(fbs.sequence AS FLOAT) ${q.sortDesc ? 'DESC NULLS FIRST' : 'ASC NULLS LAST'}`)
      break
    case 'progress':
      if (b.progressJoined) order.push(`mp.updatedAt ${dir} NULLS LAST`)
      break
    case 'progress.createdAt':
      if (b.progressJoined) order.push(`mp.createdAt ${dir} NULLS LAST`)
      break
    case 'progress.finishedAt':
      if (b.progressJoined) order.push(`mp.finishedAt ${dir} NULLS LAST`)
      break
    case 'random':
      order.push('random()')
      break
  }
  if (b.seriesJoined && q.sortBy !== 'sequence') order.push('CAST(fbs.sequence AS FLOAT) ASC NULLS LAST')
  // Upstream leaves the order of tied rows (and of every row when unsorted) to SQLite's query planner, which picks
  // by table statistics and version. We use insertion order, in the sort's direction (what SQLite gives when it
  // walks an index backwards for a descending sort), so pages don't reshuffle between requests.
  order.push(`li.rowid ${q.sortBy && q.sortBy !== 'random' ? dir : 'ASC'}`)
  return order
}

/**
 * Collapsed series: of the matching books, each series is shown once, as its first book by sequence; the others in
 * it are left out. Ported from upstream's getCollapseSeriesBooksToExclude.
 */
function collapseSeries(db: Db, libraryId: string, matchingBookIds: Set<string>) {
  const rows = db
    .prepare(
      `SELECT bs.id AS bsId, bs.bookId, bs.sequence, s.id AS seriesId, s.name, s.nameIgnorePrefix, li.id AS itemId,
              (SELECT count(*) FROM bookSeries x WHERE x.seriesId = s.id) AS numBooks
       FROM bookSeries bs JOIN series s ON s.id = bs.seriesId JOIN libraryItems li ON li.mediaId = bs.bookId
       WHERE s.libraryId = ? ORDER BY CAST(bs.sequence AS FLOAT) ASC NULLS LAST, bs.rowid ASC`
    )
    .all(libraryId) as {
    bsId: string
    bookId: string
    sequence: string | null
    seriesId: string
    name: string | null
    nameIgnorePrefix: string | null
    itemId: string
    numBooks: number
  }[]

  // Group by series in order of first appearance, as Sequelize does with a flat ordered result.
  const series = new Map<string, typeof rows>()
  for (const r of rows) {
    if (!matchingBookIds.has(r.bookId)) continue
    const list = series.get(r.seriesId)
    if (list) list.push(r)
    else series.set(r.seriesId, [r])
  }

  const include = new Set<string>()
  let exclude = new Set<string>()
  const representatives = new Map<string, CollapsedSeries & { bsId: string }>()
  for (const books of series.values()) {
    let found = false
    for (const book of books) {
      if (!found && !include.has(book.bookId)) {
        include.add(book.bookId)
        representatives.set(book.bsId, {
          bsId: book.bsId,
          id: book.seriesId,
          name: book.name,
          nameIgnorePrefix: book.nameIgnorePrefix,
          sequence: book.sequence,
          numBooks: book.numBooks,
          libraryItemIds: books.map((b) => b.itemId)
        })
        exclude.delete(book.bookId)
        found = true
      } else if (!exclude.has(book.bookId) && !include.has(book.bookId)) {
        exclude.add(book.bookId)
      }
    }
  }
  return { exclude, representatives }
}

export function queryBooks(db: Db, q: BookQuery): { rows: BookQueryRow[]; count: number } {
  let collapse = !!q.collapseSeries
  if (q.filterGroup === 'series' && collapse) collapse = false
  const sortBy = q.filterGroup !== 'series' && q.sortBy === 'sequence' ? 'media.metadata.title' : q.sortBy
  const query = { ...q, sortBy }
  const built = buildFilter(query)

  let representatives = new Map<string, CollapsedSeries & { bsId: string }>()
  let displayTitle = ''
  if (collapse) {
    // Which books count as a series' members. Upstream (getCollapseSeriesBooksToExclude) uses the full filter, except
    // for a progress filter, where only four values narrow the members and the user's permissions are not applied,
    // and for "missing authors", also without permissions.
    let membersFilter = built
    if (q.filterGroup === 'progress') {
      const narrows = ['not-finished', 'not-started', 'finished', 'in-progress'].includes(q.filterValue ?? '')
      membersFilter = buildFilter(narrows ? query : { ...query, filterGroup: null, filterValue: null }, false)
    } else if (q.filterGroup === 'missing' && q.filterValue === 'authors') {
      membersFilter = buildFilter(query, false)
    }
    const matching = new Set(
      db.prepare(`SELECT DISTINCT b.id FROM ${membersFilter.from}${whereClause(membersFilter.where)}`).pluck().all(...membersFilter.params) as string[]
    )
    const collapsed = collapseSeries(db, q.libraryId, matching)
    representatives = collapsed.representatives
    if (collapsed.exclude.size) {
      built.where.push(`b.id NOT IN (${[...collapsed.exclude].map(() => '?').join(', ')})`)
      built.params.push(...collapsed.exclude)
    }
    const bsIds = [...representatives.keys()]
    const nameCol = q.sortingIgnorePrefix ? 's.nameIgnorePrefix' : 's.name'
    const titleCol = q.sortingIgnorePrefix ? 'li.titleIgnorePrefix' : 'li.title'
    displayTitle = `, IFNULL((SELECT ${nameCol} FROM bookSeries AS bs2, series AS s WHERE bs2.seriesId = s.id AND bs2.bookId = b.id AND bs2.id IN (${bsIds
      .map((id) => `'${id.replace(/'/g, "''")}'`)
      .join(', ')})), ${titleCol}) AS display_title`
  }

  const whereSql = whereClause(built.where)
  const count = db.prepare(`SELECT count(DISTINCT b.id) FROM ${built.from}${whereSql}`).pluck().get(...built.params) as number

  const seriesCols = built.seriesJoined ? ', fs.id AS fsId, fs.name AS fsName, fbs.sequence AS fsSequence' : ''
  const sql = `SELECT li.id AS itemId, b.id AS bookId${seriesCols}${displayTitle} FROM ${built.from}${whereSql} ORDER BY ${orderBy(query, built, collapse).join(', ')} LIMIT ?, ?`
  const params = [...built.params, q.offset ?? 0, q.limit || 10000000000000]
  const raw = db.prepare(sql).all(...params) as { itemId: string; bookId: string; fsId?: string; fsName?: string | null; fsSequence?: string | null }[]

  // A book's collapsed series: the first of its series that represents one.
  let bookToRep = new Map<string, CollapsedSeries>()
  if (collapse && representatives.size) {
    const reps = db
      .prepare(`SELECT id, bookId FROM bookSeries WHERE id IN (${[...representatives.keys()].map(() => '?').join(', ')}) ORDER BY createdAt, rowid`)
      .all(...representatives.keys()) as { id: string; bookId: string }[]
    for (const r of reps) {
      if (bookToRep.has(r.bookId)) continue
      const { bsId: _ignored, ...rep } = representatives.get(r.id)!
      bookToRep.set(r.bookId, rep)
    }
  }

  const rows = raw.map((r) => {
    const row: BookQueryRow = { itemId: r.itemId, bookId: r.bookId }
    if (r.fsId) row.filterSeries = { id: r.fsId, name: r.fsName ?? null, sequence: r.fsSequence || null }
    const rep = bookToRep.get(r.bookId)
    if (rep) row.collapsedSeries = rep
    return row
  })
  return { rows, count }
}
