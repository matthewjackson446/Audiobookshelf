// Shelf Server: an Audiobookshelf-compatible server.
// Ported from Audiobookshelf's RssFeedManager and its Feed and FeedEpisode models
// (https://github.com/advplyr/audiobookshelf), GPL-3.0.
// Changes: raw SQL in place of Sequelize. Feeds and episodes are plain objects shaped like the model instances, so
// fields a fresh episode never set stay undefined (as upstream's bulkCreate results) and those read back are null.
import { randomUUID } from 'node:crypto'
import { createRequire } from 'node:module'
import path from 'node:path'
import type { FastifyRequest } from 'fastify'
import type { Ctx } from '../context.js'
import type { Db } from '../db/index.js'
import { fromDbDate, parseJson, toDbDate } from '../db/values.js'
import { type CollectionRow } from '../models/collections.js'
import { bookAuthorName, bookTracks, loadItems, loadItem, type AudioFile, type EpisodeRow, type LoadedBook, type LoadedItem, type SeriesRow } from '../models/media.js'
import { canAccessLibrary } from '../models/user.js'

const require = createRequire(import.meta.url)
const RSS = require('../vendor/abs/rss/index.cjs') as new (data: unknown) => { item(o: unknown): void; xml(): string }

export type FeedEntityType = 'libraryItem' | 'collection' | 'series'

interface FeedRow {
  id: string
  slug: string
  entityType: string
  entityId: string
  entityUpdatedAt: string | null
  serverAddress: string | null
  feedURL: string | null
  imageURL: string | null
  siteURL: string | null
  title: string | null
  description: string | null
  author: string | null
  podcastType: string | null
  language: string | null
  ownerName: string | null
  ownerEmail: string | null
  explicit: number | null
  preventIndexing: number | null
  coverPath: string | null
  createdAt: string
  updatedAt: string
  userId: string | null
}

interface FeedEpisodeRow {
  id: string
  title: string | null
  author: string | null
  description: string | null
  siteURL: string | null
  enclosureURL: string | null
  enclosureType: string | null
  enclosureSize: number | null
  pubDate: string | null
  season: string | null
  episode: string | null
  episodeType: string | null
  duration: number | null
  filePath: string | null
  explicit: number | null
  feedId: string
  createdAt: string
  updatedAt: string
}

/** A feed as upstream's model instance holds it: booleans and dates as values, unset fields undefined. */
export interface Feed {
  id: string
  slug: string
  entityType: string
  entityId: string
  entityUpdatedAt: Date | null
  serverAddress: string | null
  feedURL: string
  imageURL: string
  siteURL: string
  title: string | null
  description: string | null
  author: string | null
  podcastType: string | null
  language?: string | null
  ownerName?: string | null
  ownerEmail?: string | null
  explicit: boolean | null
  preventIndexing?: boolean | null
  coverPath: string | null
  userId: string | null
  createdAt: Date
  updatedAt: Date
  feedEpisodes: FeedEpisode[]
}

export interface FeedEpisode {
  id: string
  title: string | null
  author: string | null
  description: string | null
  siteURL: string
  enclosureURL: string
  enclosureType: string | null | undefined
  enclosureSize: number | null
  pubDate: string | null
  season?: string | null
  episode?: string | null
  episodeType?: string | null
  duration: number | null
  filePath: string
  explicit: boolean | null
}

export interface FeedOptions {
  preventIndexing: boolean
  ownerName: string | null
  ownerEmail: string | null
}

const bool = (v: number | null | undefined) => (v === null || v === undefined ? null : !!v)

function feedFromRow(r: FeedRow, episodes: FeedEpisode[]): Feed {
  return {
    id: r.id,
    slug: r.slug,
    entityType: r.entityType,
    entityId: r.entityId,
    entityUpdatedAt: fromDbDate(r.entityUpdatedAt),
    serverAddress: r.serverAddress,
    feedURL: r.feedURL ?? '',
    imageURL: r.imageURL ?? '',
    siteURL: r.siteURL ?? '',
    title: r.title,
    description: r.description,
    author: r.author,
    podcastType: r.podcastType,
    language: r.language,
    ownerName: r.ownerName,
    ownerEmail: r.ownerEmail,
    explicit: bool(r.explicit),
    preventIndexing: bool(r.preventIndexing),
    coverPath: r.coverPath,
    userId: r.userId,
    createdAt: fromDbDate(r.createdAt)!,
    updatedAt: fromDbDate(r.updatedAt)!,
    feedEpisodes: episodes
  }
}

