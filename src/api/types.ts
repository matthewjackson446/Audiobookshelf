// Shapes of the Audiobookshelf API responses this client uses.
// Only the fields we read are typed; see https://api.audiobookshelf.org for the full objects.

export interface User {
  id: string
  username: string
  type: 'root' | 'admin' | 'user' | 'guest'
  accessToken?: string
  /** Legacy non-expiring token (servers before the JWT auth change). */
  token?: string
  mediaProgress?: MediaProgress[]
  bookmarks?: Bookmark[]
  /** Collections need update (edit) and delete permission; playlists are the user's own. */
  permissions?: { update?: boolean; delete?: boolean; download?: boolean }
}

export interface Bookmark {
  libraryItemId: string
  title: string
  time: number
  createdAt: number
}

export interface Series {
  id: string
  name: string
  description?: string | null
  books?: LibraryItem[]
}

export interface Author {
  id: string
  name: string
  description?: string | null
  imagePath?: string | null
  numBooks?: number
  updatedAt?: number
}

export interface AuthorDetail extends Author {
  libraryItems: LibraryItem[]
  series: (Series & { items: LibraryItem[] })[]
}

export interface LoginResponse {
  user: User
  userDefaultLibraryId?: string
  serverSettings?: { version?: string; sortingIgnorePrefix?: boolean }
}

export interface Library {
  id: string
  name: string
  mediaType: 'book' | 'podcast'
  icon?: string
  displayOrder: number
}

export interface MediaProgress {
  id: string
  libraryItemId: string
  episodeId?: string | null
  duration: number
  progress: number
  currentTime: number
  isFinished: boolean
  lastUpdate: number
  /** Reading position: an EPUB CFI, or a page number for PDFs. */
  ebookLocation?: string | null
  /** Reading progress, 0–1. */
  ebookProgress?: number | null
}

export interface Chapter {
  id: number
  start: number
  end: number
  title: string
}

export interface PodcastEpisode {
  id: string
  title: string
  description?: string
  publishedAt?: number | null
  duration?: number
  size?: number
  audioFile?: { duration: number; metadata?: { size?: number } }
  /** On expanded items: the playable track, with a downloadable contentUrl. */
  audioTrack?: AudioTrack
}

/** An episode from /recent-episodes, carrying its podcast. */
export interface RecentEpisode extends PodcastEpisode {
  libraryItemId: string
  podcast: { metadata: { title: string }; coverPath?: string | null }
}

export interface BookMetadata {
  title: string
  subtitle?: string | null
  /** The title without a leading "The", "A" etc., which the server sorts by when set to. */
  titleIgnorePrefix?: string
  authorName?: string
  authorNameLF?: string
  authors?: { id: string; name: string }[]
  narratorName?: string
  narrators?: string[]
  seriesName?: string
  series?: { id: string; name: string; sequence?: string | null }[]
  description?: string | null
  publishedYear?: string | null
  publishedDate?: string | null
  publisher?: string | null
  isbn?: string | null
  asin?: string | null
  language?: string | null
  explicit?: boolean
  abridged?: boolean
  genres?: string[]
  author?: string // podcasts
}

export interface LibraryItem {
  id: string
  libraryId: string
  mediaType: 'book' | 'podcast'
  updatedAt?: number
  addedAt?: number
  /** Total size of the item's files, in bytes. */
  size?: number
  media: {
    tags?: string[]
    coverPath?: string | null
    duration?: number
    numTracks?: number
    numEpisodes?: number
    metadata: BookMetadata
    chapters?: Chapter[]
    episodes?: PodcastEpisode[]
    /** On expanded items: the audio files in play order, each with a downloadable contentUrl. */
    tracks?: AudioTrack[]
    /** On expanded items: the primary ebook. */
    ebookFile?: EbookFile | null
    /** On minified items: the primary ebook's format. */
    ebookFormat?: string | null
  }
  userMediaProgress?: MediaProgress | null
  /** Present on items returned in shelves for podcast episodes. */
  recentEpisode?: PodcastEpisode
}

export interface EbookFile {
  ino: string
  ebookFormat: string
  metadata: { filename: string; ext: string; size?: number }
}

export interface Paged<T> {
  results: T[]
  total: number
  limit: number
  page: number
}

export type Shelf = { id: string; label: string } & (
  | { type: 'book' | 'podcast' | 'episode'; entities: LibraryItem[] }
  | { type: 'series'; entities: Series[] }
  | { type: 'authors'; entities: Author[] }
  | { type: 'narrators'; entities: Narrator[] }
)

export interface AudioTrack {
  index: number
  startOffset: number
  duration: number
  title: string
  contentUrl: string
  mimeType: string
  metadata?: { size?: number }
}

export interface Collection {
  id: string
  libraryId: string
  name: string
  description?: string | null
  books: LibraryItem[]
}

export interface PlaylistItem {
  libraryItemId: string
  episodeId?: string | null
  libraryItem: LibraryItem
  episode?: PodcastEpisode | null
}

export interface Playlist {
  id: string
  libraryId: string
  name: string
  description?: string | null
  items: PlaylistItem[]
}

/** A narrator as the server lists them: there are no narrator records, only names on books. */
export interface Narrator {
  id?: string
  name: string
  numBooks: number
}

export interface FilterData {
  genres: string[]
  narrators: string[]
  tags: string[]
}

export interface ListeningStats {
  totalTime: number
  today: number
  /** Seconds listened per day, keyed YYYY-MM-DD. */
  days: Record<string, number>
  items: Record<string, { id: string; timeListening: number; mediaMetadata?: { title?: string } }>
  recentSessions: {
    id: string
    libraryItemId: string
    episodeId?: string | null
    displayTitle: string
    displayAuthor: string
    timeListening: number
    updatedAt: number
  }[]
}

export interface PlaybackSession {
  id: string
  libraryItemId: string
  episodeId?: string | null
  displayTitle: string
  displayAuthor: string
  duration: number
  currentTime: number
  playMethod: number // 0 direct play, 1 direct stream, 2 transcode, 3 local
  audioTracks: AudioTrack[]
  chapters: Chapter[]
  libraryItem: LibraryItem
}

/** Identifies a playlist entry: a book, or a podcast episode. */
export interface PlaylistRef {
  libraryItemId: string
  episodeId?: string | null
}
