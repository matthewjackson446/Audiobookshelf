<script setup lang="ts">
import { computed } from 'vue'
import { abs } from '@/api/abs'
import type { LibraryItem } from '@/api/types'
import { usePlayer } from '@/stores/player'
import { useAuth } from '@/stores/auth'
import { useDownloads } from '@/stores/downloads'
import { hasAudio, shownProgress } from '@/lib/media'
import Icon from './Icon.vue'
import { formatDuration } from '@/lib/format'

const props = defineProps<{ item: LibraryItem }>()
const player = usePlayer()
const auth = useAuth()
const downloads = useDownloads()

const cover = computed(() => abs.coverUrl(props.item))
const meta = computed(() => props.item.media.metadata)
// Episode shelves (latest episodes, continue listening) carry the episode on the podcast item.
const episode = computed(() => props.item.recentEpisode ?? null)
const title = computed(() => episode.value?.title ?? meta.value.title)
const author = computed(() => (episode.value ? meta.value.title : (meta.value.authorName ?? meta.value.author ?? '')))
// The signed-in user's progress list is kept current by live updates; shelf items don't always carry progress.
const mediaProgress = computed(() => auth.progressFor(props.item.id, episode.value?.id) ?? (episode.value ? null : props.item.userMediaProgress))
const progress = computed(() => shownProgress(props.item, mediaProgress.value))
const finished = computed(() => mediaProgress.value?.isFinished)
const playable = computed(() => hasAudio(props.item) || !!episode.value)
const isCurrent = computed(() => player.session?.libraryItemId === props.item.id && (player.session.episodeId ?? null) === (episode.value?.id ?? null))
const length = computed(() => (episode.value ? '' : formatDuration(props.item.media.duration)))
const downloaded = computed(() => downloads.has(props.item.id, episode.value?.id) || (!episode.value && downloads.hasEbook(props.item.id)))
</script>

<template>
  <RouterLink :to="{ name: 'item', params: { id: item.id } }" class="group flex flex-col gap-2">
    <div class="relative aspect-square overflow-hidden rounded-md bg-ink-800 shadow-md shadow-black/30">
      <img v-if="cover" :src="cover" :alt="title" loading="lazy" class="h-full w-full object-cover" />
      <div v-else class="flex h-full items-center justify-center p-3 text-center text-sm text-ink-300">{{ title }}</div>
      <button
        v-if="playable"
        class="absolute right-2 bottom-2 flex h-9 w-9 items-center justify-center rounded-full bg-accent text-ink-950 shadow-lg transition max-md:hidden md:translate-y-1 md:opacity-0 md:group-hover:translate-y-0 md:group-hover:opacity-100 md:focus:opacity-100"
        :class="{ 'opacity-100': isCurrent }"
        :aria-label="isCurrent && player.playing ? 'Pause' : 'Play'"
        @click.prevent="player.play(item.id, episode?.id)"
      >
        <Icon :name="isCurrent && player.playing ? 'pause' : 'play'" class="h-4 w-4" :class="{ 'ml-0.5': !(isCurrent && player.playing) }" />
      </button>
      <div v-if="progress > 0 && !finished" class="absolute inset-x-0 bottom-0 h-1 bg-black/50">
        <div class="h-full bg-accent" :style="{ width: `${progress * 100}%` }" />
      </div>
      <span v-if="downloaded" class="absolute right-1.5 bottom-1.5 rounded-full bg-black/70 p-1 text-accent group-hover:opacity-0" title="Downloaded"><Icon name="download" class="h-3 w-3" /></span>
      <span v-if="finished" class="absolute top-1.5 left-1.5 rounded bg-black/70 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-300">Finished</span>
    </div>
    <div class="min-w-0">
      <p class="truncate text-[13px] font-semibold group-hover:underline">{{ title }}</p>
      <p class="truncate text-xs text-ink-500">{{ author }}<template v-if="length"> · {{ length }}</template></p>
    </div>
  </RouterLink>
</template>
