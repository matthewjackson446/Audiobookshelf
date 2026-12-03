<script setup lang="ts">
import { ref, watch } from 'vue'
import { abs } from '@/api/abs'
import { isNetworkError } from '@/api/client'
import type { Shelf } from '@/api/types'
import { online } from '@/lib/network'
import { useAuth } from '@/stores/auth'
import AuthorCard from '@/components/AuthorCard.vue'
import ItemCard from '@/components/ItemCard.vue'
import SeriesCard from '@/components/SeriesCard.vue'

const auth = useAuth()
const shelves = ref<Shelf[]>([])
const loading = ref(true)
const error = ref<string | null>(null)
const offline = ref(false)

watch(
  // Reload when the connection comes back.
  () => [auth.currentLibrary?.id, online.value] as const,
  async ([id]) => {
    if (!id) return
    loading.value = true
    error.value = null
    offline.value = false
    try {
      // Narrator shelves have no page to link to yet.
      shelves.value = (await abs.personalized(id)).filter((s) => s.type !== 'narrators' && s.entities.length)
    } catch (e) {
      if (isNetworkError(e)) offline.value = true
      else error.value = e instanceof Error ? e.message : String(e)
    } finally {
      loading.value = false
    }
  },
  { immediate: true }
)
</script>

<template>
  <div class="space-y-10 p-5 lg:p-10">
    <header class="flex flex-wrap items-end justify-between gap-4">
      <div>
        <p class="text-sm text-ink-500">Welcome back, {{ auth.user?.username }}</p>
        <h1 class="text-3xl font-semibold">{{ auth.currentLibrary?.name ?? 'Home' }}</h1>
      </div>
      <select
        v-if="auth.libraries.length > 1"
        :value="auth.currentLibrary?.id"
        class="rounded-md bg-ink-800 px-3 py-2 text-sm md:hidden"
        aria-label="Library"
        @change="auth.setLibrary(($event.target as HTMLSelectElement).value)"
      >
        <option v-for="l in auth.libraries" :key="l.id" :value="l.id">{{ l.name }}</option>
      </select>
    </header>

    <div v-if="offline" class="rounded-xl border border-dashed border-ink-700 p-8 text-center text-ink-300">
      Your server can't be reached right now.
      <RouterLink to="/downloads" class="text-accent hover:underline">Play something you've downloaded</RouterLink>.
    </div>
    <p v-else-if="error" class="text-red-300">{{ error }}</p>
    <div v-else-if="loading" class="grid grid-cols-3 gap-4 sm:grid-cols-4 lg:grid-cols-6">
      <div v-for="n in 6" :key="n" class="aspect-square animate-pulse rounded-lg bg-ink-800" />
    </div>
    <p v-else-if="!shelves.length" class="text-ink-500">Nothing here yet.</p>

    <section v-for="shelf in shelves" :key="shelf.id" class="space-y-4">
      <h2 class="text-lg font-semibold">{{ shelf.label }}</h2>
      <!-- Phones scroll each shelf sideways; larger screens show a grid. -->
      <div class="shelf-row">
        <template v-if="shelf.type === 'series'">
          <SeriesCard v-for="series in shelf.entities" :key="series.id" :series="series" :library-id="auth.currentLibrary!.id" class="shelf-cell" />
        </template>
        <template v-else-if="shelf.type === 'authors'">
          <AuthorCard v-for="author in shelf.entities" :key="author.id" :author="author" class="shelf-cell" />
        </template>
        <template v-else-if="shelf.type !== 'narrators'">
          <ItemCard v-for="item in shelf.entities.slice(0, 12)" :key="item.id + (item.recentEpisode?.id ?? '')" :item="item" class="shelf-cell" />
        </template>
      </div>
    </section>
  </div>
</template>

<style scoped>
@reference '../styles.css';
.shelf-row {
  @apply -mx-5 flex snap-x gap-4 overflow-x-auto px-5 pb-2 sm:mx-0 sm:grid sm:grid-cols-4 sm:gap-5 sm:overflow-visible sm:px-0 lg:grid-cols-6;
}
.shelf-cell {
  @apply w-32 shrink-0 snap-start sm:w-auto;
}
</style>
