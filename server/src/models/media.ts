import type { Db } from '../db/index.js'
import { dbDateMs, parseJson } from '../db/values.js'
import { getTitlePrefixAtEnd } from '../util/text.js'
import { canAccessItemWithTags, canAccessLibrary, type User } from './user.js'
import { sanitizeHtml, stripAllTags, nameToLastFirst } from '../vendor/abs.js'

/**
 * Library items, books, podcasts, episodes, authors and series: loading them in batches and turning them into the
 * JSON every client reads. Ported from server/models/{LibraryItem,Book,Podcast,PodcastEpisode,Author,Series}.js
 * (GPL-3.0). Method names follow upstream's (toOldJSON, toOldJSONMinified, toOldJSONExpanded).
 */

// ---------- Rows ----------

export interface LibraryItemRow {
  id: string
  ino: string | null
  path: string | null
  relPath: string | null
  mediaId: string
  mediaType: 'book' | 'podcast'
  isFile: number | null
  isMissing: number | null
  isInvalid: number | null
  mtime: string | null
  ctime: string | null
  birthtime: string | null
  size: number | null
  lastScan: string | null
  lastScanVersion: string | null
  libraryFiles: string | null
  extraData: string | null
  title: string | null
  titleIgnorePrefix: string | null
  authorNamesFirstLast: string | null
  authorNamesLastFirst: string | null
  createdAt: string
  updatedAt: string
  libraryId: string
  libraryFolderId: string | null
}

export interface BookRow {
  id: string
  title: string | null
  titleIgnorePrefix: string | null
  subtitle: string | null
  publishedYear: string | null
  publishedDate: string | null
  publisher: string | null
  description: string | null
  isbn: string | null
  asin: string | null
  language: string | null
  explicit: number | null
  abridged: number | null
  coverPath: string | null
  duration: number | null
  narrators: string | null
  audioFiles: string | null
  ebookFile: string | null
  chapters: string | null
  tags: string | null
  genres: string | null
  createdAt: string
  updatedAt: string
}

export interface PodcastRow {
  id: string
  title: string | null
  titleIgnorePrefix: string | null
  author: string | null
  releaseDate: string | null
  feedURL: string | null
  imageURL: string | null
  description: string | null
  itunesPageURL: string | null
  itunesId: string | null
  itunesArtistId: string | null
  language: string | null
  podcastType: string | null
  explicit: number | null
  autoDownloadEpisodes: number | null
  autoDownloadSchedule: string | null
  lastEpisodeCheck: string | null
  maxEpisodesToKeep: number | null
  maxNewEpisodesToDownload: number | null
  coverPath: string | null
  tags: string | null
  genres: string | null
  numEpisodes: number | null
  createdAt: string
  updatedAt: string
}

export interface EpisodeRow {
  id: string
  index: number | null
  season: string | null
  episode: string | null
  episodeType: string | null
  title: string | null
  subtitle: string | null
  description: string | null
  pubDate: string | null
  enclosureURL: string | null
  enclosureSize: number | null
  enclosureType: string | null
  publishedAt: string | null
  audioFile: string | null
  chapters: string | null
  extraData: string | null
  createdAt: string
  updatedAt: string
  podcastId: string
}

export interface AuthorRow {
  id: string
  name: string | null
  lastFirst: string | null
  asin: string | null
  description: string | null
  imagePath: string | null
  createdAt: string
  updatedAt: string
  libraryId: string
}

export interface SeriesRow {
  id: string
  name: string | null
  nameIgnorePrefix: string | null
  description: string | null
  createdAt: string
  updatedAt: string
  libraryId: string
}

// ---------- Loaded shapes ----------

export interface AudioFile {
  index?: number
  ino: string
  metadata: { filename: string; ext: string; path: string; relPath: string; size: number; mtimeMs: number; ctimeMs: number; birthtimeMs: number }
  duration: number
  mimeType?: string
  exclude?: boolean
  [k: string]: unknown
}

export interface LoadedBook {
  kind: 'book'
  row: BookRow
  authors: AuthorRow[]
  /** Series with this book's sequence in each. */
  series: { series: SeriesRow; sequence: string | null; bookSeriesId: string }[]
  audioFiles: AudioFile[]
  ebookFile: ({ ebookFormat?: string; metadata: { size: number } } & Record<string, unknown>) | null
  chapters: unknown[]
  narrators: string[]
  tags: string[]
  genres: string[]
}

