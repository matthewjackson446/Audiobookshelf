import { defineStore } from 'pinia'
import { computed, ref } from 'vue'
import { abs } from '@/api/abs'
import { ApiError } from '@/api/client'
import type { Bookmark, Library, MediaProgress, User } from '@/api/types'

const TOKEN_KEY = 'shelf.token'
const LIBRARY_KEY = 'shelf.libraryId'
// Last signed-in user and libraries, so the app (and downloads) work when the server can't be reached.
const CACHE_KEY = 'shelf.userCache'

export const useAuth = defineStore('auth', () => {
  const token = ref<string | null>(localStorage.getItem(TOKEN_KEY))
  const user = ref<User | null>(null)
  const serverVersion = ref<string | null>(null)
  /** The server sorts titles without "The", "A" etc. (a server setting). */
  const sortingIgnorePrefix = ref(false)
  const libraries = ref<Library[]>([])
  const currentLibraryId = ref<string | null>(localStorage.getItem(LIBRARY_KEY))
  /** Signed in from the saved copy because the server was unreachable. */
  const offline = ref(false)

  const isLoggedIn = computed(() => !!user.value)
  // As the server checks them: collections need these; playlists are always the user's own.
  const canUpdate = computed(() => !!user.value?.permissions?.update)
  const canDelete = computed(() => !!user.value?.permissions?.delete)
  /** Admin and root accounts can open Administration; the server checks each call too. */
  const isAdmin = computed(() => user.value?.type === 'admin' || user.value?.type === 'root')
  const currentLibrary = computed(() => libraries.value.find((l) => l.id === currentLibraryId.value) ?? libraries.value[0] ?? null)

  function setToken(t: string | null) {
    token.value = t
    if (t) localStorage.setItem(TOKEN_KEY, t)
    else localStorage.removeItem(TOKEN_KEY)
  }

  /** The signed-in user's progress for an item (or podcast episode), kept current by live updates. */
  function progressFor(itemId: string, episodeId?: string | null): MediaProgress | undefined {
    return user.value?.mediaProgress?.find((p) => p.libraryItemId === itemId && (p.episodeId ?? null) === (episodeId ?? null))
  }

  /** Apply a progress change pushed by the server (data null means it was removed). */
  function applyProgress(id: string, data: MediaProgress | null) {
    if (!user.value) return
    const list = (user.value.mediaProgress ??= [])
    const i = list.findIndex((p) => p.id === id)
    if (!data) {
      if (i >= 0) list.splice(i, 1)
    } else if (i >= 0) list.splice(i, 1, data)
    else list.push(data)
  }

  /** Replace the user from a server push, keeping the token we hold. */
  function applyUser(u: User) {
    if (user.value && u.id === user.value.id) user.value = { ...u, accessToken: user.value.accessToken }
  }

  function bookmarksFor(itemId: string): Bookmark[] {
    return (user.value?.bookmarks ?? []).filter((b) => b.libraryItemId === itemId).sort((a, b) => a.time - b.time)
  }

  function setBookmarks(next: Bookmark[]) {
    if (user.value) user.value = { ...user.value, bookmarks: next }
  }

  function setLibrary(id: string) {
    currentLibraryId.value = id
    localStorage.setItem(LIBRARY_KEY, id)
  }

  async function afterLogin(u: User, defaultLibraryId?: string, version?: string) {
    user.value = u
    const t = u.accessToken ?? u.token
    if (t) setToken(t)
    serverVersion.value = version ?? serverVersion.value
    libraries.value = await abs.libraries()
    offline.value = false
    saveCache()
    if (!libraries.value.some((l) => l.id === currentLibraryId.value)) {
      const fallback = defaultLibraryId ?? libraries.value[0]?.id
      if (fallback) setLibrary(fallback)
    }
  }

  async function login(username: string, password: string) {
    const res = await abs.login(username, password)
    sortingIgnorePrefix.value = !!res.serverSettings?.sortingIgnorePrefix
    await afterLogin(res.user, res.userDefaultLibraryId, res.serverSettings?.version)
  }

  /** Reload the library list (after an admin adds, renames, reorders or removes one). */
  async function refreshLibraries() {
    libraries.value = await abs.libraries()
    if (!libraries.value.some((l) => l.id === currentLibraryId.value) && libraries.value[0]) setLibrary(libraries.value[0].id)
    saveCache()
  }

  function saveCache() {
    if (!user.value) return
    const { accessToken: _a, token: _t, ...safeUser } = user.value
    localStorage.setItem(CACHE_KEY, JSON.stringify({ user: safeUser, libraries: libraries.value, serverVersion: serverVersion.value }))
  }

  /** Restore a saved session on page load. Returns false when the user must log in. */
  async function restore() {
    if (!token.value) return false
    try {
      const res = await abs.authorize()
      sortingIgnorePrefix.value = !!res.serverSettings?.sortingIgnorePrefix
      await afterLogin(res.user, res.userDefaultLibraryId, res.serverSettings?.version)
      return true
    } catch (e) {
      // Server unreachable (not a rejected token): carry on offline with the saved copy.
      const cached = !(e instanceof ApiError) && localStorage.getItem(CACHE_KEY)
      if (cached) {
        const c = JSON.parse(cached)
        user.value = c.user
        libraries.value = c.libraries
        serverVersion.value = c.serverVersion
        offline.value = true
        return true
      }
      clear()
      return false
    }
  }

  function clear() {
    setToken(null)
    user.value = null
    libraries.value = []
    offline.value = false
    localStorage.removeItem(CACHE_KEY)
  }

  async function logout() {
    await abs.logout().catch(() => {})
    clear()
  }

  return {
    token,
    user,
    serverVersion,
    sortingIgnorePrefix,
    libraries,
    currentLibrary,
    currentLibraryId,
    isLoggedIn,
    offline,
    canUpdate,
    canDelete,
    isAdmin,
    refreshLibraries,
    setToken,
    setLibrary,
    progressFor,
    applyProgress,
    applyUser,
    bookmarksFor,
    setBookmarks,
    login,
    restore,
    logout,
    clear
  }
})
