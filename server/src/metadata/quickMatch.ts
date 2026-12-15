// TaleVault Server: an Audiobookshelf-compatible server.
// Ported from Audiobookshelf's Scanner.quickMatchLibraryItem, quickMatchBookBuildUpdatePayload,
// quickMatchPodcastBuildUpdatePayload and matchLibraryItems (https://github.com/advplyr/audiobookshelf), GPL-3.0.
// Changes: raw SQL in place of Sequelize.
import { randomUUID } from 'node:crypto'
import type { Ctx } from '../context.js'
import { parseJson, toDbDate } from '../db/values.js'
import { downloadCoverFromUrl } from '../covers.js'
import {
  checkRemoveAuthorsWithNoBooks,
  checkRemoveEmptySeries,
  findOrCreateAuthor,
  findOrCreateSeries,
  saveMetadataFile,
  touchItem
} from '../models/itemWrites.js'
import { authorToOldJSON, canAccessItem, itemToOldJSONExpanded, loadItem, loadItems, seriesToOldJSON, type LoadedBook, type LoadedItem, type LoadedPodcast } from '../models/media.js'
import { quickMatchPodcastEpisodes, type PodcastItem } from '../podcasts/matchEpisodes.js'
import { LibraryScan } from '../scanner/scanLog.js'
import { bookFinder, podcastFinder, type BookMatch, type PodcastSearchResult } from './abs.js'

/* eslint-disable @typescript-eslint/no-explicit-any */
export interface QuickMatchOptions {
  provider?: string
  title?: string
  author?: string
  isbn?: string
  asin?: string
  overrideCover?: boolean
  overrideDetails?: boolean
}
export type QuickMatchResult = { warning: string } | { updated: boolean; libraryItem: Record<string, unknown> }

/** A media column change for the in-memory model, as Sequelize's set() records it: arrays always count. */
type Changes = Record<string, unknown>
const isChange = (current: unknown, value: unknown) => (value !== null && typeof value === 'object') || value !== current

const BOOK_DETAIL_KEYS = ['title', 'subtitle', 'description', 'narrator', 'publisher', 'publishedYear', 'genres', 'tags', 'language', 'explicit', 'abridged', 'asin', 'isbn']
const BOOK_JSON_COLUMNS = new Set(['narrators', 'genres', 'tags'])
const BOOK_BOOL_COLUMNS = new Set(['explicit', 'abridged'])

/** The book's value for a key, as upstream's Book model holds it (booleans as booleans, JSON parsed). */
function bookValue(book: LoadedBook, key: string): unknown {
  if (key === 'narrators') return book.narrators
  if (key === 'genres') return book.genres
  if (key === 'tags') return book.tags
  const v = (book.row as unknown as Record<string, unknown>)[key]
  if (BOOK_BOOL_COLUMNS.has(key)) return !!v
  return v
}

const splitList = (s: string) =>
  s
    .split(',')
    .map((v) => v.trim())
    .filter((v) => !!v)

export class QuickMatcher {
  constructor(private readonly ctx: Ctx) {}

