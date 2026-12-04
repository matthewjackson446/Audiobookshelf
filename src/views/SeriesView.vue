<script setup lang="ts">
import { hasAudio } from '@/lib/media'
import { computed, ref, watch } from 'vue'
import { abs } from '@/api/abs'
import type { LibraryItem, Series } from '@/api/types'
import { formatDuration, stripHtml } from '@/lib/format'
import { useAuth } from '@/stores/auth'
import { usePlayer } from '@/stores/player'
import Icon from '@/components/Icon.vue'
import ItemCard from '@/components/ItemCard.vue'

const props = defineProps<{ libraryId: string; seriesId: string }>()
const auth = useAuth()
const player = usePlayer()
const series = ref<Series | null>(null)
const books = ref<LibraryItem[]>([])
const error = ref<string | null>(null)

watch(
  () => [props.libraryId, props.seriesId],
  async ([libraryId, seriesId]) => {
    series.value = null
    books.value = []
    error.value = null
    try {
      const [s, b] = await Promise.all([abs.seriesOne(libraryId, seriesId), abs.seriesBooks(libraryId, seriesId)])
      series.value = s
      books.value = b.results
    } catch (e) {
      error.value = e instanceof Error ? e.message : String(e)
    }
  },
  { immediate: true }
)

const totalDuration = computed(() => books.value.reduce((t, b) => t + (b.media.duration ?? 0), 0))
const finishedCount = computed(() => books.value.filter((b) => auth.progressFor(b.id)?.isFinished).length)
// Continue the book in progress, otherwise start the first unfinished one.
const nextUp = computed(
  () =>
    books.value.find((b) => {
      const p = auth.progressFor(b.id)
      return hasAudio(b) && p && !p.isFinished && p.progress > 0
    }) ?? books.value.find((b) => hasAudio(b) && !auth.progressFor(b.id)?.isFinished)
)
</script>

<template>
  <div v-if="error" class="p-10 text-red-300">{{ error }}</div>
  <div v-else-if="!series" class="p-10 text-ink-500">Loading…</div>
  <div v-else class="space-y-8 px-4 pt-4 pb-8 md:px-8 md:pt-2">
    <header class="space-y-3">
      <RouterLink :to="{ name: 'series-list', params: { libraryId } }" class="text-sm text-ink-500 hover:text-ink-100">← Series</RouterLink>
      <h1 class="text-2xl font-extrabold tracking-tight md:text-[26px]">{{ series.name }}</h1>
      <p class="text-sm text-ink-500">
        {{ books.length }} {{ books.length === 1 ? 'book' : 'books' }} · {{ formatDuration(totalDuration) }}
        <template v-if="finishedCount"> · {{ finishedCount }} finished</template>
      </p>
      <p v-if="series.description" class="max-w-3xl text-ink-300">{{ stripHtml(series.description) }}</p>
      <button
        v-if="nextUp"
        class="flex items-center gap-2 rounded-full bg-accent px-5 py-2.5 text-sm font-medium text-ink-950 hover:bg-accent-strong"
        @click="player.play(nextUp.id)"
      >
        <Icon name="play" class="h-4 w-4" />
        {{ auth.progressFor(nextUp.id)?.progress ? 'Continue' : 'Start' }} {{ nextUp.media.metadata.title }}
      </button>
    </header>
    <div class="grid grid-cols-3 gap-x-3 gap-y-5 sm:grid-cols-[repeat(auto-fill,minmax(9rem,1fr))] md:gap-x-5">
      <div v-for="(book, i) in books" :key="book.id" class="relative">
        <span class="absolute -top-2 -left-2 z-10 flex h-7 min-w-7 items-center justify-center rounded-full bg-ink-700 px-1.5 text-xs font-semibold shadow">
          {{ book.media.metadata.series?.[0]?.sequence ?? (book.media.metadata.seriesName?.match(/#(\S+)$/)?.[1] || i + 1) }}
        </span>
        <ItemCard :item="book" />
      </div>
    </div>
  </div>
</template>
