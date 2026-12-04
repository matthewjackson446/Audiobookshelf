<script setup lang="ts">
import { computed, ref } from 'vue'
import { abs } from '@/api/abs'
import type { LibraryItem, PodcastEpisode } from '@/api/types'
import { formatDuration } from '@/lib/format'
import { useAuth } from '@/stores/auth'
import { usePlayer } from '@/stores/player'
import { queueEntry, useQueue } from '@/stores/queue'
import AddToListDialog from './AddToListDialog.vue'
import DownloadButton from './DownloadButton.vue'
import Icon from './Icon.vue'

// One podcast episode: play, progress, played toggle, queue and download.
const props = defineProps<{ item: LibraryItem; episode: PodcastEpisode; showPodcast?: boolean }>()
const auth = useAuth()
const player = usePlayer()
const queue = useQueue()
const addingTo = ref(false)

const progress = computed(() => auth.progressFor(props.item.id, props.episode.id))
const played = computed(() => !!progress.value?.isFinished)
const length = computed(() => props.episode.duration ?? props.episode.audioFile?.duration ?? 0)
const isCurrent = computed(() => player.session?.libraryItemId === props.item.id && player.session.episodeId === props.episode.id)
const queued = computed(() => queue.has(props.item.id, props.episode.id))
const cover = computed(() => (props.showPodcast ? abs.coverUrl(props.item, 120) : null))

const status = computed(() => {
  if (played.value) return 'Played'
  const p = progress.value
  if (p && p.currentTime > 0) return `${formatDuration(p.duration - p.currentTime)} left`
  return formatDuration(length.value)
})

function togglePlayed() {
  abs.markFinished(props.item.id, !played.value, props.episode.id)
}
function toggleQueue() {
  if (queued.value) queue.drop(props.item.id, props.episode.id)
  else queue.add(queueEntry(props.item, props.episode))
}
</script>

<template>
  <li class="flex items-center gap-3 rounded-md px-2 py-2 hover:bg-ink-800/60" :class="{ 'opacity-60': played && !isCurrent }">
    <button
      class="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-ink-800 hover:bg-accent hover:text-ink-950"
      :class="{ 'bg-accent text-ink-950': isCurrent }"
      :aria-label="`${isCurrent && player.playing ? 'Pause' : 'Play'} ${episode.title}`"
      @click="player.play(item.id, episode.id)"
    >
      <Icon :name="isCurrent && player.playing ? 'pause' : 'play'" class="h-3.5 w-3.5" :class="{ 'ml-0.5': !(isCurrent && player.playing) }" />
    </button>
    <img v-if="cover" :src="cover" alt="" class="h-10 w-10 shrink-0 rounded object-cover" />
    <div class="min-w-0 flex-1">
      <p class="truncate text-[13px] font-semibold" :class="{ 'text-accent': isCurrent }">{{ episode.title }}</p>
      <p class="truncate text-xs text-ink-500">
        <template v-if="showPodcast">{{ item.media.metadata.title }} · </template>
        <template v-if="episode.publishedAt">{{ new Date(episode.publishedAt).toLocaleDateString() }} · </template>{{ status }}
      </p>
      <div v-if="progress && !played && progress.progress > 0" class="mt-1 h-0.5 w-32 overflow-hidden rounded bg-ink-700">
        <div class="h-full bg-accent" :style="{ width: `${progress.progress * 100}%` }" />
      </div>
    </div>
    <button class="icon-btn h-8 w-8" :class="queued ? 'text-accent' : 'text-ink-500'" :aria-label="queued ? 'Remove from queue' : 'Add to queue'" :title="queued ? 'Remove from queue' : 'Add to queue'" @click="toggleQueue">
      <Icon name="listPlus" class="h-4 w-4" />
    </button>
    <button class="icon-btn h-8 w-8" :class="played ? 'text-accent' : 'text-ink-500'" :aria-label="played ? 'Mark as unplayed' : 'Mark as played'" :title="played ? 'Mark as unplayed' : 'Mark as played'" @click="togglePlayed">
      <Icon name="circleCheck" class="h-4 w-4" />
    </button>
    <button v-if="!auth.offline" class="icon-btn h-8 w-8 text-ink-500" aria-label="Add to playlist" title="Add to playlist" @click="addingTo = true">
      <Icon name="folderPlus" class="h-4 w-4" />
    </button>
    <DownloadButton :item-id="item.id" :episode-id="episode.id" compact class="h-8 w-8 text-ink-500" />
    <AddToListDialog v-if="addingTo" :item="item" :episode="episode" @close="addingTo = false" />
  </li>
</template>