  async quickMatchLibraryItem(item: LoadedItem, options: QuickMatchOptions = {}): Promise<QuickMatchResult> {
    const { ctx } = this
    const provider = options.provider || 'google'
    const media = item.media
    const searchTitle = options.title || media.row.title || ''
    const searchAuthor = options.author || (media.kind === 'book' ? media.authors.map((a) => a.name).join(', ') : '')

    if (options.overrideCover === undefined && options.overrideDetails === undefined && ctx.settings().scannerPreferMatchedMetadata) {
      options.overrideCover = true
      options.overrideDetails = true
    }

    const changes: Changes = {}
    let hasUpdated = false
    let rawPodcastIds: Record<string, unknown> | null = null
    /** Series given no sequence by the match: upstream's in-memory model has it undefined, so its JSON leaves it out. */
    const unsequenced = new Set<string>()

    if (media.kind === 'book') {
      const searchISBN = options.isbn || media.row.isbn
      const searchASIN = options.asin || media.row.asin
      const results = await bookFinder.search({ media: { duration: media.row.duration } }, provider, searchTitle, searchAuthor, searchISBN, searchASIN, { maxFuzzySearches: 2 })
      if (!results.length) return { warning: `No ${provider} match found` }
      const matchData = results[0]!

      if (matchData.cover && (!media.row.coverPath || options.overrideCover) && (await this.matchCover(item, matchData.cover, changes))) hasUpdated = true

      const built = this.bookBuildUpdatePayload(item, media, matchData, options, unsequenced)
      for (const [key, value] of Object.entries(built.updatePayload)) {
        if (isChange(bookValue(media, key), value)) changes[key] = value
      }
      if (built.hasSeriesUpdates || built.hasAuthorUpdates) hasUpdated = true
    } else {
      const results = (await podcastFinder.search(searchTitle)) as PodcastSearchResult[]
      if (!results.length) return { warning: `No ${provider} match found` }
      const matchData = results[0]!

      if (matchData.cover && (!media.row.coverPath || options.overrideCover) && (await this.matchCover(item, matchData.cover, changes))) hasUpdated = true

      const updatePayload = this.podcastBuildUpdatePayload(media, matchData, options)
      for (const [key, value] of Object.entries(updatePayload)) {
        // Upstream's set() drops keys that aren't columns of its Podcast model (itunesPageUrl, imageUrl, feedUrl).
        if (!PODCAST_COLUMNS.has(key)) continue
        const current = key === 'genres' ? media.genres : (media.row as unknown as Record<string, unknown>)[key]
        if (isChange(current, value)) changes[key] = value
      }
      // iTunes ids are numbers. The column is text, but upstream answers with the model it just set.
      rawPodcastIds = {}
      for (const key of ['itunesId', 'itunesArtistId']) if (key in changes) rawPodcastIds[key] = changes[key]
    }

    if (Object.keys(changes).some((k) => k !== 'coverPath')) hasUpdated = true

    if (hasUpdated) {
      if (media.kind === 'podcast' && media.row.feedURL) await quickMatchPodcastEpisodes(ctx, item as PodcastItem, !!options.overrideDetails)
      this.saveMedia(media, changes)
      touchItem(ctx.db, item.row.id)
      saveMetadataFile(ctx, item.row.id)
    }

    const fresh = loadItem(ctx.db, item.row.id) ?? item
    const json = itemToOldJSONExpanded(fresh, { sortingPrefixes: ctx.settings().sortingPrefixes }) as Record<string, any>
    if (rawPodcastIds && Object.keys(rawPodcastIds).length) Object.assign(json.media.metadata, rawPodcastIds)
    for (const se of json.media.metadata.series ?? []) if (unsequenced.has(se.id)) delete se.sequence
    if (hasUpdated) ctx.sockets.emitter('item_updated', json, (u) => canAccessItem(u, fresh))
    return { updated: hasUpdated, libraryItem: json }
  }

  /** Downloads the match's cover (upstream: CoverManager.downloadCoverFromUrlNew); true when it was saved. */
  private async matchCover(item: LoadedItem, url: string, changes: Changes): Promise<boolean> {
    const result = await downloadCoverFromUrl(this.ctx, url, item.row)
    if ('error' in result) {
      this.ctx.log.warn(`[Scanner] Match cover "${url}" failed to use: ${result.error}`)
      return false
    }
    changes.coverPath = result.cover
    return true
  }

  private saveMedia(media: LoadedBook | LoadedPodcast, changes: Changes) {
    const keys = Object.keys(changes)
    if (!keys.length) return
    const table = media.kind === 'book' ? 'books' : 'podcasts'
    const values = keys.map((k) => {
      const v = changes[k]
      if (BOOK_JSON_COLUMNS.has(k)) return JSON.stringify(v)
      if (typeof v === 'boolean') return v ? 1 : 0
      // All the columns matched into are text: SQLite would keep a bound double's ".0".
      if (typeof v === 'number') return String(v)
      return v
    })
    this.ctx.db.prepare(`UPDATE ${table} SET ${keys.map((k) => `"${k}" = ?`).join(', ')}, updatedAt = ? WHERE id = ?`).run(...values, toDbDate(), media.row.id)
  }

  /** quickMatchPodcastBuildUpdatePayload */
  private podcastBuildUpdatePayload(media: LoadedPodcast, matchData: PodcastSearchResult, options: QuickMatchOptions) {
    const updatePayload: Record<string, unknown> = {}
    const transformed: Record<string, unknown> = {
      title: matchData.title || null,
      author: matchData.artistName || null,
      genres: matchData.genres || [],
      itunesId: matchData.id || null,
      itunesPageUrl: matchData.pageUrl || null,
      itunesArtistId: matchData.artistId || null,
      releaseDate: matchData.releaseDate || null,
      imageUrl: matchData.cover || null,
      feedUrl: matchData.feedUrl || null,
      description: matchData.descriptionPlain || null
    }
    const row = media.row as unknown as Record<string, unknown>
    for (const key in transformed) {
      const value = transformed[key]
      if (!value) continue
      if (key === 'genres') {
        if (!media.genres.length || options.overrideDetails) {
          updatePayload[key] = Array.isArray(value) ? [...value] : splitList(String(value))
        }
      } else if (row[key] !== value && (!row[key] || options.overrideDetails)) {
        updatePayload[key] = value
      }
    }
    return updatePayload
  }

