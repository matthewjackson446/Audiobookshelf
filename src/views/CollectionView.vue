<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { abs } from '@/api/abs'
import type { Collection, Playlist } from '@/api/types'
import { stripHtml } from '@/lib/format'
import { useAuth } from '@/stores/auth'
import { usePlayer } from '@/stores/player'
import { queueEntry } from '@/stores/queue'
import EpisodeRow from '@/components/EpisodeRow.vue'
import Icon from '@/components/Icon.vue'
import ItemCard from '@/components/ItemCard.vue'

// One collection (books) or playlist (books and/or episodes), with "Play all".
const props = defineProps<{ libraryId: string; id: string; kind: 'collection' | 'playlist' }>()
const auth = useAuth()
const player = usePlayer()
const collection = ref<Collection | null>(null)
const playlist = ref<Playlist | null>(null)
const error = ref<string | null>(null)

watch(
  () => [props.id, props.kind],
  async () => {
    collection.value = playlist.value = null
    error.value = null
    try {
      if (props.kind === 'collection') collection.value = await abs.collection(props.id)
      else playlist.value = await abs.playlist(props.id)
    } catch (e) {
      error.value = e instanceof Error ? e.message : String(e)
    }
  },
  { immediate: true }
)

const name = computed(() => collection.value?.name ?? playlist.value?.name ?? '')
const description = computed(() => collection.value?.description ?? playlist.value?.description)
// Unfinished entries, in order, for "Play all".
const entries = computed(() => {
  if (collection.value) return collection.value.books.filter((b) => !auth.progressFor(b.id)?.isFinished).map((b) => queueEntry(b))
  return (playlist.value?.items ?? []).filter((i) => !auth.progressFor(i.libraryItemId, i.episodeId)?.isFinished).map((i) => queueEntry(i.libraryItem, i.episode))
})
const count = computed(() => collection.value?.books.length ?? playlist.value?.items.length ?? 0)
</script>

<template>
  <div v-if="error" class="p-10 text-red-300">{{ error }}</div>
  <div v-else-if="!collection && !playlist" class="p-10 text-ink-500">Loading…</div>
  <div v-else class="space-y-8 p-5 lg:p-10">
    <header class="space-y-3">
      <RouterLink :to="{ name: kind === 'collection' ? 'collections' : 'playlists', params: { libraryId } }" class="text-sm text-ink-500 hover:text-ink-100">
        ← {{ kind === 'collection' ? 'Collections' : 'Playlists' }}
      </RouterLink>
      <h1 class="text-3xl font-semibold">{{ name }}</h1>
      <p class="text-sm text-ink-500">{{ count }} {{ kind === 'collection' ? 'books' : 'items' }} · {{ entries.length }} unfinished</p>
      <p v-if="description" class="max-w-3xl text-ink-300">{{ stripHtml(description) }}</p>
      <button v-if="entries.length" class="flex items-center gap-2 rounded-full bg-accent px-5 py-2.5 text-sm font-medium text-ink-950 hover:bg-accent-strong" @click="player.playAll(entries)">
        <Icon name="play" class="h-4 w-4" /> Play all
      </button>
    </header>
    <div v-if="collection" class="grid grid-cols-2 gap-5 sm:grid-cols-4 lg:grid-cols-6">
      <ItemCard v-for="b in collection.books" :key="b.id" :item="b" />
    </div>
    <ul v-else-if="playlist" class="divide-y divide-ink-800 rounded-xl border border-ink-800 bg-ink-900/60">
      <template v-for="i in playlist.items" :key="i.libraryItemId + (i.episodeId ?? '')">
        <EpisodeRow v-if="i.episode" :item="i.libraryItem" :episode="i.episode" show-podcast />
        <li v-else class="p-3"><ItemCard :item="i.libraryItem" class="w-28" /></li>
      </template>
    </ul>
  </div>
</template>