function episodeFromRow(r: FeedEpisodeRow): FeedEpisode {
  return {
    id: r.id,
    title: r.title,
    author: r.author,
    description: r.description,
    siteURL: r.siteURL ?? '',
    enclosureURL: r.enclosureURL ?? '',
    enclosureType: r.enclosureType,
    enclosureSize: r.enclosureSize,
    pubDate: r.pubDate,
    season: r.season,
    episode: r.episode,
    episodeType: r.episodeType,
    duration: r.duration,
    filePath: r.filePath ?? '',
    explicit: bool(r.explicit)
  }
}

// ---------- JSON ----------

function episodeToOldJSON(e: FeedEpisode) {
  return {
    id: e.id,
    title: e.title,
    description: e.description,
    enclosure: { url: e.enclosureURL, size: e.enclosureSize, type: e.enclosureType },
    pubDate: e.pubDate,
    link: e.siteURL,
    author: e.author,
    explicit: e.explicit,
    duration: e.duration,
    season: e.season,
    episode: e.episode,
    episodeType: e.episodeType,
    fullPath: e.filePath
  }
}

export function feedToOldJSON(f: Feed) {
  return {
    id: f.id,
    slug: f.slug,
    userId: f.userId,
    entityType: f.entityType,
    entityId: f.entityId,
    entityUpdatedAt: f.entityUpdatedAt?.valueOf() || null,
    coverPath: f.coverPath || null,
    meta: {
      title: f.title,
      description: f.description,
      author: f.author,
      imageUrl: f.imageURL,
      feedUrl: f.feedURL,
      link: f.siteURL,
      explicit: f.explicit,
      type: f.podcastType,
      language: f.language,
      preventIndexing: f.preventIndexing,
      ownerName: f.ownerName,
      ownerEmail: f.ownerEmail
    },
    serverAddress: f.serverAddress,
    feedUrl: f.feedURL,
    episodes: f.feedEpisodes.map(episodeToOldJSON),
    createdAt: f.createdAt.valueOf(),
    updatedAt: f.updatedAt.valueOf()
  }
}

export function feedToOldJSONMinified(f: Pick<Feed, 'id' | 'entityType' | 'entityId' | 'feedURL' | 'title' | 'description' | 'preventIndexing' | 'ownerName' | 'ownerEmail'>) {
  return {
    id: f.id,
    entityType: f.entityType,
    entityId: f.entityId,
    feedUrl: f.feedURL,
    meta: { title: f.title, description: f.description, preventIndexing: f.preventIndexing, ownerName: f.ownerName, ownerEmail: f.ownerEmail }
  }
}

// ---------- XML ----------

function episodeRSSData(e: FeedEpisode, hostPrefix: string) {
  const customElements: Record<string, unknown>[] = [
    { 'itunes:author': e.author || null },
    { 'itunes:duration': Math.round(Number(e.duration)) },
    { 'itunes:explicit': !!e.explicit },
    { 'itunes:episodeType': e.episodeType || null },
    { 'itunes:season': e.season || null },
    { 'itunes:episode': e.episode || null }
  ].filter((element) => Object.values(element)[0] !== null)
  if (e.description) customElements.push({ 'itunes:summary': { _cdata: e.description } })
  return {
    title: e.title,
    description: e.description || '',
    url: `${hostPrefix}${e.siteURL}`,
    guid: `${hostPrefix}${e.enclosureURL}`,
    author: e.author,
    date: e.pubDate,
    enclosure: { url: `${hostPrefix}${e.enclosureURL}`, type: e.enclosureType, size: e.enclosureSize },
    custom_elements: customElements
  }
}

export function buildFeedXml(f: Feed, hostPrefix: string): string {
  const customElements: Record<string, unknown>[] = [
    { language: f.language || 'en' },
    { author: f.author || 'advplyr' },
    { 'itunes:author': f.author || 'advplyr' },
    { 'itunes:type': f.podcastType || 'serial' },
    { 'itunes:image': { _attr: { href: `${hostPrefix}${f.imageURL}` } } },
    { 'itunes:explicit': !!f.explicit }
  ]
  if (f.description) customElements.push({ 'itunes:summary': { _cdata: f.description } })
  const owners: Record<string, unknown>[] = []
  if (f.ownerName || f.author) owners.push({ 'itunes:name': f.ownerName || f.author })
  if (f.ownerEmail) owners.push({ 'itunes:email': f.ownerEmail })
  if (owners.length) customElements.push({ 'itunes:owner': owners })
  if (f.preventIndexing) customElements.push({ 'itunes:block': 'yes' }, { 'googleplay:block': 'yes' })

  const rss = new RSS({
    title: f.title,
    description: f.description || '',
    generator: 'Audiobookshelf',
    feed_url: `${hostPrefix}${f.feedURL}`,
    site_url: `${hostPrefix}${f.siteURL}`,
    image_url: `${hostPrefix}${f.imageURL}`,
    custom_namespaces: {
      itunes: 'http://www.itunes.com/dtds/podcast-1.0.dtd',
      podcast: 'https://podcastindex.org/namespace/1.0',
      googleplay: 'http://www.google.com/schemas/play-podcasts/1.0'
    },
    custom_elements: customElements
  })
  for (const ep of f.feedEpisodes) rss.item(episodeRSSData(ep, hostPrefix))
  return rss.xml()
}

