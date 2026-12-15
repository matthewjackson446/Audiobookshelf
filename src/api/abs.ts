import { ApiError, authFetch, get, post, request } from './client'
import type {
  Author,
  AuthorDetail,
  Bookmark,
  Collection,
  FilterData,
  Library,
  LibraryItem,
  ListeningStats,
  LoginResponse,
  Narrator,
  Paged,
  PlaybackSession,
  Playlist,
  PlaylistRef,
  RecentEpisode,
  Series,
  Shelf
} from './types'
import { uuid } from '@/lib/insecure'

/** UTF-8 safe base64, as the server's filter values use. */
const b64 = (s: string) => btoa(String.fromCharCode(...new TextEncoder().encode(s)))

const DEVICE_ID_KEY = 'shelf.deviceId'

function deviceId() {
  let id = localStorage.getItem(DEVICE_ID_KEY)
  if (!id) {
    id = uuid()
    localStorage.setItem(DEVICE_ID_KEY, id)
  }
  return id
}

export const abs = {
  status: () => get<{ isInit: boolean; serverVersion?: string; authMethods?: string[]; authFormData?: { authLoginCustomMessage?: string | null } }>('/status'),

  /** First run: creates the root account on a server with no users. */
  init: (username: string, password: string) => post<unknown>('/init', { newRoot: { username, password } }, { noRetry: true }),
  login: (username: string, password: string) => post<LoginResponse>('/login', { username, password }, { noRetry: true }),
  authorize: () => post<LoginResponse>('/api/authorize', undefined, { noRetry: false }),
  logout: () => post<unknown>('/logout', undefined, { noRetry: true }),

  libraries: () => get<{ libraries: Library[] }>('/api/libraries').then((r) => r.libraries.sort((a, b) => a.displayOrder - b.displayOrder)),

  personalized: (libraryId: string) => get<Shelf[]>(`/api/libraries/${libraryId}/personalized?limit=12&include=rssfeed,numEpisodesIncomplete`),

  /** filter is "group.value" (e.g. genres.Fantasy); the value is base64-encoded as the server expects. */
  libraryItems: (libraryId: string, page: number, limit: number, sort = 'media.metadata.title', desc = false, filter?: { group: string; value: string }) => {
    const q = new URLSearchParams({ limit: String(limit), page: String(page), sort, desc: desc ? '1' : '0', minified: '1', include: 'progress' })
    if (filter) q.set('filter', `${filter.group}.${b64(filter.value)}`)
    return get<Paged<LibraryItem>>(`/api/libraries/${libraryId}/items?${q}`)
  },

  search: (libraryId: string, query: string) =>
    get<{ book?: { libraryItem: LibraryItem }[]; podcast?: { libraryItem: LibraryItem }[] }>(
      `/api/libraries/${libraryId}/search?q=${encodeURIComponent(query)}&limit=24`
    ),

  series: (libraryId: string, page: number, limit: number) =>
    get<Paged<Series>>(`/api/libraries/${libraryId}/series?limit=${limit}&page=${page}&sort=name&include=progress`),

  seriesOne: (libraryId: string, seriesId: string) => get<Series>(`/api/libraries/${libraryId}/series/${seriesId}`),

  /** Books in a series, in series order. The server's filter value is the base64 series id. */
  seriesBooks: (libraryId: string, seriesId: string) =>
    get<Paged<LibraryItem>>(
      `/api/libraries/${libraryId}/items?filter=series.${encodeURIComponent(b64(seriesId))}&sort=item.media.metadata.series.sequence&minified=1&include=progress&limit=200`
    ),

  narrators: (libraryId: string) => get<{ narrators: Narrator[] }>(`/api/libraries/${libraryId}/narrators`).then((r) => r.narrators),

  authors: (libraryId: string) => get<{ authors: Author[] }>(`/api/libraries/${libraryId}/authors`).then((r) => r.authors),

  author: (id: string) => get<AuthorDetail>(`/api/authors/${id}?include=items,series`),

  authorImageUrl: (author: Author, width = 400) =>
    author.imagePath ? `/api/authors/${author.id}/image?width=${width}&ts=${author.updatedAt ?? 0}` : null,

  addBookmark: (itemId: string, time: number, title: string) => post<Bookmark>(`/api/me/item/${itemId}/bookmark`, { time, title }),

  renameBookmark: (itemId: string, time: number, title: string) =>
    request<Bookmark>(`/api/me/item/${itemId}/bookmark`, { method: 'PATCH', body: { time, title } }),

  removeBookmark: (itemId: string, time: number) => request<unknown>(`/api/me/item/${itemId}/bookmark/${time}`, { method: 'DELETE' }),

  item: (id: string) => get<LibraryItem>(`/api/items/${id}?expanded=1&include=progress`),

  coverUrl: (item: Pick<LibraryItem, 'id' | 'updatedAt' | 'media'>, width = 400) =>
    item.media?.coverPath ? `/api/items/${item.id}/cover?width=${width}&ts=${item.updatedAt ?? 0}` : null,

  /** Start a listening session. `native`: for the Android app's own player, which plays the files as they are. */
  play: (itemId: string, episodeId?: string | null, native = false) =>
    post<PlaybackSession>(episodeId ? `/api/items/${itemId}/play/${episodeId}` : `/api/items/${itemId}/play`, {
      deviceInfo: { clientName: native ? 'TaleVault Android' : 'TaleVault Web', deviceId: deviceId() },
      supportedMimeTypes: native ? NATIVE_MIME_TYPES : playableMimeTypes(),
      mediaPlayer: native ? 'exoplayer' : 'html5',
      forceTranscode: false,
      forceDirectPlay: native
    }),

  syncSession: (sessionId: string, currentTime: number, timeListened: number) =>
    post<unknown>(`/api/session/${sessionId}/sync`, { currentTime, timeListened }),

  closeSession: (sessionId: string, sync?: { currentTime: number; timeListened: number }) =>
    request<unknown>(`/api/session/${sessionId}/close`, { method: 'POST', body: sync, keepalive: true }),

  markFinished: (itemId: string, isFinished: boolean, episodeId?: string | null) =>
    request<unknown>(`/api/me/progress/${itemId}${episodeId ? `/${episodeId}` : ''}`, { method: 'PATCH', body: { isFinished } }),

  /** Set progress directly (used to upload progress made while offline). */
  updateProgress: (itemId: string, episodeId: string | null, p: { currentTime: number; duration: number; isFinished: boolean }) =>
    request<unknown>(`/api/me/progress/${itemId}${episodeId ? `/${episodeId}` : ''}`, {
      method: 'PATCH',
      body: { ...p, progress: p.duration ? Math.min(1, p.currentTime / p.duration) : 0 }
    }),

  recentEpisodes: (libraryId: string, limit = 50) =>
    get<{ episodes: RecentEpisode[] }>(`/api/libraries/${libraryId}/recent-episodes?limit=${limit}`).then((r) => r.episodes),

  filterData: (libraryId: string) => get<FilterData>(`/api/libraries/${libraryId}/filterdata`),

  collections: (libraryId: string) => get<Paged<Collection>>(`/api/libraries/${libraryId}/collections?limit=200`).then((r) => r.results),
  collection: (id: string) => get<Collection>(`/api/collections/${id}`),

  playlists: (libraryId: string) => get<Paged<Playlist>>(`/api/libraries/${libraryId}/playlists?limit=200`).then((r) => r.results),
  playlist: (id: string) => get<Playlist>(`/api/playlists/${id}`),

  // Collections: shared per library. The server needs at least one book to create one,
  // the user's "update" permission to change one and "delete" permission to remove one.
  createCollection: (libraryId: string, name: string, books: string[]) => post<Collection>('/api/collections', { libraryId, name, books }),
  /** books, if given, is the full list of book ids in the new order. */
  updateCollection: (id: string, patch: { name?: string; description?: string; books?: string[] }) =>
    request<Collection>(`/api/collections/${id}`, { method: 'PATCH', body: patch }),
  deleteCollection: (id: string) => request<unknown>(`/api/collections/${id}`, { method: 'DELETE' }),
  addToCollection: (id: string, bookId: string) => post<Collection>(`/api/collections/${id}/book`, { id: bookId }),
  removeFromCollection: (id: string, bookId: string) => request<Collection>(`/api/collections/${id}/book/${bookId}`, { method: 'DELETE' }),

  // Playlists: the user's own. The server deletes a playlist when its last item is removed.
  createPlaylist: (libraryId: string, name: string, items: PlaylistRef[]) => post<Playlist>('/api/playlists', { libraryId, name, items }),
  createPlaylistFromCollection: (collectionId: string) => post<Playlist>(`/api/playlists/collection/${collectionId}`),
  /** items, if given, is the full list in the new order (same items, reordered). */
  updatePlaylist: (id: string, patch: { name?: string; description?: string; items?: PlaylistRef[] }) =>
    request<Playlist>(`/api/playlists/${id}`, { method: 'PATCH', body: patch }),
  deletePlaylist: (id: string) => request<unknown>(`/api/playlists/${id}`, { method: 'DELETE' }),
  addToPlaylist: (id: string, ref: PlaylistRef) => post<Playlist>(`/api/playlists/${id}/item`, ref),
  removeFromPlaylist: (id: string, ref: PlaylistRef) =>
    request<Playlist>(`/api/playlists/${id}/item/${ref.libraryItemId}${ref.episodeId ? `/${ref.episodeId}` : ''}`, { method: 'DELETE' }),

  /** The primary ebook file, as raw bytes (it needs the bearer token, so it can't be a plain URL). */
  ebook: async (itemId: string) => {
    const res = await authFetch(`/api/items/${itemId}/ebook`)
    if (!res.ok) throw new ApiError(res.status, (await res.text().catch(() => '')) || res.statusText)
    return res.arrayBuffer()
  },

  /** Save the reading position. Only the ebook fields are sent, so audio progress on the same book is kept. */
  updateEbookProgress: (itemId: string, ebookLocation: string, ebookProgress: number) =>
    request<unknown>(`/api/me/progress/${itemId}`, { method: 'PATCH', body: { ebookLocation, ebookProgress } }),

  listeningStats: () => get<ListeningStats>('/api/me/listening-stats')
}

/** What Android's ExoPlayer plays directly. */
const NATIVE_MIME_TYPES = ['audio/flac', 'audio/mpeg', 'audio/mp4', 'audio/ogg', 'audio/aac', 'audio/opus', 'audio/webm', 'audio/wav', 'audio/x-m4b']

export { deviceId }

function playableMimeTypes() {
  const audio = document.createElement('audio')
  const types = ['audio/flac', 'audio/mpeg', 'audio/mp4', 'audio/ogg', 'audio/aac', 'audio/x-ms-wma', 'audio/x-aiff', 'audio/webm']
  return types.filter((t) => audio.canPlayType(t))
}
