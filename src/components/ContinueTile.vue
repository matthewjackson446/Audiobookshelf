<script setup lang="ts">
import { computed } from 'vue'
import { abs } from '@/api/abs'
import type { LibraryItem } from '@/api/types'
import { formatDuration } from '@/lib/format'
import { shownProgress } from '@/lib/media'
import { useAuth } from '@/stores/auth'
import { usePlayer } from '@/stores/player'
import Icon from './Icon.vue'

// A compact "continue listening" tile: cover, title, progress and time left, with a play button.
const props = defineProps<{ item: LibraryItem }>()
const auth = useAuth()
const player = usePlayer()

const episode = computed(() => props.item.recentEpisode ?? null)
const title = computed(() => episode.value?.title ?? props.item.media.metadata.title)
const cover = computed(() => abs.coverUrl(props.item, 200))
const mediaProgress = computed(() => auth.progressFor(props.item.id, episode.value?.id) ?? (episode.value ? null : props.item.userMediaProgress))
const progress = computed(() => shownProgress(props.item, mediaProgress.value))
const left = computed(() => {
  const p = mediaProgress.value
  return p?.duration ? `${formatDuration(Math.max(60, p.duration - p.currentTime))} left` : ''
})
const isCurrent = computed(() => player.session?.libraryItemId === props.item.id && (player.session.episodeId ?? null) === (episode.value?.id ?? null))
const label = computed(() => (isCurrent.value && player.playing ? 'Pause' : 'Play'))
</script>

<template>
  <RouterLink
    :to="{ name: 'item', params: { id: item.id } }"
    class="group flex h-16 items-center gap-3 overflow-hidden rounded-md pr-3 transition-colors"
    :class="isCurrent ? 'bg-ink-750' : 'bg-ink-800 hover:bg-ink-750'"
  >
    <img v-if="cover" :src="cover" alt="" class="h-16 w-16 shrink-0 object-cover" loading="lazy" />
    <div v-else class="h-16 w-16 shrink-0 bg-ink-700" />
    <div class="min-w-0 flex-1">
      <p class="truncate text-[13px] font-semibold">{{ title }}</p>
      <div class="mt-1.5 flex items-center gap-2">
        <div class="h-0.75 w-16 shrink-0 overflow-hidden rounded-full bg-white/10"><div class="h-full bg-accent" :style="{ width: `${progress * 100}%` }" /></div>
        <span class="truncate text-[11px] text-ink-500">{{ left }}</span>
      </div>
    </div>
    <button
      class="flex h-8 w-8 shrink-0 items-center justify-center rounded-full transition"
      :class="isCurrent ? 'bg-accent text-ink-950' : 'text-ink-300 opacity-0 group-hover:bg-accent group-hover:text-ink-950 group-hover:opacity-100 focus:opacity-100'"
      :aria-label="`${label} ${title}`"
      @click.prevent="isCurrent ? player.toggle() : player.play(item.id, episode?.id)"
    >
      <Icon :name="isCurrent && player.playing ? 'playing' : 'play'" class="h-3.5 w-3.5" />
    </button>
  </RouterLink>
</template>
