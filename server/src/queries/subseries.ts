import type { Db } from '../db/index.js'
import { canAccessItem, itemToOldJSONMinified, loadItems, type LoadedBook, type LoadedItem, type SerialiseOpts } from '../models/media.js'
import type { User } from '../models/user.js'
import { getTitlePrefixAtEnd, naturalSortAsc, naturalSortBy, type SortKey } from '../util/text.js'

/**
 * A series page with "collapse series" on: books that also belong to another series (a sub-series) are shown once,
 * as that sub-series. Ported from upstream's libraryHelpers.handleCollapseSubseries (GPL-3.0), sorting included.
 */

const VALID_SORTS = new Set(['addedAt', 'size', 'birthtimeMs', 'mtimeMs', 'media.duration', 'media.metadata.publishedYear', 'media.metadata.authorName', 'media.metadata.authorNameLF', 'media.metadata.title', 'sequence', 'progress', 'progress.createdAt', 'progress.finishedAt', 'random'])

interface SubSeries {
  id: string
  name: string | null
  nameIgnorePrefix: string | null | undefined
  books: { id: string; sequence: string | null; filterSeriesSequence: string | null }[]
}

type Entry = { item: LoadedItem; book: LoadedBook; collapsedSeries?: SubSeries }

export interface SubseriesPayload {
  sortBy?: string
  sortDesc: boolean
  limit: number
  page: number
  total?: number
}

function seriesSequenceList(sequences: string[]): string {
  const ranges: { start: string | number; end: string | number; isNumber: boolean }[] = []
  for (const raw of naturalSortAsc(sequences)) {
    let current: string | number = raw
    const isNumber = /^(\d+|\d+\.\d*|\d*\.\d+)$/.test(raw)
    if (isNumber) current = Number.parseFloat(raw)
    const last = ranges.at(-1)
    if (last && isNumber && last.isNumber && (last.end as number) + 1 == current) last.end = current
    else ranges.push({ start: current, end: current, isNumber })
  }
  return ranges.map((r) => (r.start == r.end ? r.start : `${r.start}-${r.end}`)).join(', ')
}

export function collapseSubseries(db: Db, payload: SubseriesPayload, seriesId: string, user: User, hideSingleBookSeries: boolean, o: SerialiseOpts & { sortingIgnorePrefix: boolean }) {
  if (payload.sortBy && !VALID_SORTS.has(payload.sortBy)) payload.sortBy = undefined

  if (!db.prepare('SELECT 1 FROM series WHERE id = ?').get(seriesId)) {
    payload.total = 0
    return []
  }
  const itemIds = db
    .prepare('SELECT li.id FROM bookSeries bs JOIN libraryItems li ON li.mediaId = bs.bookId WHERE bs.seriesId = ? ORDER BY bs.rowid')
    .pluck()
    .all(seriesId) as string[]
  payload.total = itemIds.length

  let entries: Entry[] = loadItems(db, itemIds)
    .filter((item) => canAccessItem(user, item))
    .map((item) => ({ item, book: item.media as LoadedBook }))

  // collapseBookSeries / getSeriesFromBooks
  const all = new Map<string, SubSeries>()
  for (const { item, book } of entries) {
    for (const s of book.series) {
      const filterSeries = book.series.find((x) => x.series.id === seriesId)
      const abJson = { id: item.row.id, sequence: s.sequence, filterSeriesSequence: filterSeries?.sequence ?? null }
      const existing = all.get(s.series.id)
      if (existing) existing.books.push(abJson)
      else all.set(s.series.id, { id: s.series.id, name: s.series.name, nameIgnorePrefix: getTitlePrefixAtEnd(s.series.name, o.sortingPrefixes), books: [abJson] })
    }
  }
  let subSeries = [...all.values()]
  if (hideSingleBookSeries) subSeries = subSeries.filter((s) => s.books.length > 1)
  for (const s of subSeries) s.books = naturalSortAsc(s.books, (b) => b.sequence)
  subSeries = subSeries.filter((s) => s.id != seriesId)

  const collapsed: Entry[] = []
  for (const e of entries) {
    for (const s of subSeries.filter((s) => s.books[0]!.id == e.item.row.id)) collapsed.push({ ...e, collapsedSeries: s })
    if (!subSeries.some((s) => s.books.some((b) => b.id == e.item.row.id))) collapsed.push(e)
  }
  if (!(collapsed.length == 1 && collapsed[0]!.collapsedSeries)) {
    entries = collapsed
    payload.total = entries.length
  }

  const ignore = o.sortingIgnorePrefix
  const dir = payload.sortDesc ? 'desc' : 'asc'
  const key = <T>(fn: (e: Entry) => T): SortKey<Entry> => (dir === 'asc' ? { asc: fn } : { desc: fn })
  const titleKey = (e: Entry) => (ignore ? e.collapsedSeries?.nameIgnorePrefix || e.book.row.titleIgnorePrefix : e.collapsedSeries?.name || e.book.row.title)
  const sorters: SortKey<Entry>[] = []
  if (!payload.sortBy || payload.sortBy === 'sequence') {
    sorters.push(key((e) => e.book.series.find((s) => s.series.id === seriesId)?.sequence), key(titleKey))
  } else {
    if (payload.sortBy !== 'media.metadata.title') {
      sorters.push({ asc: (e) => (e.collapsedSeries ? (ignore ? e.collapsedSeries.nameIgnorePrefix : e.collapsedSeries.name) : '') })
    }
    const sortBy = payload.sortBy
    sorters.push(
      key((e) => {
        if (sortBy === 'media.metadata.title') return titleKey(e)
        if (sortBy === 'media.metadata.authorName') return e.item.row.authorNamesFirstLast ?? ''
        if (sortBy === 'media.metadata.authorNameLF') return e.item.row.authorNamesLastFirst ?? ''
        // Upstream reads the path off the database model, where only these resolve to a value.
        if (sortBy === 'size') return e.item.row.size ?? ''
        if (sortBy === 'media.duration') return e.book.row.duration ?? ''
        return ''
      })
    )
  }
  entries = naturalSortBy(entries, sorters)

  if (payload.limit) {
    const start = payload.page * payload.limit
    entries = entries.slice(start, start + payload.limit)
  }

  return entries.map((e) => {
    const filtered = e.book.series.find((s) => s.series.id === seriesId)!
    const json = itemToOldJSONMinified(e.item, o)
    json.media.metadata.series = { id: filtered.series.id, name: filtered.series.name, sequence: filtered.sequence }
    if (e.collapsedSeries) {
      const cs = e.collapsedSeries
      json.collapsedSeries = {
        id: cs.id,
        name: cs.name,
        nameIgnorePrefix: cs.nameIgnorePrefix,
        libraryItemIds: cs.books.map((b) => b.id),
        numBooks: cs.books.length,
        seriesSequenceList: seriesSequenceList(cs.books.filter((b) => b.filterSeriesSequence).map((b) => b.filterSeriesSequence!))
      }
    }
    return json
  })
}
