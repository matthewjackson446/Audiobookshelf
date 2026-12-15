// Server administration: users, libraries, scans and server settings. Admin (or root) accounts only; the server
// checks every call. The shapes are the official server's (v2.38), which TaleVault Server serves too.
import { ApiError, authFetch, get, post, request } from './client'

export type UserType = 'root' | 'admin' | 'user' | 'guest'

export interface Permissions {
  download: boolean
  update: boolean
  delete: boolean
  upload: boolean
  createEreader: boolean
  accessAllLibraries: boolean
  accessAllTags: boolean
  accessExplicitContent: boolean
  selectedTagsNotAccessible: boolean
  librariesAccessible: string[]
  itemTagsSelected: string[]
}

export interface AdminUser {
  id: string
  username: string
  email: string | null
  type: UserType
  isActive: boolean
  isLocked: boolean
  lastSeen: number | null
  createdAt: number
  hasOpenIDLink?: boolean
  /** Read back without the two lists, which sit next to it (librariesAccessible, itemTagsSelected). */
  permissions: Omit<Permissions, 'librariesAccessible' | 'itemTagsSelected'>
  librariesAccessible: string[]
  itemTagsSelected: string[]
  latestSession?: { displayTitle?: string; updatedAt: number; deviceInfo?: { clientName?: string; deviceName?: string } } | null
}

export interface OnlineUser {
  id: string
  username: string
  session?: { displayTitle?: string } | null
}

export interface LibraryFolder {
  id: string
  fullPath: string
  libraryId?: string
}

export interface LibrarySettings {
  coverAspectRatio: number
  disableWatcher: boolean
  autoScanCronExpression: string | null
  skipMatchingMediaWithAsin?: boolean
  skipMatchingMediaWithIsbn?: boolean
  audiobooksOnly?: boolean
  epubsAllowScriptedContent?: boolean
  hideSingleBookSeries?: boolean
  onlyShowLaterBooksInContinueSeries?: boolean
  metadataPrecedence?: string[]
  podcastSearchRegion?: string
  markAsFinishedPercentComplete: number | null
  markAsFinishedTimeRemaining: number | null
}

export interface AdminLibrary {
  id: string
  name: string
  folders: LibraryFolder[]
  displayOrder: number
  icon: string
  mediaType: 'book' | 'podcast'
  provider: string
  settings: LibrarySettings
  lastScan?: number | null
  createdAt: number
  lastUpdate: number
}

export interface LibraryStats {
  totalItems: number
  totalSize: number
  totalDuration: number
  numAudioTracks?: number
  totalAuthors?: number
  totalGenres?: number
}

export interface LibraryStatsDetail extends LibraryStats {
  largestItems: { id: string; title: string | null; size: number }[]
  longestItems: { id: string; title: string | null; duration: number | null }[]
  authorsWithCount?: { id: string; name: string; count: number }[]
  genresWithCount: { genre: string; count: number }[]
}

export interface ServerStats {
  books: { totalSize: number; numItems: number; numAudioFiles: number }
  podcasts: { totalSize: number; numItems: number; numAudioFiles: number }
  total: { totalSize: number; numItems: number; numAudioFiles: number }
}

export interface YearStats {
  numListeningSessions: number
  numBooksAdded: number
  numAuthorsAdded: number
  totalBooksAddedSize: number
  totalBooksAddedDuration: number
  booksAddedWithCovers: string[]
  totalBooksSize: number
  totalBooksDuration: number
  totalListeningTime: number
  numBooks: number
  topAuthors: { name: string; time: number }[]
  topNarrators: { name: string; time: number }[]
  topGenres: { genre: string; time: number }[]
}

export interface MetadataProvider {
  id: string
  name: string
  mediaType: 'book' | 'podcast'
  url: string
  authHeaderValue: string | null
  createdAt: number
}

