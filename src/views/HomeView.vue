<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { abs } from '@/api/abs'
import { isNetworkError } from '@/api/client'
import type { Shelf } from '@/api/types'
import { online } from '@/lib/network'
import { useAuth } from '@/stores/auth'
import ContinueTile from '@/components/ContinueTile.vue'
import AuthorCard from '@/components/AuthorCard.vue'
import NarratorCard from '@/components/NarratorCard.vue'
import ItemCard from '@/components/ItemCard.vue'
import SeriesCard from '@/components/SeriesCard.vue'
import Icon from '@/components/Icon.vue'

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
      shelves.value = (await abs.personalized(id)).filter((s) => s.entities.length)
    } catch (e) {
      if (isNetworkError(e)) offline.value = true
      else error.value = e instanceof Error ? e.message : String(e)
    } finally {
      loading.value = false
    }
  },
  { immediate: true }
)

// "Continue listening" gets compact tiles at the top; the other shelves scroll sideways.
const isContinue = (s: Shelf) => s.id === 'continue-listening'
const greeting = computed(() => {
  const h = new Date().getHours()
  return h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening'
})
</script>

<template>
  <div class="space-y-8 px-4 pt-4 pb-8 md:px-8 md:pt-2">
    <header class="flex items-end justify-between gap-4">
      <div class="min-w-0">
        <p class="text-[13px] text-ink-500">{{ greeting }}, {{ auth.user?.username }}</p>
        <h1 class="truncate text-2xl font-extrabold tracking-tight md:text-[26px]">{{ auth.currentLibrary?.name ?? 'Home' }}</h1>
      </div>
      <label v-if="auth.libraries.length > 1" class="relative md:hidden">
        <span class="sr-only">Library</span>
        <select
          :value="auth.currentLibrary?.id"
          class="chip appearance-none bg-transparent pr-7"
          aria-label="Library"
          @change="auth.setLibrary(($event.target as HTMLSelectElement).value)"
        >
          <option v-for="l in auth.libraries" :key="l.id" :value="l.id">{{ l.name }}</option>
        </select>
        <Icon name="down" class="pointer-events-none absolute top-1/2 right-2.5 h-3.5 w-3.5 -translate-y-1/2 text-ink-500" />
      </label>
    </header>

    <div v-if="offline" class="rounded-xl border border-dashed border-ink-700 p-8 text-center text-ink-300">
      Your server can't be reached right now.
      <RouterLink to="/downloads" class="text-accent hover:underline">Play something you've downloaded</RouterLink>.
    </div>
    <p v-else-if="error" class="text-red-300">{{ error }}</p>
    <div v-else-if="loading" class="grid gap-2.5 md:grid-cols-2 xl:grid-cols-3">
      <div v-for="n in 6" :key="n" class="h-16 animate-pulse rounded-md bg-ink-800" />
    </div>
    <p v-else-if="!shelves.length" class="text-ink-500">Nothing here yet.</p>

    <section v-for="shelf in shelves" :key="shelf.id" class="space-y-3">
      <h2 class="text-[17px] font-bold tracking-tight">{{ shelf.label }}</h2>
      <template v-if="isContinue(shelf) && shelf.type !== 'series' && shelf.type !== 'authors' && shelf.type !== 'narrators'">
        <!-- Larger screens: tiles. Phones: covers that scroll sideways. -->
        <div class="hidden gap-2.5 md:grid md:grid-cols-2 xl:grid-cols-3">
          <ContinueTile v-for="item in shelf.entities.slice(0, 9)" :key="item.id + (item.recentEpisode?.id ?? '')" :item="item" />
        </div>
        <div class="md:hidden">
          <div class="shelf-row">
            <ItemCard v-for="item in shelf.entities.slice(0, 12)" :key="item.id + (item.recentEpisode?.id ?? '')" :item="item" class="shelf-cell" />
          </div>
        </div>
      </template>
      <div v-else class="shelf-row">
        <template v-if="shelf.type === 'series'">
          <SeriesCard v-for="series in shelf.entities" :key="series.id" :series="series" :library-id="auth.currentLibrary!.id" class="shelf-cell" />
        </template>
        <template v-else-if="shelf.type === 'authors'">
          <AuthorCard v-for="author in shelf.entities" :key="author.id" :author="author" class="shelf-cell" />
        </template>
        <template v-else-if="shelf.type === 'narrators'">
          <NarratorCard v-for="n in shelf.entities" :key="n.name" :narrator="n" :library-id="auth.currentLibrary!.id" class="shelf-cell" />
        </template>
        <template v-else>
          <ItemCard v-for="item in shelf.entities.slice(0, 16)" :key="item.id + (item.recentEpisode?.id ?? '')" :item="item" class="shelf-cell" />
        </template>
      </div>
    </section>
  </div>
</template>

<style scoped>
@reference '../styles.css';
.shelf-row {
  @apply no-scrollbar -mx-4 flex snap-x scroll-px-4 gap-3 overflow-x-auto px-4 pb-1 md:-mx-8 md:scroll-px-8 md:gap-5 md:px-8;
}
.shelf-cell {
  @apply w-28 shrink-0 snap-start md:w-36;
}
</style>