// ---------- Building feeds from entities ----------

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const pad = (n: number) => String(n).padStart(2, '0')
/** date.format(d, 'ddd, DD MMM YYYY HH:mm:ss [GMT]'): local time, labelled GMT, as upstream writes it. */
function audiobookPubDate(d: Date): string {
  return `${DAYS[d.getDay()]}, ${pad(d.getDate())} ${MONTHS[d.getMonth()]} ${d.getFullYear()} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())} GMT`
}

function feedImageURL(slug: string, coverPath: string | null | undefined, entityUpdatedAt: Date | null): string {
  if (!coverPath) return '/Logo.png'
  const cacheBuster = entityUpdatedAt != null ? `?ts=${entityUpdatedAt.valueOf()}` : ''
  return `/feed/${slug}/cover${path.extname(coverPath)}${cacheBuster}`
}

type FeedObj = Omit<Feed, 'id' | 'createdAt' | 'updatedAt' | 'feedEpisodes'>
const maxDate = (a: Date, b: Date | null) => (b && b > a ? b : a)

/** A book with its library item, as upstream's BookExpandedWithLibraryItem. */
interface BookWithItem {
  book: LoadedBook
  item: LoadedItem
}
const includedAudioFiles = (b: LoadedBook) => b.audioFiles.filter((af) => !af.exclude)

function feedObjForLibraryItem(userId: string | null, item: LoadedItem, slug: string, serverAddress: string | null, options: FeedOptions | null): FeedObj {
  let entityUpdatedAt = fromDbDate(item.row.updatedAt)!
  const media = item.media
  if (media.kind === 'podcast') {
    for (const ep of media.episodes ?? []) entityUpdatedAt = maxDate(entityUpdatedAt, fromDbDate(ep.updatedAt))
  } else {
    entityUpdatedAt = maxDate(entityUpdatedAt, fromDbDate(media.row.updatedAt))
  }
  const obj: FeedObj = {
    slug,
    entityType: 'libraryItem',
    entityId: item.row.id,
    entityUpdatedAt,
    serverAddress,
    feedURL: `/feed/${slug}`,
    imageURL: feedImageURL(slug, media.row.coverPath, entityUpdatedAt),
    siteURL: `/item/${item.row.id}`,
    title: media.row.title,
    description: media.row.description,
    author: media.kind === 'podcast' ? media.row.author : bookAuthorName(media),
    podcastType: media.kind === 'podcast' ? media.row.podcastType : 'serial',
    language: media.row.language,
    explicit: bool(media.row.explicit),
    coverPath: media.row.coverPath,
    userId
  }
  if (options) Object.assign(obj, options)
  return obj
}

function feedObjForBooks(
  entityType: 'collection' | 'series',
  entity: { id: string; name: string | null; description: string | null; updatedAt: string },
  books: BookWithItem[],
  userId: string | null,
  slug: string,
  serverAddress: string | null,
  options: FeedOptions | null
): { obj: FeedObj; booksWithTracks: BookWithItem[] } {
  const booksWithTracks = books.filter((b) => includedAudioFiles(b.book).length)
  let entityUpdatedAt = fromDbDate(entity.updatedAt)!
  for (const b of booksWithTracks) entityUpdatedAt = maxDate(entityUpdatedAt, bookItemUpdatedAt(b))
  const firstBookWithCover = booksWithTracks.find((b) => b.book.row.coverPath)
  const authorNames: string[] = []
  for (const b of booksWithTracks) for (const a of b.book.authors) if (!authorNames.includes(a.name as string)) authorNames.push(a.name as string)
  let author = authorNames.slice(0, 3).join(', ')
  if (authorNames.length > 3) author += ' & more'
  const obj: FeedObj = {
    slug,
    entityType,
    entityId: entity.id,
    entityUpdatedAt,
    serverAddress,
    feedURL: `/feed/${slug}`,
    imageURL: feedImageURL(slug, firstBookWithCover?.book.row.coverPath, entityUpdatedAt),
    siteURL: entityType === 'collection' ? `/collection/${entity.id}` : `/library/${booksWithTracks[0]!.item.row.libraryId}/series/${entity.id}`,
    title: entity.name,
    description: entity.description || '',
    author,
    podcastType: 'serial',
    explicit: booksWithTracks.some((b) => !!b.book.row.explicit),
    coverPath: firstBookWithCover?.book.row.coverPath || null,
    userId
  }
  if (options) Object.assign(obj, options)
  return { obj, booksWithTracks }
}