/** Review queues (a TaleVault Server addition: the official server answers 404). */
export type ReviewFieldValue = string | string[] | { name: string; sequence: string | null }[] | null
export interface ReviewField {
  key: 'title' | 'subtitle' | 'authors' | 'narrators' | 'series' | 'publishedYear' | 'publisher' | 'description' | 'genres' | 'language' | 'isbn' | 'asin'
  current: ReviewFieldValue
  proposed: ReviewFieldValue
}
export interface MatchProposal {
  itemId: string
  libraryId: string
  provider: string
  foundAt: number
  title: string
  author: string
  confidence: number | null
  cover: string | null
  hasCover: boolean
  fields: ReviewField[]
}
export interface MatchProgress {
  libraryId: string
  provider: string
  done: number
  total: number
  found: number
  finished: boolean
  error: string | null
}
export interface ReviewItem {
  id: string
  title: string
  author: string
  relPath: string
  duration: number
  size: number
  numAudioFiles: number
  hasEbook: boolean
  hasCover: boolean
  addedAt: number
}
export interface DuplicateGroup {
  key: string
  kind: 'duplicate' | 'misgrouped'
  reasons: string[]
  items: ReviewItem[]
}

export interface Task {
  id: string
  action: string
  data: { libraryId?: string; libraryName?: string; scanResults?: { added: number; updated: number; missing: number; text: string } }
  title: string | null
  description: string | null
  error: string | null
  isFailed: boolean
  isFinished: boolean
  startedAt: number | null
  finishedAt: number | null
}

/** The server settings an admin can change with PATCH /api/settings (and the read-only ones shown alongside). */
export interface ServerSettings {
  version: string
  scannerFindCovers: boolean
  scannerCoverProvider: string
  scannerParseSubtitle: boolean
  scannerPreferMatchedMetadata: boolean
  scannerDisableWatcher: boolean
  storeCoverWithItem: boolean
  storeMetadataWithItem: boolean
  sortingIgnorePrefix: boolean
  sortingPrefixes: string[]
  backupSchedule: string | false
  backupsToKeep: number
  maxBackupSize: number
  loggerDailyLogsToKeep: number
  loggerScannerLogsToKeep: number
  logLevel: number
  allowIframe: boolean
  chromecastEnabled: boolean
  dateFormat: string
  timeFormat: string
  language: string
}

/** A backup on the server: a zip of its database and covers. */
export interface Backup {
  id: string
  filename: string
  fileSize: number
  createdAt: number
  serverVersion: string
  datePretty: string
}

/** One line of the server's log, as the daily log files and the live log send it. */
export interface LogLine {
  timestamp: string
  source: string
  message: string
  levelName: string
  level: number
}

/** A listening session as the server stores it: one stretch of someone playing something. */
export interface ListeningSession {
  id: string
  userId: string
  user?: { id: string; username: string } | null
  libraryItemId: string
  episodeId?: string | null
  mediaType: 'book' | 'podcast'
  displayTitle: string
  displayAuthor: string
  duration: number
  /** 0 direct play, 1 direct stream, 2 transcode, 3 played offline in an app */
  playMethod: number
  mediaPlayer?: string
  deviceInfo?: { clientName?: string; clientVersion?: string; deviceName?: string; osName?: string; browserName?: string; manufacturer?: string; model?: string; ipAddress?: string } | null
  timeListening: number
  startTime: number
  currentTime: number
  startedAt: number
  updatedAt: number
}

export type SessionSort = 'updatedAt' | 'timeListening' | 'displayTitle' | 'duration'

/** An API key: a long-lived token for scripts and other services, acting as one account. */
export interface ApiKey {
  id: string
  name: string
  isActive: boolean
  expiresAt: string | null
  lastUsedAt: string | null
  createdAt: string
  userId: string
  user: { id: string; username: string; type: string } | null
}

/** An event the server can send a notification for, with the template variables it fills in. */
export interface NotificationEvent {
  name: string
  requiresLibrary: boolean
  libraryMediaType?: 'book' | 'podcast'
  description: string
  variables: string[]
  defaults: { title: string; body: string }
}

/** A notification: when the event happens, Apprise sends the title and body to each URL. */
export interface AppNotification {
  id: string
  libraryId: string | null
  eventName: string
  urls: string[]
  titleTemplate: string
  bodyTemplate: string
  enabled: boolean
  type: string | null
  lastFiredAt: number | null
  lastAttemptFailed: boolean
  numConsecutiveFailedAttempts: number
  numTimesFired: number
}

