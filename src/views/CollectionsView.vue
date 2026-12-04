<script setup lang="ts">
import { ref, watch } from 'vue'
import { abs } from '@/api/abs'
import type { Collection, Playlist } from '@/api/types'
import { useAuth } from '@/stores/auth'
import LibraryTabs from '@/components/LibraryTabs.vue'
import StackCard from '@/components/StackCard.vue'

// Lists collections (shared, per library) or playlists (yours), depending on the route.
const props = defineProps<{ libraryId: string; kind: 'collections' | 'playlists' }>()
const auth = useAuth()
const collections = ref<Collection[]>([])
const playlists = ref<Playlist[]>([])
const loading = ref(true)

watch(
  () => [props.libraryId, props.kind],
  async () => {
    auth.setLibrary(props.libraryId)
    loading.value = true
    try {
      if (props.kind === 'collections') collections.value = await abs.collections(props.libraryId)
      else playlists.value = await abs.playlists(props.libraryId)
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
      <h1 class="text-2xl font-extrabold tracking-tight md:text-[26px]">{{ kind === 'collections' ? 'Collections' : 'Your playlists' }}</h1>
      <LibraryTabs :library-id="libraryId" />
    </header>
    <p v-if="loading" class="text-ink-500">Loading…</p>
    <template v-else-if="kind === 'collections'">
      <p v-if="!collections.length" class="text-ink-500">No collections yet. Use "Add to…" on a book to start one.</p>
      <div class="grid grid-cols-3 gap-x-3 gap-y-5 sm:grid-cols-[repeat(auto-fill,minmax(9rem,1fr))] md:gap-x-5">
        <StackCard v-for="c in collections" :key="c.id" :name="c.name" :items="c.books" :count="c.books.length" noun="book" :to="{ name: 'collection', params: { libraryId, id: c.id } }" />
      </div>
    </template>
    <template v-else>
      <p v-if="!playlists.length" class="text-ink-500">No playlists yet. Use "Add to…" on a book or episode to start one.</p>
      <div class="grid grid-cols-3 gap-x-3 gap-y-5 sm:grid-cols-[repeat(auto-fill,minmax(9rem,1fr))] md:gap-x-5">
        <StackCard
          v-for="p in playlists"
          :key="p.id"
          :name="p.name"
          :items="p.items.map((i) => i.libraryItem)"
          :count="p.items.length"
          noun="item"
          :to="{ name: 'playlist', params: { libraryId, id: p.id } }"
        />
      </div>
    </template>
  </div>
</template>
