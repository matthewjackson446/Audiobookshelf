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
import Icon from './components/Icon.vue'
import PlayerBar from './components/PlayerBar.vue'
import UpdateBanner from './components/UpdateBanner.vue'

const auth = useAuth()
const player = usePlayer()
useLive()
useDownloads()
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
  { label: 'You', icon: 'user' as const, to: { name: 'you' }, active: route.name === 'you' }
])
const isActive = (names: string[], libraryId: string) => names.includes(String(route.name)) && route.params.libraryId === libraryId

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
      <aside class="hidden w-60 shrink-0 flex-col gap-6 border-r border-ink-800 bg-ink-900 p-4 md:flex">
        <RouterLink to="/" class="flex items-center gap-2 px-2 text-lg font-semibold">
          <img src="/icon.svg" class="h-7 w-7" alt="" />
          Shelf
        </RouterLink>
        <form @submit.prevent="search">
          <input v-model="query" type="search" placeholder="Search" class="w-full rounded-md bg-ink-800 px-3 py-2 text-sm outline-none placeholder:text-ink-500 focus:ring-2 focus:ring-accent/60" />
        </form>
        <nav class="flex flex-col gap-1 text-sm">
          <RouterLink to="/" class="nav-link" exact-active-class="nav-active"><Icon name="home" class="h-4 w-4" />Home</RouterLink>
          <RouterLink to="/downloads" class="nav-link" exact-active-class="nav-active"><Icon name="download" class="h-4 w-4" />Downloads</RouterLink>
          <template v-for="lib in auth.libraries" :key="lib.id">
            <p class="mt-4 px-3 pb-1 text-xs font-medium tracking-wide text-ink-500 uppercase">{{ lib.name }}</p>
            <RouterLink :to="{ name: 'library', params: { libraryId: lib.id } }" class="nav-link" exact-active-class="nav-active">
              <Icon name="books" class="h-4 w-4" />{{ lib.mediaType === 'podcast' ? 'Podcasts' : 'Books' }}
            </RouterLink>
            <RouterLink v-if="lib.mediaType === 'podcast'" :to="{ name: 'latest', params: { libraryId: lib.id } }" class="nav-link" :class="{ 'nav-active': isActive(['latest'], lib.id) }">
              <Icon name="queue" class="h-4 w-4" />Latest episodes
            </RouterLink>
            <template v-else>
              <RouterLink :to="{ name: 'series-list', params: { libraryId: lib.id } }" class="nav-link" :class="{ 'nav-active': isActive(['series-list', 'series'], lib.id) }">
                <Icon name="series" class="h-4 w-4" />Series
              </RouterLink>
              <RouterLink
                :to="{ name: 'authors', params: { libraryId: lib.id } }"
                class="nav-link"
                :class="{ 'nav-active': isActive(['authors'], lib.id) || (route.name === 'author' && lib.id === libId) }"
              >
                <Icon name="authors" class="h-4 w-4" />Authors
              </RouterLink>
              <RouterLink :to="{ name: 'collections', params: { libraryId: lib.id } }" class="nav-link" :class="{ 'nav-active': isActive(['collections', 'collection'], lib.id) }">
                <Icon name="collection" class="h-4 w-4" />Collections
              </RouterLink>
            </template>
            <RouterLink :to="{ name: 'playlists', params: { libraryId: lib.id } }" class="nav-link" :class="{ 'nav-active': isActive(['playlists', 'playlist'], lib.id) }">
              <Icon name="playlist" class="h-4 w-4" />Playlists
            </RouterLink>
          </template>
        </nav>
        <div class="mt-auto flex items-center justify-between gap-2 px-2 text-xs text-ink-500">
          <RouterLink to="/you" class="flex min-w-0 items-center gap-1.5 hover:text-ink-100" :class="{ 'text-ink-100': route.name === 'you' }">
            <Icon name="user" class="h-4 w-4 shrink-0" /><span class="truncate">{{ auth.user?.username }} · Stats &amp; settings</span>
          </RouterLink>
          <button class="shrink-0 hover:text-ink-100" @click="logout">Log out</button>
        </div>
      </aside>
      <main class="min-w-0 flex-1 overflow-y-auto">
        <UpdateBanner />
        <div v-if="!online || auth.offline" role="status" class="sticky top-0 z-20 flex items-center gap-2 bg-ink-800/95 px-5 py-2 text-sm text-ink-100 backdrop-blur">
          <Icon name="offline" class="h-4 w-4 shrink-0 text-accent" />
          <span>{{ online ? "Can't reach your server." : "You're offline." }} Your downloads still play, and progress syncs when you reconnect.</span>
          <RouterLink v-if="route.name !== 'downloads'" to="/downloads" class="ml-auto shrink-0 text-accent hover:underline">Downloads</RouterLink>
        </div>
        <RouterView />
      </main>
    </div>
    <PlayerBar />
    <nav class="flex border-t border-ink-800 bg-ink-900 pb-[env(safe-area-inset-bottom)] md:hidden">
      <RouterLink
        v-for="t in tabs"
        :key="t.label"
        :to="t.to"
        class="flex flex-1 flex-col items-center gap-0.5 py-2 text-[11px]"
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
  @apply flex items-center gap-2.5 rounded-md px-3 py-2 text-ink-300 transition-colors hover:bg-ink-800 hover:text-ink-100;
}
.nav-active {
  @apply bg-ink-800 text-ink-100;
}
</style>