export interface NotificationSettings {
  appriseApiUrl: string | null
  maxFailedAttempts: number
  maxNotificationQueue: number
  notifications: AppNotification[]
}

export type NotificationDraft = Pick<AppNotification, 'libraryId' | 'eventName' | 'urls' | 'titleTemplate' | 'bodyTemplate' | 'enabled' | 'type'>

/** An e-reader that ebooks can be emailed to, and who may send to it. */
export interface EreaderDevice {
  name: string
  email: string
  availabilityOption: 'adminOrUp' | 'userOrUp' | 'guestOrUp' | 'specificUsers'
  users?: string[]
}

/** The server's outgoing mail (SMTP) settings. */
export interface EmailSettings {
  host: string | null
  port: number
  secure: boolean
  rejectUnauthorized: boolean
  user: string | null
  pass: string | null
  testAddress: string | null
  fromAddress: string | null
  ereaderDevices: EreaderDevice[]
}

/** How people sign in: passwords, OpenID Connect (single sign-on), and the OpenID provider's details. */
export interface AuthSettings {
  authLoginCustomMessage: string | null
  authActiveAuthMethods: ('local' | 'openid')[]
  authOpenIDIssuerURL: string | null
  authOpenIDAuthorizationURL: string | null
  authOpenIDTokenURL: string | null
  authOpenIDUserInfoURL: string | null
  authOpenIDJwksURL: string | null
  authOpenIDLogoutURL: string | null
  authOpenIDClientID: string | null
  authOpenIDClientSecret: string | null
  authOpenIDTokenSigningAlgorithm: string | null
  authOpenIDButtonText: string | null
  authOpenIDAutoLaunch: boolean
  authOpenIDAutoRegister: boolean
  authOpenIDMatchExistingBy: 'username' | 'email' | null
  authOpenIDMobileRedirectURIs: string[]
  authOpenIDGroupClaim: string | null
  authOpenIDAdvancedPermsClaim: string | null
  authOpenIDSubfolderForRedirectURLs: string | null
}

/** What an OpenID provider publishes about itself. */
export interface IssuerConfig {
  issuer: string
  authorization_endpoint: string
  token_endpoint: string
  userinfo_endpoint: string
  end_session_endpoint?: string
  jwks_uri: string
  id_token_signing_alg_values_supported?: string[]
}

/** An open RSS feed: a book, collection or series published as a podcast feed. */
export interface RssFeed {
  id: string
  slug: string
  userId: string
  entityType: 'libraryItem' | 'collection' | 'series'
  entityId: string
  feedUrl: string
  meta: { title: string; description: string | null; author: string | null; preventIndexing: boolean }
  episodes: unknown[]
  createdAt: number
  updatedAt: number
}

/** Tags and genres go in the path base64-encoded (UTF-8), as the server expects. */
const b64 = (v: string) => encodeURIComponent(btoa(String.fromCharCode(...new TextEncoder().encode(v))))

const del = <T>(path: string) => request<T>(path, { method: 'DELETE' })
const patch = <T>(path: string, body: unknown) => request<T>(path, { method: 'PATCH', body })

