<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useAuth } from './stores/auth'
import { useLive } from './stores/live'
import { usePlayer } from './stores/player'
import FullPlayer from './components/FullPlayer.vue'
import Icon from './components/Icon.vue'
import PlayerBar from './components/PlayerBar.vue'

const auth = useAuth()
const player = usePlayer()
useLive()
const route = useRoute()
const router = useRouter()
const query = ref('')

const showShell = computed(() => auth.isLoggedIn && route.name !== 'login')
const libId = computed(() => auth.currentLibrary?.id ?? '')

// Bottom tabs on phones; the same destinations as the sidebar.
const tabs = computed(() => [
  { label: 'Home', icon: 'home' as const, to: { name: 'home' }, active: route.name === 'home' },
  { label: 'Books', icon: 'books' as const, to: { name: 'library', params: { libraryId: libId.value } }, active: route.name === 'library' },
  { label: 'Series', icon: 'series' as const, to: { name: 'series-list', params: { libraryId: libId.value } }, active: route.name === 'series-list' || route.name === 'series' },
  { label: 'Authors', icon: 'authors' as const, to: { name: 'authors', params: { libraryId: libId.value } }, active: route.name === 'authors' || route.name === 'author' },
  { label: 'Search', icon: 'search' as const, to: { name: 'search' }, active: route.name === 'search' }
])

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
  <div v-if="showShell" class="flex h-full flex-col">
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
          <template v-for="lib in auth.libraries" :key="lib.id">
            <p class="mt-4 px-3 pb-1 text-xs font-medium tracking-wide text-ink-500 uppercase">{{ lib.name }}</p>
            <RouterLink :to="{ name: 'library', params: { libraryId: lib.id } }" class="nav-link" exact-active-class="nav-active">
              <Icon name="books" class="h-4 w-4" />{{ lib.mediaType === 'podcast' ? 'Podcasts' : 'Books' }}
            </RouterLink>
            <template v-if="lib.mediaType === 'book'">
              <RouterLink
                :to="{ name: 'series-list', params: { libraryId: lib.id } }"
                class="nav-link"
                :class="{ 'nav-active': ['series-list', 'series'].includes(String(route.name)) && route.params.libraryId === lib.id }"
              >
                <Icon name="series" class="h-4 w-4" />Series
              </RouterLink>
              <RouterLink
                :to="{ name: 'authors', params: { libraryId: lib.id } }"
                class="nav-link"
                :class="{ 'nav-active': route.name === 'authors' && route.params.libraryId === lib.id || (route.name === 'author' && lib.id === libId) }"
              >
                <Icon name="authors" class="h-4 w-4" />Authors
              </RouterLink>
            </template>
          </template>
        </nav>
        <div class="mt-auto flex items-center justify-between px-2 text-xs text-ink-500">
          <span>{{ auth.user?.username }}<template v-if="auth.serverVersion"> · v{{ auth.serverVersion }}</template></span>
          <button class="hover:text-ink-100" @click="logout">Log out</button>
        </div>
      </aside>
      <main class="min-w-0 flex-1 overflow-y-auto">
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