const bookItemUpdatedAt = (b: BookWithItem) => {
  const itemUpdated = fromDbDate(b.item.row.updatedAt)!
  const bookUpdated = fromDbDate(b.book.row.updatedAt)!
  return itemUpdated > bookUpdated ? itemUpdated : bookUpdated
}

function useChapterTitlesForEpisodes(tracks: { startOffset?: number }[], book: LoadedBook): boolean {
  const chapters = (book.chapters || []) as { start: number }[]
  if (tracks.length !== chapters.length) return false
  for (let i = 0; i < tracks.length; i++) {
    if (Math.abs(chapters[i]!.start - (tracks[i]!.startOffset ?? 0)) >= 1) return false
  }
  return true
}

function episodeFromTrack(
  book: LoadedBook,
  pubDateStart: Date,
  feed: { author: string | null; siteURL: string },
  slug: string,
  track: AudioFile & { startOffset?: number },
  useChapterTitles: boolean,
  offsetIndex: number,
  existingId: string | undefined
): FeedEpisode {
  const id = existingId || randomUUID()
  const filename = track.metadata.filename
  let title: string | null = path.basename(filename, path.extname(filename))
  if (includedAudioFiles(book).length == 1) {
    title = book.row.title
  } else if (useChapterTitles) {
    const chapter = (book.chapters as { start: number; title?: string }[]).find((ch) => Math.abs(ch.start - (track.startOffset ?? 0)) < 1)
    if (chapter?.title) title = chapter.title
  }
  return {
    id,
    title,
    author: feed.author,
    description: book.row.description || '',
    siteURL: feed.siteURL,
    enclosureURL: `/feed/${slug}/item/${id}/media${path.extname(filename)}`,
    enclosureType: track.mimeType,
    enclosureSize: track.metadata.size,
    pubDate: audiobookPubDate(new Date(pubDateStart.valueOf() + offsetIndex * 60000)),
    duration: track.duration,
    filePath: track.metadata.path,
    explicit: bool(book.row.explicit)
  }
}

function episodesForLibraryItem(item: LoadedItem, feed: FeedObj, existing: FeedEpisode[]): FeedEpisode[] {
  const media = item.media
  const findExisting = (p: string) => existing.find((e) => e.filePath === p)?.id
  if (media.kind === 'podcast') {
    const eps = [...(media.episodes ?? [])].filter((e) => e.audioFile)
    const time = (e: EpisodeRow) => new Date(e.pubDate as string).valueOf()
    // Episodic is newest first, serial oldest first. Invalid dates compare as NaN (left in place), as upstream's sort.
    if (feed.podcastType === 'episodic') eps.sort((a, b) => time(b) - time(a))
    else eps.sort((a, b) => time(a) - time(b))
    return eps.map((ep) => {
      const audioFile = parseJson<AudioFile>(ep.audioFile, null as unknown as AudioFile)
      const id = findExisting(audioFile.metadata.path) || randomUUID()
      return {
        id,
        title: ep.title,
        author: feed.author,
        description: ep.description,
        siteURL: feed.siteURL,
        enclosureURL: `/feed/${feed.slug}/item/${id}/media${path.extname(audioFile.metadata.filename)}`,
        enclosureType: audioFile.mimeType,
        enclosureSize: audioFile.metadata.size,
        pubDate: ep.pubDate,
        season: ep.season,
        episode: ep.episode,
        episodeType: ep.episodeType,
        duration: audioFile.duration,
        filePath: audioFile.metadata.path,
        explicit: bool(media.row.explicit)
      }
    })
  }
  const tracks = bookTracks(media, item.row.id)
  const useChapterTitles = useChapterTitlesForEpisodes(tracks, media)
  const createdAt = fromDbDate(item.row.createdAt)!
  return tracks.map((t, i) => episodeFromTrack(media, createdAt, feed, feed.slug, t, useChapterTitles, i, findExisting(t.metadata.path)))
}

