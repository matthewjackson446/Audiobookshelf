<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { online } from './lib/network'
import { installNativeHooks, mini } from './lib/native'
import { useAuth } from './stores/auth'
import { useDownloads } from './stores/downloads'
import { usePendingProgress } from './stores/pendingProgress'
import { useLive } from './stores/live'
import { usePlayer } from './stores/player'
import FullPlayer from './components/FullPlayer.vue'
import MiniPlayer from './components/MiniPlayer.vue'
import Icon, { type IconName } from './components/Icon.vue'
import PlayerBar from './components/PlayerBar.vue'
import UpdateBanner from './components/UpdateBanner.vue'

const auth = useAuth()
const player = usePlayer()
const live = useLive()
const downloads = useDownloads()
usePendingProgress() // uploads offline progress when the connection returns
installNativeHooks() // Windows and Android apps only
const route = useRoute()
const router = useRouter()
const query = ref('')

const showShell = computed(() => auth.isLoggedIn && route.name !== 'login')
const libId = computed(() => auth.currentLibrary?.id ?? '')

// Bottom tabs on phones; the same destinations as the sidebar.
const LIBRARY_ROUTES = ['library', 'series-list', 'series', 'authors', 'author', 'latest', 'collections', 'collection', 'playlists', 'playlist']
const tabs = computed(() => [
  { label: 'Home', icon: 'home' as const, to: { name: 'home' }, active: route.name === 'home' },
  // No library yet (still loading, or none shared with this user): the tab goes Home rather than break the bar.
  { label: 'Library', icon: 'library' as const, to: libId.value ? { name: 'library', params: { libraryId: libId.value } } : { name: 'home' }, active: LIBRARY_ROUTES.includes(String(route.name)) },
  { label: 'Downloads', icon: 'download' as const, to: { name: 'downloads' }, active: route.name === 'downloads' },
  { label: 'Search', icon: 'search' as const, to: { name: 'search' }, active: route.name === 'search' },
  { label: 'You', icon: 'user' as const, to: { name: 'you' }, active: route.name === 'you' || route.path.startsWith('/admin') }
])
const isActive = (names: string[], libraryId: string) => names.includes(String(route.name)) && route.params.libraryId === libraryId
const libraryLinks = (lib: { id: string; mediaType: 'book' | 'podcast' }) => {
  const p = { libraryId: lib.id }
  const l = (label: string, icon: IconName, name: string, also: string[] = []) => ({ label, icon, to: { name, params: p }, active: isActive([name, ...also], lib.id) })
  return lib.mediaType === 'podcast'
    ? [l('Podcasts', 'books', 'library'), l('Latest episodes', 'queue', 'latest'), l('Playlists', 'playlist', 'playlists', ['playlist'])]
    : [
        l('Books', 'books', 'library'),
        l('Series', 'series', 'series-list', ['series']),
        { ...l('Authors', 'authors', 'authors'), active: isActive(['authors'], lib.id) || (route.name === 'author' && lib.id === libId.value) },
        l('Narrators', 'mic', 'narrators'),
        l('Collections', 'collection', 'collections', ['collection']),
        l('Playlists', 'playlist', 'playlists', ['playlist'])
      ]
}
const downloadCount = computed(() => downloads.list.length)
const initial = computed(() => (auth.user?.username ?? '?').slice(0, 1).toUpperCase())

// Refresh the "pick up where you left off" prompt whenever progress changes.
watch(
  () => [auth.isLoggedIn, auth.user?.mediaProgress?.reduce((t, p) => Math.max(t, p.lastUpdate), 0)],
  () => auth.isLoggedIn && player.loadResume(),
  { immediate: true }
)

function search() {
  if (query.value.trim()) router.push({ name: 'search', query: { q: query.value.trim() } })
}

async function logout() {
  await player.stop()
  await auth.logout()
  router.push({ name: 'login' })
}
</script>