export interface LoadedPodcast {
  kind: 'podcast'
  row: PodcastRow
  /** Undefined when not loaded (list views), as upstream's lists don't load episodes. */
  episodes?: EpisodeRow[]
  tags: string[]
  genres: string[]
}

export interface LoadedItem {
  row: LibraryItemRow
  media: LoadedBook | LoadedPodcast
}

/** What serialisers need from server settings. */
export interface SerialiseOpts {
  sortingPrefixes: string[]
}

// ---------- Loading ----------

const placeholders = (n: number) => Array.from({ length: n }, () => '?').join(', ')

/** Runs `fn` over `ids` in chunks, so huge libraries never exceed SQLite's variable limit. */
function chunked<T>(ids: string[], fn: (chunk: string[]) => T[]): T[] {
  const out: T[] = []
  for (let i = 0; i < ids.length; i += 500) out.push(...fn(ids.slice(i, i + 500)))
  return out
}

function loadBooks(db: Db, bookIds: string[], withRelations: boolean): Map<string, LoadedBook> {
  const result = new Map<string, LoadedBook>()
  if (!bookIds.length) return result
  const rows = chunked(bookIds, (c) => db.prepare(`SELECT * FROM books WHERE id IN (${placeholders(c.length)})`).all(...c) as BookRow[])
  for (const row of rows) {
    result.set(row.id, {
      kind: 'book',
      row,
      authors: [],
      series: [],
      audioFiles: parseJson<AudioFile[]>(row.audioFiles, []),
      ebookFile: parseJson(row.ebookFile, null),
      chapters: parseJson<unknown[]>(row.chapters, []),
      narrators: parseJson<string[]>(row.narrators, []),
      tags: parseJson<string[]>(row.tags, []),
      genres: parseJson<string[]>(row.genres, [])
    })
  }
  if (!withRelations) return result

  type AuthorJoin = AuthorRow & { _bookId: string }
  const authorRows = chunked(bookIds, (c) =>
    db
      .prepare(
        `SELECT a.*, ba.bookId AS _bookId FROM bookAuthors ba JOIN authors a ON a.id = ba.authorId
         WHERE ba.bookId IN (${placeholders(c.length)}) ORDER BY ba.createdAt ASC, ba.rowid ASC`
      )
      .all(...c) as AuthorJoin[]
  )
  for (const { _bookId, ...author } of authorRows) result.get(_bookId)?.authors.push(author)

  type SeriesJoin = SeriesRow & { _bookId: string; _sequence: string | null; _bsId: string }
  const seriesRows = chunked(bookIds, (c) =>
    db
      .prepare(
        `SELECT s.*, bs.bookId AS _bookId, bs.sequence AS _sequence, bs.id AS _bsId FROM bookSeries bs JOIN series s ON s.id = bs.seriesId
         WHERE bs.bookId IN (${placeholders(c.length)}) ORDER BY bs.createdAt ASC, bs.rowid ASC`
      )
      .all(...c) as SeriesJoin[]
  )
  for (const { _bookId, _sequence, _bsId, ...series } of seriesRows) {
    result.get(_bookId)?.series.push({ series, sequence: _sequence, bookSeriesId: _bsId })
  }
  return result
}

function loadPodcasts(db: Db, podcastIds: string[], withEpisodes: boolean): Map<string, LoadedPodcast> {
  const result = new Map<string, LoadedPodcast>()
  if (!podcastIds.length) return result
  const rows = chunked(podcastIds, (c) => db.prepare(`SELECT * FROM podcasts WHERE id IN (${placeholders(c.length)})`).all(...c) as PodcastRow[])
  for (const row of rows) {
    result.set(row.id, {
      kind: 'podcast',
      row,
      episodes: withEpisodes ? [] : undefined,
      tags: parseJson<string[]>(row.tags, []),
      genres: parseJson<string[]>(row.genres, [])
    })
  }
  if (withEpisodes) {
    const episodes = chunked(podcastIds, (c) =>
      db.prepare(`SELECT * FROM podcastEpisodes WHERE podcastId IN (${placeholders(c.length)}) ORDER BY rowid`).all(...c) as EpisodeRow[]
    )
    for (const ep of episodes) result.get(ep.podcastId)?.episodes!.push(ep)
  }
  return result
}