function episodesForBooks(books: BookWithItem[], feed: FeedObj, existing: FeedEpisode[]): FeedEpisode[] {
  let earliest: Date | null = null
  for (const b of books) {
    const c = fromDbDate(b.item.row.createdAt)!
    if (!earliest || c < earliest) earliest = c
  }
  const out: FeedEpisode[] = []
  let offsetIndex = 0
  for (const b of books) {
    const tracks = bookTracks(b.book, b.item.row.id)
    const useChapterTitles = useChapterTitlesForEpisodes(tracks, b.book)
    for (const t of tracks) {
      const existingId = existing.find((e) => e.filePath === t.metadata.path)?.id
      out.push(episodeFromTrack(b.book, earliest!, feed, feed.slug, t, useChapterTitles, offsetIndex++, existingId))
    }
  }
  return out
}

// ---------- The manager ----------

export interface CollectionWithBooks {
  row: CollectionRow
  books: BookWithItem[]
}
export interface SeriesWithBooks {
  row: SeriesRow
  books: BookWithItem[]
}

function booksFor(db: Db, bookIds: string[]): BookWithItem[] {
  if (!bookIds.length) return []
  const ids = db
    .prepare(`SELECT id, mediaId FROM libraryItems WHERE mediaId IN (${bookIds.map(() => '?').join(', ')})`)
    .all(...bookIds) as { id: string; mediaId: string }[]
  const itemByBook = new Map(loadItems(db, ids.map((r) => r.id), { episodes: false }).map((i) => [i.media.row.id, i]))
  const out: BookWithItem[] = []
  for (const id of bookIds) {
    const item = itemByBook.get(id)
    if (item && item.media.kind === 'book') out.push({ book: item.media, item })
  }
  return out
}

/** Upstream's Collection.getExpandedById: books in collection order. */
export function collectionWithBooks(db: Db, id: string): CollectionWithBooks | null {
  const row = db.prepare('SELECT * FROM collections WHERE id = ?').get(id) as CollectionRow | undefined
  if (!row) return null
  const bookIds = db.prepare('SELECT bookId FROM collectionBooks WHERE collectionId = ? ORDER BY `order` ASC, rowid').pluck().all(id) as string[]
  return { row, books: booksFor(db, bookIds) }
}

/** Upstream's Series.getExpandedById: books by numeric sequence, unsequenced last. */
export function seriesWithBooks(db: Db, id: string): SeriesWithBooks | null {
  const row = db.prepare('SELECT * FROM series WHERE id = ?').get(id) as SeriesRow | undefined
  if (!row) return null
  const bookIds = db
    .prepare('SELECT bookId FROM bookSeries WHERE seriesId = ? ORDER BY CAST(sequence AS FLOAT) ASC NULLS LAST, rowid')
    .pluck()
    .all(id) as string[]
  return { row, books: booksFor(db, bookIds) }
}

/** The request's origin and base path, as upstream's req.originalHostPrefix. */
export function hostPrefix(req: FastifyRequest, routerBasePath: string): string {
  const xfp = String(req.headers['x-forwarded-proto'] ?? '').toLowerCase()
  const secure = req.protocol === 'https' || xfp === 'https' || xfp.split(',').map((s) => s.trim()).includes('https')
  const prefix = routerBasePath && req.url.startsWith(routerBasePath) ? routerBasePath : ''
  return `${secure ? 'https' : 'http'}://${req.headers.host ?? ''}${prefix}`
}

export function feedOptionsFromRequest(body: Record<string, any>): FeedOptions {
  const details = body.metadataDetails || {}
  if (details.preventIndexing !== false) details.preventIndexing = true
  return {
    preventIndexing: details.preventIndexing,
    ownerName: details.ownerName && typeof details.ownerName === 'string' ? details.ownerName : null,
    ownerEmail: details.ownerEmail && typeof details.ownerEmail === 'string' ? details.ownerEmail : null
  }
}

const FEED_COLUMNS = [
  'slug', 'entityType', 'entityId', 'entityUpdatedAt', 'serverAddress', 'feedURL', 'imageURL', 'siteURL', 'title', 'description', 'author',
  'podcastType', 'language', 'ownerName', 'ownerEmail', 'explicit', 'preventIndexing', 'coverPath', 'userId'
] as const
const EPISODE_COLUMNS = [
  'title', 'author', 'description', 'siteURL', 'enclosureURL', 'enclosureType', 'enclosureSize', 'pubDate', 'season', 'episode', 'episodeType',
  'duration', 'filePath', 'explicit'
] as const

function dbValue(v: unknown): unknown {
  if (v === undefined) return null
  if (v instanceof Date) return toDbDate(v)
  if (typeof v === 'boolean') return v ? 1 : 0
  return v
}

export class RssFeedManager {
  constructor(private readonly ctx: Ctx) {}

  private get db() {
    return this.ctx.db
  }

