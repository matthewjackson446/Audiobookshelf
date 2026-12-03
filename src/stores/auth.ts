import { defineStore } from 'pinia'
import { computed, ref } from 'vue'
import { abs } from '@/api/abs'
import type { Library, User } from '@/api/types'

const TOKEN_KEY = 'shelf.token'
const LIBRARY_KEY = 'shelf.libraryId'

export const useAuth = defineStore('auth', () => {
  const token = ref<string | null>(localStorage.getItem(TOKEN_KEY))
  const user = ref<User | null>(null)
  const serverVersion = ref<string | null>(null)
  const libraries = ref<Library[]>([])
  const currentLibraryId = ref<string | null>(localStorage.getItem(LIBRARY_KEY))

  const isLoggedIn = computed(() => !!user.value)
  const currentLibrary = computed(() => libraries.value.find((l) => l.id === currentLibraryId.value) ?? libraries.value[0] ?? null)

  function setToken(t: string | null) {
    token.value = t
    if (t) localStorage.setItem(TOKEN_KEY, t)
    else localStorage.removeItem(TOKEN_KEY)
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
    if (!libraries.value.some((l) => l.id === currentLibraryId.value)) {
      const fallback = defaultLibraryId ?? libraries.value[0]?.id
      if (fallback) setLibrary(fallback)
    }
  }

  async function login(username: string, password: string) {
    const res = await abs.login(username, password)
    await afterLogin(res.user, res.userDefaultLibraryId, res.serverSettings?.version)
  }

  /** Restore a saved session on page load. Returns false when the user must log in. */
  async function restore() {
    if (!token.value) return false
    try {
      const res = await abs.authorize()
      await afterLogin(res.user, res.userDefaultLibraryId, res.serverSettings?.version)
      return true
    } catch {
      clear()
      return false
    }
  }

  function clear() {
    setToken(null)
    user.value = null
    libraries.value = []
  }

  async function logout() {
    await abs.logout().catch(() => {})
    clear()
  }

  return { token, user, serverVersion, libraries, currentLibrary, currentLibraryId, isLoggedIn, setToken, setLibrary, login, restore, logout, clear }
})