export interface LoadOptions {
  /** Load authors and series for books (default true). */
  bookRelations?: boolean
  /** Load episodes for podcasts (default false, as upstream's list queries). */
  episodes?: boolean
}

/** Loads library items by id, keeping the order of `ids` and dropping any that don't exist. */
export function loadItems(db: Db, ids: string[], opts: LoadOptions = {}): LoadedItem[] {
  if (!ids.length) return []
  const rows = chunked(ids, (c) => db.prepare(`SELECT * FROM libraryItems WHERE id IN (${placeholders(c.length)})`).all(...c) as LibraryItemRow[])
  const books = loadBooks(
    db,
    rows.filter((r) => r.mediaType === 'book').map((r) => r.mediaId),
    opts.bookRelations ?? true
  )
  const podcasts = loadPodcasts(
    db,
    rows.filter((r) => r.mediaType === 'podcast').map((r) => r.mediaId),
    opts.episodes ?? false
  )
  const byId = new Map<string, LoadedItem>()
  for (const row of rows) {
    const media = row.mediaType === 'book' ? books.get(row.mediaId) : podcasts.get(row.mediaId)
    if (media) byId.set(row.id, { row, media })
  }
  return ids.map((id) => byId.get(id)).filter((x): x is LoadedItem => !!x)
}

export function loadItem(db: Db, id: string, opts: LoadOptions = { episodes: true }): LoadedItem | null {
  return loadItems(db, [id], opts)[0] ?? null
}

/** Library item ids for media (book or podcast) ids, keeping order. */
export function itemIdsForMedia(db: Db, mediaIds: string[]): string[] {
  if (!mediaIds.length) return []
  const rows = chunked(mediaIds, (c) =>
    db.prepare(`SELECT id, mediaId FROM libraryItems WHERE mediaId IN (${placeholders(c.length)})`).all(...c) as { id: string; mediaId: string }[]
  )
  const byMedia = new Map(rows.map((r) => [r.mediaId, r.id]))
  return mediaIds.map((m) => byMedia.get(m)).filter((x): x is string => !!x)
}

// ---------- Book JSON ----------

const includedAudioFiles = (b: LoadedBook) => b.audioFiles.filter((af) => !af.exclude)
const bookSize = (b: LoadedBook) => b.audioFiles.reduce((t, af) => t + (af.metadata?.size ?? 0), 0) + (b.ebookFile ? (b.ebookFile.metadata?.size ?? 0) : 0)
const bool = (v: number | null) => (v === null ? null : !!v)

export const bookAuthorName = (b: LoadedBook) => b.authors.map((a) => a.name).join(', ')
export const bookAuthorNameLF = (b: LoadedBook) => (b.authors.length ? b.authors.map((a) => nameToLastFirst(a.name ?? '')).join(', ') : '')
export const bookSeriesName = (b: LoadedBook) =>
  b.series.length ? b.series.map((s) => (s.sequence ? `${s.series.name} #${s.sequence}` : s.series.name)).join(', ') : ''

export function bookTracks(b: LoadedBook, libraryItemId: string) {
  let startOffset = 0
  return includedAudioFiles(b).map((af) => {
    const track = structuredClone(af) as AudioFile & { title?: string; startOffset?: number; contentUrl?: string }
    track.title = af.metadata.filename
    track.startOffset = startOffset
    track.contentUrl = `/api/items/${libraryItemId}/file/${track.ino}`
    startOffset += track.duration
    return track
  })
}

function bookMetadataToJSON(b: LoadedBook) {
  const r = b.row
  return {
    title: r.title,
    subtitle: r.subtitle,
    authors: b.authors.map((a) => ({ id: a.id, name: a.name })),
    narrators: [...b.narrators],
    series: b.series.map((s) => ({ id: s.series.id, name: s.series.name, sequence: s.sequence })),
    genres: [...b.genres],
    publishedYear: r.publishedYear,
    publishedDate: r.publishedDate,
    publisher: r.publisher,
    description: r.description,
    isbn: r.isbn,
    asin: r.asin,
    language: r.language,
    explicit: bool(r.explicit),
    abridged: bool(r.abridged)
  }
}