  /** Removes feeds whose entity is gone (upstream does this at start-up). */
  init() {
    const rows = this.db.prepare('SELECT id, entityId, entityType, title FROM feeds').all() as Pick<FeedRow, 'id' | 'entityId' | 'entityType' | 'title'>[]
    const table: Record<string, string> = { libraryItem: 'libraryItems', collection: 'collections', series: 'series' }
    const remove = rows.filter((r) => !table[r.entityType] || !this.db.prepare(`SELECT 1 FROM ${table[r.entityType]} WHERE id = ?`).get(r.entityId))
    for (const r of remove) this.ctx.log.error(`[RssFeedManager] Removing feed "${r.title}". Entity not found`)
    if (remove.length) {
      this.ctx.log.info(`[RssFeedManager] Removing ${remove.length} invalid feeds`)
      const del = this.db.prepare('DELETE FROM feeds WHERE id = ?')
      for (const r of remove) del.run(r.id)
    }
  }

  /** A feed's episodes as upstream's include reads them: SQLite walks feedEpisodes by primary key, so by id. */
  private episodesOf(feedId: string): FeedEpisode[] {
    return (this.db.prepare('SELECT * FROM feedEpisodes WHERE feedId = ? ORDER BY id').all(feedId) as FeedEpisodeRow[]).map(episodeFromRow)
  }

  private load(where: 'id' | 'slug' | 'entityId', value: string): Feed | null {
    const row = this.db.prepare(`SELECT * FROM feeds WHERE ${where} = ? ORDER BY rowid LIMIT 1`).get(value) as FeedRow | undefined
    return row ? feedFromRow(row, this.episodesOf(row.id)) : null
  }

  findFeedForEntityId(entityId: string): Feed | null {
    return this.load('entityId', entityId)
  }

  findById(id: string): Feed | null {
    return this.load('id', id)
  }

  findBySlug(slug: string): Feed | null {
    return this.load('slug', slug)
  }

  checkExistsBySlug(slug: string): boolean {
    return !!this.db.prepare('SELECT 1 FROM feeds WHERE slug = ?').get(slug)
  }

  getFeeds(): Feed[] {
    return (this.db.prepare('SELECT * FROM feeds ORDER BY rowid').all() as FeedRow[]).map((r) => feedFromRow(r, this.episodesOf(r.id)))
  }