  /** quickMatchBookBuildUpdatePayload: media fields to set; authors and series are written here. */
  private bookBuildUpdatePayload(item: LoadedItem, book: LoadedBook, matchData: BookMatch, options: QuickMatchOptions, unsequenced: Set<string>) {
    const { ctx } = this
    const { db } = ctx
    const libraryId = item.row.libraryId
    const updatePayload: Record<string, unknown> = {}

    for (const key in matchData) {
      const value = matchData[key] as any
      if (!value || !BOOK_DETAIL_KEYS.includes(key)) continue
      if (key === 'narrator') {
        if (!book.narrators?.length || options.overrideDetails) updatePayload.narrators = splitList(value)
      } else if (key === 'genres') {
        if (!book.genres.length || options.overrideDetails) {
          if (!Array.isArray(value)) ctx.log.warn(`[Scanner] quickMatch genres is not an array ${value}`)
          updatePayload.genres = Array.isArray(value) ? [...value] : splitList(value)
        }
      } else if (key === 'tags') {
        if (!book.tags.length || options.overrideDetails) updatePayload.tags = Array.isArray(value) ? [...value] : splitList(value)
      } else if (!bookValue(book, key) || options.overrideDetails) {
        updatePayload[key] = value
      }
    }

    // Authors
    let hasAuthorUpdates = false
    const authorName = book.authors.map((a) => a.name).join(', ')
    if (matchData.author && (!authorName || options.overrideDetails)) {
      const matchAuthors = Array.isArray(matchData.author) ? matchData.author : splitList(matchData.author)
      matchData.author = matchAuthors
      const authorIdsRemoved: string[] = []
      for (const name of matchAuthors) {
        const existing = book.authors.find((a) => (a.name ?? '').toLowerCase() === name.toLowerCase())
        if (!existing) {
          const { author, created } = findOrCreateAuthor(db, name, libraryId)
          if (created) ctx.sockets.emitter('author_added', authorToOldJSON(author))
          db.prepare('INSERT INTO bookAuthors (id, createdAt, bookId, authorId) VALUES (?, ?, ?, ?)').run(randomUUID(), toDbDate(), book.row.id, author.id)
          ctx.log.info(`[Scanner] quickMatchBookBuildUpdatePayload: Added author "${author.name}" to "${book.row.title}"`)
          book.authors.push(author)
          hasAuthorUpdates = true
        }
        const removed = book.authors.filter((a) => !matchAuthors.find((ma) => ma.toLowerCase() === (a.name ?? '').toLowerCase()))
        if (removed.length) {
          for (const author of removed) {
            db.prepare('DELETE FROM bookAuthors WHERE authorId = ? AND bookId = ?').run(author.id, book.row.id)
            book.authors = book.authors.filter((a) => a.id !== author.id)
            authorIdsRemoved.push(author.id)
          }
          hasAuthorUpdates = true
        }
      }
      if (authorIdsRemoved.length) checkRemoveAuthorsWithNoBooks(ctx, authorIdsRemoved)
    }

    // Series
    let hasSeriesUpdates = false
    if (matchData.series && (!book.series.length || options.overrideDetails)) {
      const matchSeries = Array.isArray(matchData.series) ? matchData.series : [{ series: matchData.series, sequence: matchData.sequence }]
      matchData.series = matchSeries
      const seriesIdsRemoved: string[] = []
      for (const m of matchSeries) {
        const existing = book.series.find((s) => (s.series.name ?? '').toLowerCase() === m.series.toLowerCase())
        if (existing) {
          // A match without a sequence clears it (and, as upstream, counts as a change even when it was unset).
          if (existing.sequence !== m.sequence) {
            db.prepare('UPDATE bookSeries SET sequence = ? WHERE id = ?').run(m.sequence ?? null, existing.bookSeriesId)
            existing.sequence = m.sequence ?? null
            if (m.sequence === undefined) unsequenced.add(existing.series.id)
            hasSeriesUpdates = true
          }
        } else {
          const prefixes = ctx.settings().sortingPrefixes
          const before = db.prepare('SELECT 1 FROM series WHERE lower(name) = ? AND libraryId = ?').get(m.series.toLowerCase(), libraryId)
          const series = findOrCreateSeries(db, m.series, libraryId, prefixes)
          if (!before) ctx.sockets.emitter('series_added', seriesToOldJSON(series, { sortingPrefixes: prefixes }))
          const bookSeriesId = randomUUID()
          db.prepare('INSERT INTO bookSeries (id, sequence, createdAt, bookId, seriesId) VALUES (?, ?, ?, ?, ?)').run(bookSeriesId, m.sequence ?? null, toDbDate(), book.row.id, series.id)
          book.series.push({ series, sequence: m.sequence ?? null, bookSeriesId })
          if (m.sequence === undefined) unsequenced.add(series.id)
          hasSeriesUpdates = true
        }
        const removed = book.series.filter((s) => !matchSeries.find((ms) => ms.series.toLowerCase() === (s.series.name ?? '').toLowerCase()))
        if (removed.length) {
          for (const s of removed) {
            db.prepare('DELETE FROM bookSeries WHERE id = ?').run(s.bookSeriesId)
            book.series = book.series.filter((x) => x.series.id !== s.series.id)
            seriesIdsRemoved.push(s.series.id)
          }
          hasSeriesUpdates = true
        }
      }
      if (seriesIdsRemoved.length) checkRemoveEmptySeries(ctx, seriesIdsRemoved)
    }

    return { updatePayload, hasSeriesUpdates, hasAuthorUpdates }
  }