function bookMetadataToJSONMinified(b: LoadedBook, o: SerialiseOpts) {
  const r = b.row
  return {
    title: r.title,
    titleIgnorePrefix: getTitlePrefixAtEnd(r.title, o.sortingPrefixes),
    subtitle: r.subtitle,
    authorName: bookAuthorName(b),
    authorNameLF: bookAuthorNameLF(b),
    narratorName: b.narrators.join(', '),
    seriesName: bookSeriesName(b),
    genres: [...b.genres],
    publishedYear: r.publishedYear,
    publishedDate: r.publishedDate,
    publisher: r.publisher,
    description: r.description,
    isbn: r.isbn,
    asin: r.asin,
    language: r.language,
    explicit: bool(r.explicit),
    abridged: bool(r.abridged)
  }
}

function bookMetadataToJSONExpanded(b: LoadedBook, o: SerialiseOpts) {
  return {
    ...bookMetadataToJSON(b),
    titleIgnorePrefix: getTitlePrefixAtEnd(b.row.title, o.sortingPrefixes),
    authorName: bookAuthorName(b),
    authorNameLF: bookAuthorNameLF(b),
    narratorName: b.narrators.join(', '),
    seriesName: bookSeriesName(b),
    descriptionPlain: b.row.description ? stripAllTags(b.row.description) : null
  }
}

function bookToOldJSON(b: LoadedBook, libraryItemId: string) {
  return {
    id: b.row.id,
    libraryItemId,
    metadata: bookMetadataToJSON(b),
    coverPath: b.row.coverPath,
    tags: [...b.tags],
    audioFiles: structuredClone(b.audioFiles),
    chapters: structuredClone(b.chapters),
    ebookFile: structuredClone(b.ebookFile)
  }
}

function bookToOldJSONMinified(b: LoadedBook, o: SerialiseOpts) {
  return {
    id: b.row.id,
    metadata: bookMetadataToJSONMinified(b, o) as Record<string, unknown>,
    coverPath: b.row.coverPath,
    tags: [...b.tags],
    numTracks: includedAudioFiles(b).length,
    numAudioFiles: b.audioFiles.length,
    numChapters: b.chapters.length,
    duration: b.row.duration,
    size: bookSize(b),
    ebookFormat: b.ebookFile?.ebookFormat
  }
}

function bookToOldJSONExpanded(b: LoadedBook, libraryItemId: string, o: SerialiseOpts) {
  return {
    ...bookToOldJSONMinified(b, o),
    libraryItemId,
    metadata: bookMetadataToJSONExpanded(b, o),
    audioFiles: structuredClone(b.audioFiles),
    chapters: structuredClone(b.chapters),
    ebookFile: structuredClone(b.ebookFile),
    tracks: bookTracks(b, libraryItemId)
  }
}

// ---------- Podcast and episode JSON ----------

const episodeAudio = (ep: EpisodeRow) => parseJson<AudioFile | null>(ep.audioFile, null)
const episodeSize = (ep: EpisodeRow) => episodeAudio(ep)?.metadata?.size || 0
const episodeDuration = (ep: EpisodeRow) => episodeAudio(ep)?.duration || 0

export function episodeToOldJSON(ep: EpisodeRow, libraryItemId: string) {
  const extra = parseJson<{ oldEpisodeId?: string; guid?: string }>(ep.extraData, {})
  return {
    libraryItemId,
    podcastId: ep.podcastId,
    id: ep.id,
    oldEpisodeId: extra.oldEpisodeId || null,
    index: ep.index,
    season: ep.season,
    episode: ep.episode,
    episodeType: ep.episodeType,
    title: ep.title,
    subtitle: ep.subtitle,
    description: ep.description,
    enclosure: ep.enclosureURL
      ? { url: ep.enclosureURL, type: ep.enclosureType, length: ep.enclosureSize !== null ? String(ep.enclosureSize) : null }
      : null,
    guid: extra.guid || null,
    pubDate: ep.pubDate,
    chapters: parseJson<unknown[]>(ep.chapters, []),
    audioFile: episodeAudio(ep),
    publishedAt: dbDateMs(ep.publishedAt) || null,
    addedAt: dbDateMs(ep.createdAt),
    updatedAt: dbDateMs(ep.updatedAt)
  }
}