  /** Inserts or updates the episodes (upstream's bulkCreate with updateOnDuplicate) and returns them in that order. */
  private upsertEpisodes(feedId: string, episodes: FeedEpisode[]): FeedEpisode[] {
    const now = toDbDate()
    const cols = EPISODE_COLUMNS.map((c) => `\`${c}\``).join(', ')
    const stmt = this.db.prepare(
      `INSERT INTO feedEpisodes (id, ${cols}, feedId, createdAt, updatedAt) VALUES (?, ${EPISODE_COLUMNS.map(() => '?').join(', ')}, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET ${EPISODE_COLUMNS.map((c) => `\`${c}\` = excluded.\`${c}\``).join(', ')}, updatedAt = excluded.updatedAt`
    )
    for (const e of episodes) stmt.run(e.id, ...EPISODE_COLUMNS.map((c) => dbValue(e[c])), feedId, now, now)
    return episodes
  }

  private create(obj: FeedObj, buildEpisodes: (feed: FeedObj) => FeedEpisode[]): Feed | null {
    try {
      return this.db.transaction(() => {
        const id = randomUUID()
        const now = new Date()
        this.db
          .prepare(`INSERT INTO feeds (id, ${FEED_COLUMNS.map((c) => `\`${c}\``).join(', ')}, createdAt, updatedAt) VALUES (?, ${FEED_COLUMNS.map(() => '?').join(', ')}, ?, ?)`)
          .run(id, ...FEED_COLUMNS.map((c) => dbValue(obj[c as keyof FeedObj])), toDbDate(now), toDbDate(now))
        const episodes = this.upsertEpisodes(id, buildEpisodes(obj))
        return { ...obj, id, createdAt: now, updatedAt: now, feedEpisodes: episodes } as Feed
      })()
    } catch (err) {
      this.ctx.log.error({ err }, `[Feed] Error creating feed for ${obj.entityType} ${obj.entityId}`)
      return null
    }
  }

  private emitOpen(feed: Feed, libraryId: string | null) {
    this.ctx.log.info(`[RssFeedManager] Opened RSS feed "${feed.feedURL}"`)
    this.ctx.sockets.emitter('rss_feed_open', feedToOldJSONMinified(feed), (u) => !!libraryId && canAccessLibrary(u, libraryId))
  }

  openFeedForItem(userId: string, item: LoadedItem, body: Record<string, any>): Feed | null {
    const options = feedOptionsFromRequest(body)
    this.ctx.log.info(`[RssFeedManager] Creating RSS feed for item ${item.row.id} "${item.media.row.title}"`)
    const obj = feedObjForLibraryItem(userId, item, body.slug, body.serverAddress, options)
    const feed = this.create(obj, (f) => episodesForLibraryItem(item, f, []))
    if (feed) this.emitOpen(feed, item.row.libraryId)
    return feed
  }

  openFeedForCollection(userId: string, c: CollectionWithBooks, body: Record<string, any>): Feed | null {
    const options = feedOptionsFromRequest(body)
    this.ctx.log.info(`[RssFeedManager] Creating RSS feed for collection "${c.row.name}"`)
    const { obj, booksWithTracks } = feedObjForBooks('collection', c.row, c.books, userId, body.slug, body.serverAddress, options)
    const feed = this.create(obj, (f) => episodesForBooks(booksWithTracks, f, []))
    if (feed) this.emitOpen(feed, c.row.libraryId)
    return feed
  }

  openFeedForSeries(userId: string, s: SeriesWithBooks, body: Record<string, any>): Feed | null {
    const options = feedOptionsFromRequest(body)
    this.ctx.log.info(`[RssFeedManager] Creating RSS feed for series "${s.row.name}"`)
    const { obj, booksWithTracks } = feedObjForBooks('series', s.row, s.books, userId, body.slug, body.serverAddress, options)
    const feed = this.create(obj, (f) => episodesForBooks(booksWithTracks, f, []))
    if (feed) this.emitOpen(feed, s.row.libraryId)
    return feed
  }

  private entityLibraryId(feed: Pick<Feed, 'entityType' | 'entityId'>): string | null {
    const table: Record<string, string> = { libraryItem: 'libraryItems', collection: 'collections', series: 'series' }
    const t = table[feed.entityType]
    if (!t) return null
    return (this.db.prepare(`SELECT libraryId FROM ${t} WHERE id = ?`).pluck().get(feed.entityId) as string | null | undefined) ?? null
  }

  /** Removes the feed, telling clients that can see its library. */
  handleCloseFeed(feed: Feed | null): boolean {
    if (!feed) return false
    const libraryId = this.entityLibraryId(feed)
    const removed = this.db.prepare('DELETE FROM feeds WHERE id = ?').run(feed.id).changes > 0
    if (libraryId) this.ctx.sockets.emitter('rss_feed_closed', feedToOldJSONMinified(feed), (u) => canAccessLibrary(u, libraryId))
    this.ctx.log.info(`[RssFeedManager] Closed RSS feed "${feed.feedURL}"`)
    return removed
  }

  closeFeedForEntityId(entityId: string): boolean {
    const feed = this.findFeedForEntityId(entityId)
    return feed ? this.handleCloseFeed(feed) : false
  }

  // ---------- Serving ----------

  /** Whether the entity (or its books or episodes) changed since the feed was built. */
  private requiresUpdate(feed: Feed): boolean {
    if (feed.entityType === 'libraryItem') {
      const item = this.db.prepare('SELECT id, updatedAt, mediaId, mediaType FROM libraryItems WHERE id = ?').get(feed.entityId) as
        | { updatedAt: string; mediaId: string; mediaType: string }
        | undefined
      if (!item) throw new Error('Feed entity not found')
      let updated = fromDbDate(item.updatedAt)!
      const mediaUpdated =
        item.mediaType === 'podcast'
          ? (this.db.prepare('SELECT updatedAt FROM podcastEpisodes WHERE podcastId = ? ORDER BY updatedAt DESC LIMIT 1').pluck().get(item.mediaId) as string | undefined)
          : (this.db.prepare('SELECT updatedAt FROM books WHERE id = ?').pluck().get(item.mediaId) as string | undefined)
      updated = maxDate(updated, fromDbDate(mediaUpdated))
      return !!feed.entityUpdatedAt && updated > feed.entityUpdatedAt
    }
    if (feed.entityType === 'collection' || feed.entityType === 'series') {
      const entity = feed.entityType === 'collection' ? collectionWithBooks(this.db, feed.entityId) : seriesWithBooks(this.db, feed.entityId)
      if (!entity) throw new Error('Feed entity not found')
      const totalTracks = entity.books.reduce((t, b) => t + includedAudioFiles(b.book).length, 0)
      if (feed.feedEpisodes.length !== totalTracks) return true
      let updated = fromDbDate(entity.row.updatedAt)!
      for (const b of entity.books) updated = maxDate(updated, bookItemUpdatedAt(b))
      return !!feed.entityUpdatedAt && updated > feed.entityUpdatedAt
    }
    throw new Error('Invalid feed entity type')
  }

  /** Upstream's Feed.updateFeedForEntity: rebuilds the feed's fields and episodes, keeping episode ids by file path. */
  private updateFeedForEntity(feed: Feed): Feed | null {
    let obj: FeedObj
    let build: (f: FeedObj) => FeedEpisode[]
    if (feed.entityType === 'libraryItem') {
      const item = loadItem(this.db, feed.entityId)
      if (!item) return null
      obj = feedObjForLibraryItem(feed.userId, item, feed.slug, feed.serverAddress, null)
      build = (f) => episodesForLibraryItem(item, f, feed.feedEpisodes)
    } else if (feed.entityType === 'collection' || feed.entityType === 'series') {
      const entity = feed.entityType === 'collection' ? collectionWithBooks(this.db, feed.entityId) : seriesWithBooks(this.db, feed.entityId)
      if (!entity) return null
      const built = feedObjForBooks(feed.entityType, entity.row, entity.books, feed.userId, feed.slug, feed.serverAddress, null)
      obj = built.obj
      build = (f) => episodesForBooks(built.booksWithTracks, f, feed.feedEpisodes)
    } else {
      this.ctx.log.error(`[Feed] Invalid entity type ${feed.entityType} for feed ${feed.id}`)
      return null
    }
    try {
      return this.db.transaction(() => {
        const updated: Feed = { ...feed, ...obj }
        const changed = FEED_COLUMNS.filter((c) => {
          const a = dbValue(feed[c as keyof Feed])
          const b = dbValue(updated[c as keyof Feed])
          return a !== b
        })
        if (changed.length) {
          updated.updatedAt = new Date()
          this.db
            .prepare(`UPDATE feeds SET ${changed.map((c) => `\`${c}\` = ?`).join(', ')}, updatedAt = ? WHERE id = ?`)
            .run(...changed.map((c) => dbValue(updated[c as keyof Feed])), toDbDate(updated.updatedAt), feed.id)
        }
        updated.feedEpisodes = this.upsertEpisodes(feed.id, build(updated))
        const keep = new Set(updated.feedEpisodes.map((e) => e.id))
        const remove = feed.feedEpisodes.filter((e) => !keep.has(e.id))
        if (remove.length) {
          this.ctx.log.info(`[Feed] Removing ${remove.length} episodes from feed ${feed.id}`)
          const del = this.db.prepare('DELETE FROM feedEpisodes WHERE id = ?')
          for (const e of remove) del.run(e.id)
        }
        return updated
      })()
    } catch (err) {
      this.ctx.log.error({ err }, `[Feed] Error updating feed ${feed.entityId}`)
      return null
    }
  }

  /** GET /feed/:slug: the feed's XML, rebuilt first when its entity changed. */
  feedXml(slug: string, prefix: string): string | null {
    let feed = this.findBySlug(slug)
    if (!feed) {
      this.ctx.log.warn(`[RssFeedManager] Feed not found ${slug}`)
      return null
    }
    if (this.requiresUpdate(feed)) {
      this.ctx.log.info(`[RssFeedManager] Feed "${feed.title}" requires update - updating feed`)
      feed = this.updateFeedForEntity(feed)
      if (!feed) throw new Error('Feed update failed')
    }
    return buildFeedXml(feed, prefix)
  }
}

/** The first open feed (minified) of each entity, for list responses that attach `rssFeed` only when one is open. */
export function minifiedFeedsFor(db: Db, entityIds: string[]): Map<string, ReturnType<typeof feedToOldJSONMinified>> {
  const out = new Map<string, ReturnType<typeof feedToOldJSONMinified>>()
  for (let i = 0; i < entityIds.length; i += 500) {
    const chunk = entityIds.slice(i, i + 500)
    const rows = db.prepare(`SELECT * FROM feeds WHERE entityId IN (${chunk.map(() => '?').join(', ')}) ORDER BY rowid`).all(...chunk) as FeedRow[]
    for (const r of rows) if (!out.has(r.entityId)) out.set(r.entityId, feedToOldJSONMinified(feedFromRow(r, [])))
  }
  return out
}

/** Sets `rssFeed` on each JSON object whose entity has an open feed. */
export function attachFeeds<T extends { id: string }>(db: Db, list: T[]): T[] {
  const feeds = minifiedFeedsFor(db, list.map((x) => x.id))
  for (const x of list) {
    const f = feeds.get(x.id)
    if (f) (x as Record<string, unknown>).rssFeed = f
  }
  return list
}
