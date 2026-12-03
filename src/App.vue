<script setup lang="ts">
import { computed, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useAuth } from './stores/auth'
import { usePlayer } from './stores/player'
import PlayerBar from './components/PlayerBar.vue'

const auth = useAuth()
const player = usePlayer()
const route = useRoute()
const router = useRouter()
const query = ref('')

const showShell = computed(() => auth.isLoggedIn && route.name !== 'login')

function openLibrary(id: string) {
  auth.setLibrary(id)
  router.push({ name: 'library', params: { libraryId: id } })
}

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
          <RouterLink to="/" class="nav-link" exact-active-class="nav-active">Home</RouterLink>
          <p class="mt-4 px-3 pb-1 text-xs font-medium tracking-wide text-ink-500 uppercase">Libraries</p>
          <button
            v-for="lib in auth.libraries"
            :key="lib.id"
            class="nav-link text-left"
            :class="{ 'nav-active': route.name === 'library' && route.params.libraryId === lib.id }"
            @click="openLibrary(lib.id)"
          >
            {{ lib.name }}
          </button>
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
  </div>
  <RouterView v-else />
</template>

<style scoped>
@reference './styles.css';
.nav-link {
  @apply rounded-md px-3 py-2 text-ink-300 transition-colors hover:bg-ink-800 hover:text-ink-100;
}
.nav-active {
  @apply bg-ink-800 text-ink-100;
}
</style>