export function episodeToOldJSONExpanded(ep: EpisodeRow, libraryItemId: string) {
  const audio = episodeAudio(ep)
  const track = audio
    ? { ...structuredClone(audio), startOffset: 0, title: audio.metadata.filename, index: 1, contentUrl: `/api/items/${libraryItemId}/file/${audio.ino}` }
    : null
  return { ...episodeToOldJSON(ep, libraryItemId), audioTrack: track, size: episodeSize(ep), duration: episodeDuration(ep) }
}

function podcastMetadataToJSON(p: LoadedPodcast) {
  const r = p.row
  return {
    title: r.title,
    author: r.author,
    description: r.description,
    releaseDate: r.releaseDate,
    genres: [...p.genres],
    feedUrl: r.feedURL,
    imageUrl: r.imageURL,
    itunesPageUrl: r.itunesPageURL,
    itunesId: r.itunesId,
    itunesArtistId: r.itunesArtistId,
    explicit: bool(r.explicit),
    language: r.language,
    type: r.podcastType
  }
}

const podcastMetadataToJSONExpanded = (p: LoadedPodcast, o: SerialiseOpts) => ({
  ...podcastMetadataToJSON(p),
  titleIgnorePrefix: getTitlePrefixAtEnd(p.row.title, o.sortingPrefixes)
})

const podcastSize = (p: LoadedPodcast) => (p.episodes ?? []).reduce((t, ep) => t + episodeSize(ep), 0)

export function podcastToOldJSON(p: LoadedPodcast, libraryItemId: string) {
  const r = p.row
  return {
    id: r.id,
    libraryItemId,
    metadata: podcastMetadataToJSON(p),
    coverPath: r.coverPath,
    tags: [...p.tags],
    episodes: (p.episodes ?? []).map((ep) => episodeToOldJSON(ep, libraryItemId)),
    autoDownloadEpisodes: bool(r.autoDownloadEpisodes),
    autoDownloadSchedule: r.autoDownloadSchedule,
    lastEpisodeCheck: dbDateMs(r.lastEpisodeCheck) || null,
    maxEpisodesToKeep: r.maxEpisodesToKeep,
    maxNewEpisodesToDownload: r.maxNewEpisodesToDownload
  }
}

function podcastToOldJSONMinified(p: LoadedPodcast, o: SerialiseOpts) {
  const r = p.row
  return {
    id: r.id,
    metadata: podcastMetadataToJSONExpanded(p, o) as Record<string, unknown>,
    coverPath: r.coverPath,
    tags: [...p.tags],
    numEpisodes: p.episodes?.length || 0,
    autoDownloadEpisodes: bool(r.autoDownloadEpisodes),
    autoDownloadSchedule: r.autoDownloadSchedule,
    lastEpisodeCheck: dbDateMs(r.lastEpisodeCheck) || null,
    maxEpisodesToKeep: r.maxEpisodesToKeep,
    maxNewEpisodesToDownload: r.maxNewEpisodesToDownload,
    size: podcastSize(p)
  }
}

function podcastToOldJSONExpanded(p: LoadedPodcast, libraryItemId: string, o: SerialiseOpts) {
  return {
    ...podcastToOldJSONMinified(p, o),
    libraryItemId,
    episodes: (p.episodes ?? []).map((ep) => episodeToOldJSONExpanded(ep, libraryItemId))
  }
}

// ---------- Library item JSON ----------

const IMAGE = ['png', 'jpg', 'jpeg', 'webp']
const AUDIO = ['m4b', 'mp3', 'm4a', 'flac', 'opus', 'ogg', 'oga', 'mp4', 'aac', 'wma', 'aiff', 'aif', 'wav', 'webm', 'webma', 'mka', 'awb', 'caf', 'mpg', 'mpeg']
const EBOOK = ['epub', 'pdf', 'mobi', 'azw3', 'cbr', 'cbz']
const TEXT = ['txt', 'nfo']
const METADATA = ['opf', 'abs', 'xml', 'json']

interface LibraryFile {
  ino: string
  metadata: Record<string, unknown> & { ext?: string; path?: string; filename?: string }
  isSupplementary?: boolean | null
  addedAt?: number
  updatedAt?: number
}