  /** Scanner.matchLibraryItems: quick matches every book in a library with its provider (GET /libraries/:id/matchall). */
  async matchLibraryItems(libraryId: string) {
    const { ctx } = this
    const library = ctx.db.prepare('SELECT id, name, mediaType, provider, settings FROM libraries WHERE id = ?').get(libraryId) as
      | { id: string; name: string; mediaType: string; provider: string | null; settings: string | null }
      | undefined
    if (!library) return
    if (library.mediaType === 'podcast') {
      ctx.log.error('[Scanner] matchLibraryItems: Match all not supported for podcasts yet')
      return
    }
    if (!ctx.scanner.beginLibraryJob(library.id)) {
      ctx.log.error(`[Scanner] Library "${library.name}" is already scanning`)
      return
    }
    const settings = parseJson<{ skipMatchingMediaWithAsin?: boolean; skipMatchingMediaWithIsbn?: boolean }>(library.settings, {})
    const libraryScan = new LibraryScan(ctx.log, { id: library.id, name: library.name, mediaType: library.mediaType })
    libraryScan.type = 'match'
    const task = ctx.tasks.createAndAddTask(
      'library-match-all',
      { text: `Matching books in "${library.name}"`, key: 'MessageTaskMatchingBooksInLibrary', subs: [library.name] },
      null,
      true,
      { libraryId: library.id }
    )
    const limit = 100
    let offset = 0
    let isCanceled = false
    try {
      for (;;) {
        const ids = ctx.db.prepare('SELECT id FROM libraryItems WHERE libraryId = ? ORDER BY createdAt ASC LIMIT ? OFFSET ?').pluck().all(library.id, limit, offset) as string[]
        if (!ids.length) break
        offset += limit
        const items = loadItems(ctx.db, ids, { episodes: true })
        const byId = new Map(items.map((i) => [i.row.id, i]))
        for (const id of ids) {
          const item = byId.get(id)
          if (!item || item.media.kind !== 'book') continue
          if (item.media.row.asin && settings.skipMatchingMediaWithAsin) continue
          if (item.media.row.isbn && settings.skipMatchingMediaWithIsbn) continue
          const result = await this.quickMatchLibraryItem(item, { provider: library.provider ?? undefined })
          if ('warning' in result) ctx.log.warn(`[Scanner] matchLibraryItems: Match warning ${result.warning} for library item "${item.media.row.title}"`)
          else if (result.updated) libraryScan.resultsUpdated++
          if (ctx.scanner.isLibraryJobCanceled(library.id)) {
            isCanceled = true
            break
          }
        }
        if (isCanceled || ids.length !== limit) break
      }
      libraryScan.setComplete()
      if (offset === 0) {
        ctx.log.error(`[Scanner] matchLibraryItems: Library has no items ${library.id}`)
        task.setFailed({ text: 'No items found', key: 'MessageNoItemsFound' })
      } else {
        task.data.scanResults = libraryScan.scanResults
        if (isCanceled) task.setFinished({ text: 'Task canceled by user', key: 'MessageTaskCanceledByUser' })
        else task.setFinished(null, true)
      }
    } catch (err) {
      ctx.log.error(`[Scanner] matchLibraryItems failed: ${(err as Error).message}`)
      task.setFailed({ text: 'Failed', key: 'MessageTaskFailed' })
    } finally {
      ctx.scanner.endLibraryJob(library.id)
      ctx.tasks.taskFinished(task)
    }
  }
}

const PODCAST_COLUMNS = new Set(['title', 'author', 'genres', 'itunesId', 'itunesArtistId', 'releaseDate', 'description'])
