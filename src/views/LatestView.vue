<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { abs } from '@/api/abs'
import type { LibraryItem, RecentEpisode } from '@/api/types'
import { useAuth } from '@/stores/auth'
import EpisodeRow from '@/components/EpisodeRow.vue'
import LibraryTabs from '@/components/LibraryTabs.vue'

const props = defineProps<{ libraryId: string }>()
const auth = useAuth()
const episodes = ref<RecentEpisode[]>([])
const loading = ref(true)

// EpisodeRow wants the podcast as a library item; build a minimal one from the episode's podcast.
const asItem = (e: RecentEpisode): LibraryItem => ({
  id: e.libraryItemId,
  libraryId: props.libraryId,
  mediaType: 'podcast',
  media: { coverPath: e.podcast.coverPath, metadata: { title: e.podcast.metadata.title } }
})
// The server leaves out episodes you've finished; also drop ones finished since the page loaded.
const shown = computed(() => episodes.value.filter((e) => !auth.progressFor(e.libraryItemId, e.id)?.isFinished))

watch(
  () => props.libraryId,
  async (id) => {
    auth.setLibrary(id)
    loading.value = true
    try {
      episodes.value = await abs.recentEpisodes(id, 100)
    } finally {
      loading.value = false
    }
  },
  { immediate: true }
)
</script>

<template>
  <div class="space-y-6 px-4 pt-4 pb-8 md:px-8 md:pt-2">
    <header class="space-y-4">
      <h1 class="text-2xl font-extrabold tracking-tight md:text-[26px]">Latest episodes</h1>
      <LibraryTabs :library-id="libraryId" />
      <p class="text-sm text-ink-500">Unplayed episodes from all your podcasts, newest first.</p>
    </header>
    <p v-if="loading" class="text-ink-500">Loading…</p>
    <p v-else-if="!shown.length" class="text-ink-500">You're all caught up.</p>
    <ul v-else class="divide-y divide-ink-800/70">
      <EpisodeRow v-for="e in shown" :key="e.id" :item="asItem(e)" :episode="e" show-podcast />
    </ul>
  </div>
</template>