function fileType(ext: string | undefined): string {
  const format = ext ? ext.slice(1).toLowerCase() : ''
  if (IMAGE.includes(format)) return 'image'
  if (AUDIO.includes(format)) return 'audio'
  if (EBOOK.includes(format)) return 'ebook'
  if (TEXT.includes(format)) return 'text'
  if (METADATA.includes(format)) return 'metadata'
  return 'unknown'
}

function libraryFilesJson(row: LibraryItemRow) {
  return parseJson<LibraryFile[]>(row.libraryFiles, []).map((lf) => {
    const m = lf.metadata ?? {}
    return {
      ino: lf.ino,
      metadata: {
        filename: m.filename,
        ext: m.ext,
        path: m.path,
        relPath: m.relPath,
        size: m.size,
        mtimeMs: m.mtimeMs,
        ctimeMs: m.ctimeMs,
        birthtimeMs: m.birthtimeMs
      },
      isSupplementary: lf.isSupplementary === undefined ? null : lf.isSupplementary,
      addedAt: lf.addedAt,
      updatedAt: lf.updatedAt,
      fileType: fileType(m.ext)
    }
  })
}

function itemBase(row: LibraryItemRow) {
  return {
    id: row.id,
    ino: row.ino,
    oldLibraryItemId: parseJson<{ oldLibraryItemId?: string }>(row.extraData, {}).oldLibraryItemId || null,
    libraryId: row.libraryId,
    folderId: row.libraryFolderId,
    path: row.path,
    relPath: row.relPath,
    isFile: bool(row.isFile),
    mtimeMs: dbDateMs(row.mtime) ?? undefined,
    ctimeMs: dbDateMs(row.ctime) ?? undefined,
    birthtimeMs: dbDateMs(row.birthtime) ?? undefined,
    addedAt: dbDateMs(row.createdAt),
    updatedAt: dbDateMs(row.updatedAt)
  }
}

export function itemToOldJSON(item: LoadedItem) {
  const { row, media } = item
  return {
    ...itemBase(row),
    lastScan: dbDateMs(row.lastScan) ?? undefined,
    scanVersion: row.lastScanVersion,
    isMissing: !!row.isMissing,
    isInvalid: !!row.isInvalid,
    mediaType: row.mediaType,
    media: media.kind === 'book' ? bookToOldJSON(media, row.id) : podcastToOldJSON(media, row.id),
    libraryFiles: libraryFilesJson(row)
  }
}

export type MinifiedItem = ReturnType<typeof itemToOldJSONMinified>

export function itemToOldJSONMinified(item: LoadedItem, o: SerialiseOpts) {
  const { row, media } = item
  return {
    ...itemBase(row),
    isMissing: !!row.isMissing,
    isInvalid: !!row.isInvalid,
    mediaType: row.mediaType,
    media: (media.kind === 'book' ? bookToOldJSONMinified(media, o) : podcastToOldJSONMinified(media, o)) as Record<string, any>,
    numFiles: parseJson<unknown[]>(row.libraryFiles, []).length,
    size: row.size
  } as Record<string, any>
}

export function itemToOldJSONExpanded(item: LoadedItem, o: SerialiseOpts) {
  const { row, media } = item
  return {
    ...itemToOldJSONMinified(item, o),
    lastScan: dbDateMs(row.lastScan) ?? undefined,
    scanVersion: row.lastScanVersion,
    media: (media.kind === 'book' ? bookToOldJSONExpanded(media, row.id, o) : podcastToOldJSONExpanded(media, row.id, o)) as Record<string, any>,
    libraryFiles: libraryFilesJson(row)
  } as Record<string, any>
}

/** Explicit flag and tags of an item's media, for permission checks. */
export function itemAccessInfo(item: LoadedItem): { explicit: boolean; tags: string[] } {
  return { explicit: !!item.media.row.explicit, tags: item.media.tags }
}

// ---------- Authors and series ----------

export function authorToOldJSON(a: AuthorRow) {
  return {
    id: a.id,
    asin: a.asin,
    name: a.name,
    description: a.description ? sanitizeHtml(a.description) || null : a.description,
    imagePath: a.imagePath,
    libraryId: a.libraryId,
    addedAt: dbDateMs(a.createdAt),
    updatedAt: dbDateMs(a.updatedAt)
  }
}