<template>
  <MiniPlayer v-if="showShell && mini" />
  <!-- Kept mounted (v-show) under the mini player, so the page is as you left it. -->
  <div v-if="showShell" v-show="!mini" class="flex h-full flex-col">
    <div class="flex min-h-0 flex-1">
      <aside class="hidden w-58 shrink-0 flex-col gap-5 overflow-y-auto border-r border-ink-800 bg-ink-900 px-3 pt-5 pb-4 md:flex">
        <RouterLink to="/" class="flex items-center gap-2.5 px-2 text-base font-bold tracking-tight">
          <img src="/icon.svg" class="h-6.5 w-6.5" alt="" />
          TaleVault
        </RouterLink>
        <nav class="flex flex-col gap-0.5 text-[13px]" aria-label="Main">
          <RouterLink to="/" class="nav-link" exact-active-class="nav-active"><Icon name="home" class="nav-icon" />Home</RouterLink>
          <RouterLink to="/search" class="nav-link" exact-active-class="nav-active"><Icon name="search" class="nav-icon" />Search</RouterLink>
          <RouterLink to="/downloads" class="nav-link" exact-active-class="nav-active">
            <Icon name="download" class="nav-icon" />Downloads<span v-if="downloadCount" class="ml-auto text-[11px] text-ink-500 tabular-nums">{{ downloadCount }}</span>
          </RouterLink>
        </nav>
        <nav v-for="lib in auth.libraries" :key="lib.id" class="flex flex-col gap-0.5 text-[13px]" :aria-label="lib.name">
          <p class="truncate px-2.5 pb-1 text-[11px] font-semibold tracking-wider text-ink-500 uppercase">{{ lib.name }}</p>
          <RouterLink v-for="l in libraryLinks(lib)" :key="l.label" :to="l.to" class="nav-link" :class="{ 'nav-active': l.active }">
            <Icon :name="l.icon" class="nav-icon" />{{ l.label }}
          </RouterLink>
        </nav>
        <nav v-if="auth.isAdmin" class="mt-auto flex flex-col gap-0.5 text-[13px]" aria-label="Server">
          <RouterLink to="/admin" class="nav-link" active-class="nav-active"><Icon name="settings" class="nav-icon" />Administration</RouterLink>
        </nav>
        <div class="flex items-center gap-2.5 rounded-lg border border-ink-800 p-2" :class="{ 'mt-auto': !auth.isAdmin }">
          <RouterLink to="/you" class="flex min-w-0 flex-1 items-center gap-2.5" title="Stats and settings">
            <span class="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-ink-700 text-xs font-semibold">{{ initial }}</span>
            <span class="min-w-0">
              <span class="block truncate text-[13px] font-semibold" :class="{ 'text-accent': route.name === 'you' }">{{ auth.user?.username }}</span>
              <span class="block truncate text-[11px] text-ink-500">Stats &amp; settings</span>
            </span>
          </RouterLink>
          <button class="icon-btn h-8 w-8" aria-label="Log out" title="Log out" @click="logout"><Icon name="logout" class="h-4 w-4" /></button>
        </div>
      </aside>
      <main class="min-w-0 flex-1 overflow-y-auto">
        <UpdateBanner />
        <div v-if="!online || auth.offline" role="status" class="sticky top-0 z-30 flex items-center gap-2 bg-ink-800/95 px-5 py-2 text-sm text-ink-100 backdrop-blur">
          <Icon name="offline" class="h-4 w-4 shrink-0 text-accent" />
          <span>{{ online ? "Can't reach your server." : "You're offline." }} Your downloads still play, and progress syncs when you reconnect.</span>
          <RouterLink v-if="route.name !== 'downloads'" to="/downloads" class="ml-auto shrink-0 text-accent hover:underline">Downloads</RouterLink>
        </div>
        <!-- Desktop top bar: history and search. Phones use the Search tab. -->
        <div v-else class="sticky top-0 z-20 hidden items-center gap-2 bg-ink-950/75 px-8 py-3 backdrop-blur-md md:flex">
          <button class="icon-btn h-7 w-7 bg-ink-800" aria-label="Back" title="Back" @click="router.back()"><Icon name="chevronLeft" class="h-4 w-4" /></button>
          <button class="icon-btn h-7 w-7 bg-ink-800" aria-label="Forward" title="Forward" @click="router.forward()"><Icon name="chevronRight" class="h-4 w-4" /></button>
          <form class="ml-1 w-full max-w-sm" role="search" @submit.prevent="search">
            <label class="flex items-center gap-2 rounded-full bg-ink-800 px-3 py-1.5 focus-within:ring-2 focus-within:ring-accent/50">
              <Icon name="search" class="h-3.5 w-3.5 shrink-0 text-ink-500" />
              <input v-model="query" type="search" placeholder="Search books, authors, series" aria-label="Search" class="w-full bg-transparent text-[13px] outline-none placeholder:text-ink-500" />
            </label>
          </form>
          <span class="ml-auto flex items-center gap-1.5 text-xs text-ink-500" :title="live.connected ? 'Live updates on' : 'Live updates reconnecting'">
            <span class="h-1.5 w-1.5 rounded-full" :class="live.connected ? 'bg-emerald-400' : 'bg-ink-500'" />
            {{ live.connected ? 'Connected' : 'Connecting…' }}
          </span>
        </div>
        <RouterView />
      </main>
    </div>
    <PlayerBar />
    <nav class="flex border-t border-ink-800 bg-ink-900 px-2 pb-[max(0.5rem,env(safe-area-inset-bottom))] md:hidden" aria-label="Tabs">
      <RouterLink
        v-for="t in tabs"
        :key="t.label"
        :to="t.to"
        class="flex flex-1 flex-col items-center gap-0.5 pt-2 pb-1 text-[10px] font-medium"
        :class="t.active ? 'text-accent' : 'text-ink-500'"
      >
        <Icon :name="t.icon" class="h-5 w-5" />{{ t.label }}
      </RouterLink>
    </nav>
    <FullPlayer v-if="player.expanded && player.session" />
  </div>
  <RouterView v-else />
</template>

<style scoped>
@reference './styles.css';
.nav-link {
  @apply flex items-center gap-3 rounded-md px-2.5 py-1.5 font-medium text-ink-300 transition-colors hover:bg-ink-800 hover:text-ink-100;
}
.nav-icon {
  @apply h-4 w-4 shrink-0 text-ink-500;
}
.nav-active {
  @apply bg-ink-800 font-semibold text-ink-100;
}
.nav-active .nav-icon {
  @apply text-accent;
}
</style>
