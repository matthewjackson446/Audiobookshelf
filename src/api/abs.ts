import { get, post, request } from './client'
import type { Library, LibraryItem, LoginResponse, Paged, PlaybackSession, Shelf } from './types'

const DEVICE_ID_KEY = 'shelf.deviceId'

function deviceId() {
  let id = localStorage.getItem(DEVICE_ID_KEY)
  if (!id) {
    id = crypto.randomUUID()
    localStorage.setItem(DEVICE_ID_KEY, id)
  }
  return id
}

export const abs = {
  status: () => get<{ isInit: boolean; serverVersion?: string; authMethods?: string[] }>('/status'),

  login: (username: string, password: string) => post<LoginResponse>('/login', { username, password }, { noRetry: true }),
  authorize: () => post<LoginResponse>('/api/authorize', undefined, { noRetry: false }),
  logout: () => post<unknown>('/logout', undefined, { noRetry: true }),

  libraries: () => get<{ libraries: Library[] }>('/api/libraries').then((r) => r.libraries.sort((a, b) => a.displayOrder - b.displayOrder)),

  personalized: (libraryId: string) => get<Shelf[]>(`/api/libraries/${libraryId}/personalized?limit=12&include=rssfeed,numEpisodesIncomplete`),

  libraryItems: (libraryId: string, page: number, limit: number, sort = 'media.metadata.title', desc = false) => {
    const q = new URLSearchParams({ limit: String(limit), page: String(page), sort, desc: desc ? '1' : '0', minified: '1', include: 'progress' })
    return get<Paged<LibraryItem>>(`/api/libraries/${libraryId}/items?${q}`)
  },

  search: (libraryId: string, query: string) =>
    get<{ book?: { libraryItem: LibraryItem }[]; podcast?: { libraryItem: LibraryItem }[] }>(
      `/api/libraries/${libraryId}/search?q=${encodeURIComponent(query)}&limit=24`
    ),

  item: (id: string) => get<LibraryItem>(`/api/items/${id}?expanded=1&include=progress`),

  coverUrl: (item: Pick<LibraryItem, 'id' | 'updatedAt' | 'media'>, width = 400) =>
    item.media?.coverPath ? `/api/items/${item.id}/cover?width=${width}&ts=${item.updatedAt ?? 0}` : null,

  play: (itemId: string, episodeId?: string | null) =>
    post<PlaybackSession>(episodeId ? `/api/items/${itemId}/play/${episodeId}` : `/api/items/${itemId}/play`, {
      deviceInfo: { clientName: 'Shelf Web', deviceId: deviceId() },
      supportedMimeTypes: playableMimeTypes(),
      mediaPlayer: 'html5',
      forceTranscode: false,
      forceDirectPlay: false
    }),

  syncSession: (sessionId: string, currentTime: number, timeListened: number) =>
    post<unknown>(`/api/session/${sessionId}/sync`, { currentTime, timeListened }),

  closeSession: (sessionId: string, sync?: { currentTime: number; timeListened: number }) =>
    request<unknown>(`/api/session/${sessionId}/close`, { method: 'POST', body: sync, keepalive: true }),

  markFinished: (itemId: string, isFinished: boolean, episodeId?: string | null) =>
    request<unknown>(`/api/me/progress/${itemId}${episodeId ? `/${episodeId}` : ''}`, { method: 'PATCH', body: { isFinished } })
}

function playableMimeTypes() {
  const audio = document.createElement('audio')
  const types = ['audio/flac', 'audio/mpeg', 'audio/mp4', 'audio/ogg', 'audio/aac', 'audio/x-ms-wma', 'audio/x-aiff', 'audio/webm']
  return types.filter((t) => audio.canPlayType(t))
}