export const authorToOldJSONExpanded = (a: AuthorRow, numBooks = 0) => ({ ...authorToOldJSON(a), numBooks })

export function seriesToOldJSON(s: SeriesRow, o: SerialiseOpts) {
  return {
    id: s.id,
    name: s.name,
    nameIgnorePrefix: getTitlePrefixAtEnd(s.name, o.sortingPrefixes),
    description: s.description,
    addedAt: dbDateMs(s.createdAt),
    updatedAt: dbDateMs(s.updatedAt),
    libraryId: s.libraryId
  }
}

/** Upstream's user.checkCanAccessLibraryItem. */
export function canAccessItem(user: User, item: LoadedItem): boolean {
  if (!item.row.libraryId || !canAccessLibrary(user, item.row.libraryId)) return false
  const canExplicit = !!user.permissions?.accessExplicitContent && user.isActive
  if (item.media.row.explicit && !canExplicit) return false
  return canAccessItemWithTags(user, item.media.tags)
}

// ---------- Playback ----------

export type Track = AudioFile & { index?: number; title: string; startOffset: number; contentUrl: string }

/** What a playback session copies from the item. Ported from Book/Podcast getTracklist, getChapters and friends. */
export interface PlaybackMedia {
  mediaMetadata: Record<string, unknown>
  chapters: unknown[]
  /** Raw, as upstream's setData copies them: null stays null for a live session. */
  displayTitle: string | null
  displayAuthor: string | null
  coverPath: string | null
  duration: number
  tracks: Track[]
  episode: EpisodeRow | null
}

export function playbackMedia(item: LoadedItem, episodeId: string | null): PlaybackMedia {
  const { media, row } = item
  if (media.kind === 'book') {
    return {
      mediaMetadata: bookMetadataToJSON(media),
      chapters: structuredClone(media.chapters) || [],
      displayTitle: media.row.title,
      displayAuthor: bookAuthorName(media),
      coverPath: media.row.coverPath,
      duration: media.row.duration ?? 0,
      tracks: bookTracks(media, row.id) as Track[],
      episode: null
    }
  }
  const ep = media.episodes?.find((e) => e.id === episodeId) ?? null
  const audio = ep ? episodeAudio(ep) : null
  return {
    mediaMetadata: podcastMetadataToJSON(media),
    chapters: ep ? structuredClone(parseJson<unknown[]>(ep.chapters, [])) : [],
    displayTitle: ep ? ep.title : '',
    displayAuthor: media.row.author,
    coverPath: media.row.coverPath,
    duration: ep ? episodeDuration(ep) : 0,
    tracks: audio ? [{ ...structuredClone(audio), startOffset: 0, title: audio.metadata.filename, index: 1, contentUrl: `/api/items/${row.id}/file/${audio.ino}` } as Track] : [],
    episode: ep
  }
}

/** Upstream's hasAudioTracks: a book with included audio, or a podcast with episodes. */
export function hasAudioTracks(item: LoadedItem): boolean {
  return item.media.kind === 'book' ? includedAudioFiles(item.media).length > 0 : !!item.media.episodes?.length
}

/** Upstream's checkCanDirectPlay: every track's MIME type is one the client says it can play. */
export function canDirectPlay(item: LoadedItem, supportedMimeTypes: unknown, episodeId: string | null): boolean {
  if (!Array.isArray(supportedMimeTypes)) return false
  if (item.media.kind === 'book') return includedAudioFiles(item.media).every((af) => supportedMimeTypes.includes(af.mimeType))
  const ep = item.media.episodes?.find((e) => e.id === episodeId)
  if (!ep) return false
  return supportedMimeTypes.includes(episodeAudio(ep)?.mimeType)
}

export function libraryFileByIno(item: LoadedItem, ino: string) {
  return libraryFilesJson(item.row).find((lf) => lf.ino === ino) ?? null
}

/** The book's ebook file (upstream's media.ebookFile), if it has one. */
export function bookEbookFile(item: LoadedItem): { ino?: string; metadata: { path?: string; filename?: string } } | null {
  return item.media.kind === 'book' ? (item.media.ebookFile as { metadata: { path?: string } } | null) : null
}
