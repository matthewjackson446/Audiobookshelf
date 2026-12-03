<script setup lang="ts">
import { computed } from 'vue'
import { abs } from '@/api/abs'
import type { LibraryItem } from '@/api/types'
import { usePlayer } from '@/stores/player'
import { useAuth } from '@/stores/auth'

const props = defineProps<{ item: LibraryItem }>()
const player = usePlayer()
const auth = useAuth()

const cover = computed(() => abs.coverUrl(props.item))
const meta = computed(() => props.item.media.metadata)
const author = computed(() => meta.value.authorName ?? meta.value.author ?? '')
// Shelf items don't carry progress, so fall back to the progress list on the signed-in user.
const mediaProgress = computed(
  () => props.item.userMediaProgress ?? auth.user?.mediaProgress?.find((p) => p.libraryItemId === props.item.id && !p.episodeId)
)
const progress = computed(() => mediaProgress.value?.progress ?? 0)
const finished = computed(() => mediaProgress.value?.isFinished)
const isBook = computed(() => props.item.mediaType === 'book')
const isCurrent = computed(() => player.session?.libraryItemId === props.item.id)
</script>

<template>
  <RouterLink :to="{ name: 'item', params: { id: item.id } }" class="group flex flex-col gap-2">
    <div class="relative aspect-square overflow-hidden rounded-lg bg-ink-800 shadow-lg shadow-black/30">
      <img v-if="cover" :src="cover" :alt="meta.title" loading="lazy" class="h-full w-full object-cover transition-transform duration-300 group-hover:scale-105" />
      <div v-else class="flex h-full items-center justify-center p-3 text-center text-sm text-ink-300">{{ meta.title }}</div>
      <button
        v-if="isBook"
        class="absolute right-2 bottom-2 flex h-11 w-11 items-center justify-center rounded-full bg-accent text-ink-950 opacity-0 shadow-lg transition group-hover:opacity-100 focus:opacity-100"
        :class="{ 'opacity-100': isCurrent }"
        :aria-label="isCurrent && player.playing ? 'Pause' : 'Play'"
        @click.prevent="player.play(item.id)"
      >
        <svg v-if="isCurrent && player.playing" viewBox="0 0 24 24" class="h-5 w-5 fill-current"><path d="M6 5h4v14H6zM14 5h4v14h-4z" /></svg>
        <svg v-else viewBox="0 0 24 24" class="ml-0.5 h-5 w-5 fill-current"><path d="M7 4.5v15l13-7.5z" /></svg>
      </button>
      <div v-if="progress > 0 && !finished" class="absolute inset-x-0 bottom-0 h-1 bg-black/50">
        <div class="h-full bg-accent" :style="{ width: `${progress * 100}%` }" />
      </div>
      <span v-if="finished" class="absolute top-2 right-2 rounded bg-black/70 px-1.5 py-0.5 text-[10px] font-medium text-accent">Finished</span>
    </div>
    <div class="min-w-0">
      <p class="truncate text-sm font-medium group-hover:text-accent">{{ meta.title }}</p>
      <p class="truncate text-xs text-ink-500">{{ author }}</p>
    </div>
  </RouterLink>
</template>