export const admin = {
  users: () => get<{ users: AdminUser[] }>('/api/users?include=latestSession').then((r) => r.users),
  usersOnline: () => get<{ usersOnline: OnlineUser[] }>('/api/users/online').then((r) => r.usersOnline),
  createUser: (u: { username: string; password: string; email?: string | null; type: UserType; isActive: boolean; permissions: Permissions }) =>
    post<{ user: AdminUser }>('/api/users', u).then((r) => r.user),
  /** Only the fields given change. A password is only sent when it is being changed. */
  updateUser: (id: string, u: Partial<Pick<AdminUser, 'username' | 'email' | 'type' | 'isActive' | 'permissions'>> & { password?: string }) =>
    patch<{ user: AdminUser }>(`/api/users/${id}`, u).then((r) => r.user),
  deleteUser: (id: string) => del<unknown>(`/api/users/${id}`),
  unlinkOpenId: (id: string) => patch<unknown>(`/api/users/${id}/openid-unlink`, {}),

  libraries: () => get<{ libraries: AdminLibrary[] }>('/api/libraries').then((r) => r.libraries.sort((a, b) => a.displayOrder - b.displayOrder)),
  libraryStats: (id: string) => get<LibraryStatsDetail>(`/api/libraries/${id}/stats`),
  serverStats: () => get<ServerStats>('/api/stats/server'),
  yearStats: (year: number) => get<YearStats>(`/api/stats/year/${year}`),

  tags: () => get<{ tags: string[] }>('/api/tags').then((r) => r.tags),
  genres: () => get<{ genres: string[] }>('/api/genres').then((r) => r.genres),
  /** Renames on every item; renaming to one that exists merges them. */
  renameTag: (tag: string, newTag: string) =>
    post<{ tagMerged: boolean; numItemsUpdated: number }>('/api/tags/rename', { tag, newTag }).then((r) => ({ merged: r.tagMerged, numItemsUpdated: r.numItemsUpdated })),
  renameGenre: (genre: string, newGenre: string) =>
    post<{ genreMerged: boolean; numItemsUpdated: number }>('/api/genres/rename', { genre, newGenre }).then((r) => ({ merged: r.genreMerged, numItemsUpdated: r.numItemsUpdated })),
  deleteTag: (tag: string) => del<{ numItemsUpdated: number }>(`/api/tags/${b64(tag)}`),
  deleteGenre: (genre: string) => del<{ numItemsUpdated: number }>(`/api/genres/${b64(genre)}`),
  /** Book providers for matching, the server's own and custom ones. */
  bookProviders: () => get<{ providers: { books: { value: string; text: string }[] } }>('/api/search/providers').then((r) => r.providers.books),
  duplicates: (libraryId: string) => get<{ groups: DuplicateGroup[] }>(`/api/shelf/review/duplicates?libraryId=${libraryId}`).then((r) => r.groups),
  dismissDuplicate: (key: string) => post<unknown>('/api/shelf/review/duplicates/dismiss', { key }),
  matchReview: (libraryId: string) => get<{ matches: MatchProposal[]; progress: MatchProgress | null }>(`/api/shelf/review/matches?libraryId=${libraryId}`),
  findMatches: (libraryId: string, provider: string) =>
    post<{ progress: MatchProgress }>('/api/shelf/review/matches/find', { libraryId, provider }).then((r) => r.progress),
  rejectMatch: (itemId: string) => post<unknown>(`/api/shelf/review/matches/${itemId}/resolve`),
  /** Saves the chosen fields (and the cover) through the ordinary item update, then takes the match off the queue. */
  approveMatch: async (m: MatchProposal, keys: ReviewField['key'][], useCover: boolean) => {
    const metadata: Record<string, unknown> = {}
    for (const f of m.fields) {
      if (!keys.includes(f.key)) continue
      if (f.key === 'authors') metadata.authors = (f.proposed as string[]).map((name) => ({ name }))
      else metadata[f.key] = f.proposed
    }
    if (Object.keys(metadata).length) await patch<unknown>(`/api/items/${m.itemId}/media`, { metadata })
    if (useCover && m.cover) await post<unknown>(`/api/items/${m.itemId}/cover`, { url: m.cover })
    await post<unknown>(`/api/shelf/review/matches/${m.itemId}/resolve`)
  },
  /** Deletes the item and its files from disk. */
  deleteItemFiles: (id: string) => del<unknown>(`/api/items/${id}?hard=1`),
  metadataProviders: () => get<{ providers: MetadataProvider[] }>('/api/custom-metadata-providers').then((r) => r.providers),
  addMetadataProvider: (p: { name: string; url: string; mediaType: 'book' | 'podcast'; authHeaderValue?: string }) =>
    post<{ provider: MetadataProvider }>('/api/custom-metadata-providers', p).then((r) => r.provider),
  deleteMetadataProvider: (id: string) => del<unknown>(`/api/custom-metadata-providers/${id}`),
  createLibrary: (l: { name: string; mediaType: 'book' | 'podcast'; icon: string; provider: string; folders: { fullPath: string }[]; settings: Partial<LibrarySettings> }) =>
    post<AdminLibrary>('/api/libraries', l),
  /** folders, if given, is the whole list: existing folders keep their id, new ones have only fullPath. A folder left out is removed with its items. */
  updateLibrary: (id: string, l: { name?: string; icon?: string; provider?: string; folders?: { id?: string; fullPath: string }[]; settings?: Partial<LibrarySettings> }) =>
    patch<AdminLibrary>(`/api/libraries/${id}`, l),
  deleteLibrary: (id: string) => del<unknown>(`/api/libraries/${id}`),
  /** Starts a scan and returns once the server has accepted it; the scan runs on as a task. */
  scanLibrary: (id: string, force = false) => post<unknown>(`/api/libraries/${id}/scan${force ? '?force=1' : ''}`),
  reorderLibraries: (order: { id: string; newOrder: number }[]) => post<unknown>('/api/libraries/order', order),
  /** Folders on the server, for picking a library folder. With no path: the top level. */
  directories: (path?: string) =>
    get<{ posix: boolean; directories: { path: string; dirname: string }[] }>(`/api/filesystem${path ? `?path=${encodeURIComponent(path)}` : ''}`),

  backups: () => get<{ backups: Backup[]; backupLocation: string; backupPathEnvSet: boolean }>('/api/backups'),
  /** Makes a backup now; returns the new list. */
  createBackup: () => post<{ backups: Backup[] }>('/api/backups').then((r) => r.backups),
  deleteBackup: (id: string) => del<{ backups: Backup[] }>(`/api/backups/${id}`).then((r) => r.backups),
  /** Replaces the server's database and covers with the backup's. Every client then reloads. */
  applyBackup: (id: string) => get<unknown>(`/api/backups/${id}/apply`),
  uploadBackup: async (file: File) => {
    const body = new FormData()
    body.append('file', file)
    const res = await authFetch('/api/backups/upload', { method: 'POST', body })
    if (!res.ok) throw new ApiError(res.status, (await res.text().catch(() => '')) || res.statusText)
    return ((await res.json()) as { backups: Backup[] }).backups
  },
  downloadBackup: (b: Backup) => saveDownload(`/api/backups/${b.id}/download`, b.filename),
  updateBackupPath: (path: string) => patch<unknown>('/api/backups/path', { path }),

  /** The last 5000 lines of today's log. */
  todaysLog: () => get<{ currentDailyLogs: LogLine[] }>('/api/logger-data').then((r) => r.currentDailyLogs),

  /** Stored sessions, newest first unless sorted otherwise; page counts from 0. */
  sessions: (o: { page: number; itemsPerPage: number; userId?: string; sort?: SessionSort; desc?: boolean }) => {
    const q = new URLSearchParams({ page: String(o.page), itemsPerPage: String(o.itemsPerPage), sort: o.sort ?? 'updatedAt', desc: o.desc === false ? '0' : '1' })
    if (o.userId) q.set('user', o.userId)
    return get<{ total: number; numPages: number; page: number; sessions: ListeningSession[] }>(`/api/sessions?${q}`)
  },
  /** Sessions playing now on any device. */
  openSessions: () => get<{ sessions: ListeningSession[] }>('/api/sessions/open').then((r) => r.sessions),
  /** Ends a session playing now, keeping what it has played. */
  closeSession: (id: string) => post<unknown>(`/api/session/${id}/close`),
  deleteSessions: (ids: string[]) => post<unknown>('/api/sessions/batch/delete', { sessions: ids }),

  apiKeys: () => get<{ apiKeys: ApiKey[] }>('/api/api-keys').then((r) => r.apiKeys),
  /** expiresIn is in seconds; none for a key that never expires. The key itself is only ever returned here. */
  createApiKey: (k: { name: string; userId: string; expiresIn?: number; isActive: boolean }) =>
    post<{ apiKey: ApiKey & { apiKey: string } }>('/api/api-keys', k).then((r) => r.apiKey),
  updateApiKey: (id: string, k: { userId?: string; isActive?: boolean }) => patch<{ apiKey: ApiKey }>(`/api/api-keys/${id}`, k).then((r) => r.apiKey),
  deleteApiKey: (id: string) => del<unknown>(`/api/api-keys/${id}`),

  notifications: () => get<{ data: { events: NotificationEvent[] }; settings: NotificationSettings }>('/api/notifications'),
  /** All three are sent: the server resets any left out. */
  updateNotificationSettings: (s: Pick<NotificationSettings, 'appriseApiUrl' | 'maxFailedAttempts' | 'maxNotificationQueue'>) => patch<unknown>('/api/notifications', s),
  createNotification: (n: NotificationDraft) => post<NotificationSettings>('/api/notifications', n),
  updateNotification: (id: string, n: Partial<NotificationDraft>) => patch<NotificationSettings>(`/api/notifications/${id}`, { ...n, id }),
  deleteNotification: (id: string) => del<NotificationSettings>(`/api/notifications/${id}`),
  /** Sends this notification once with sample values. */
  testNotification: (id: string) => get<unknown>(`/api/notifications/${id}/test`),

  emailSettings: () => get<{ settings: EmailSettings }>('/api/emails/settings').then((r) => r.settings),
  updateEmailSettings: (s: Partial<Omit<EmailSettings, 'ereaderDevices'>>) => patch<{ settings: EmailSettings }>('/api/emails/settings', s).then((r) => r.settings),
  /** Sends a test email to the test address (or the from address). */
  testEmail: () => post<unknown>('/api/emails/test'),
  /** The whole list of e-readers. */
  updateEreaders: (ereaderDevices: EreaderDevice[]) => post<{ ereaderDevices: EreaderDevice[] }>('/api/emails/ereader-devices', { ereaderDevices }).then((r) => r.ereaderDevices),

  authSettings: () => get<AuthSettings>('/api/auth-settings'),
  /** Only the fields given change. updated is false when nothing did. */
  updateAuthSettings: (s: Partial<AuthSettings>) => patch<{ updated: boolean }>('/api/auth-settings', s),
  /** Reads an OpenID provider's discovery document, through the server. */
  issuerConfig: (issuer: string) => get<IssuerConfig>(`/auth/openid/config?issuer=${encodeURIComponent(issuer)}`),

  feeds: () => get<{ feeds: RssFeed[] }>('/api/feeds').then((r) => r.feeds),
  closeFeed: (id: string) => post<unknown>(`/api/feeds/${id}/close`),

  tasks: () => get<{ tasks: Task[] }>('/api/tasks').then((r) => r.tasks),

  /** The full settings come with /api/authorize. */
  serverSettings: () => post<{ serverSettings: ServerSettings }>('/api/authorize').then((r) => r.serverSettings),
  updateServerSettings: (s: Partial<ServerSettings>) => patch<{ serverSettings: ServerSettings }>('/api/settings', s).then((r) => r.serverSettings),
  updateSortingPrefixes: (sortingPrefixes: string[]) =>
    patch<{ serverSettings: ServerSettings }>('/api/sorting-prefixes', { sortingPrefixes }).then((r) => r.serverSettings),
  validateCron: (expression: string) => post<unknown>('/api/validate-cron', { expression })
}

/** Fetches a file with the account's token and hands it to the browser to save. */
async function saveDownload(path: string, filename: string) {
  const res = await authFetch(path)
  if (!res.ok) throw new ApiError(res.status, (await res.text().catch(() => '')) || res.statusText)
  const url = URL.createObjectURL(await res.blob())
  const a = Object.assign(document.createElement('a'), { href: url, download: filename })
  document.body.append(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 60_000)
}

/** What each account type starts with, as the server sets it. */
export function defaultPermissions(type: UserType): Permissions {
  const adminOrUp = type === 'root' || type === 'admin'
  return {
    download: true,
    update: adminOrUp,
    delete: type === 'root',
    upload: adminOrUp,
    createEreader: adminOrUp,
    accessAllLibraries: true,
    accessAllTags: true,
    accessExplicitContent: adminOrUp,
    selectedTagsNotAccessible: false,
    librariesAccessible: [],
    itemTagsSelected: []
  }
}
