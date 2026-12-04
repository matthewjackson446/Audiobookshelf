<script setup lang="ts">
import { computed } from 'vue'
import { abs } from '@/api/abs'
import type { LibraryItem } from '@/api/types'
import { formatAgo, formatDuration } from '@/lib/format'
import { hasAudio, shownProgress } from '@/lib/media'
import { useAuth } from '@/stores/auth'
import { useDownloads } from '@/stores/downloads'
import { usePlayer } from '@/stores/player'
import Icon from './Icon.vue'

// One row of the library list: a compact, music-library style alternative to the cover grid.
const props = defineProps<{ item: LibraryItem; index: number }>()
const auth = useAuth()
const player = usePlayer()
const downloads = useDownloads()

const meta = computed(() => props.item.media.metadata)
const isPodcast = computed(() => props.item.mediaType === 'podcast')
const cover = computed(() => abs.coverUrl(props.item, 120))
const author = computed(() => meta.value.authorName ?? meta.value.author ?? '')
const series = computed(() => (isPodcast.value ? `${props.item.media.numEpisodes ?? 0} episodes` : (meta.value.seriesName ?? '')))
const mediaProgress = computed(() => auth.progressFor(props.item.id) ?? props.item.userMediaProgress)
const progress = computed(() => shownProgress(props.item, mediaProgress.value))
const finished = computed(() => !!mediaProgress.value?.isFinished)
const playable = computed(() => hasAudio(props.item))
const isCurrent = computed(() => player.session?.libraryItemId === props.item.id && !player.session.episodeId)
const downloaded = computed(() => downloads.has(props.item.id) || downloads.hasEbook(props.item.id))
</script>

<template>
  <RouterLink
    :to="{ name: 'item', params: { id: item.id } }"
    :aria-label="`${meta.title}${author ? ' by ' + author : ''}`"
    class="row group grid items-center gap-x-4 rounded-md py-2 text-xs text-ink-500 transition-colors hover:bg-ink-800 md:px-3 md:py-1.5"
  >
    <span class="hidden justify-end tabular-nums md:flex">
      <button
        v-if="playable"
        class="hidden text-ink-100 group-hover:block"
        :aria-label="isCurrent && player.playing ? 'Pause' : `Play ${meta.title}`"
        @click.prevent="isCurrent ? player.toggle() : player.play(item.id)"
      >
        <Icon :name="isCurrent && player.playing ? 'pause' : 'play'" class="h-3.5 w-3.5" />
      </button>
      <Icon v-if="isCurrent" name="playing" class="h-3.5 w-3.5 text-accent" :class="{ 'group-hover:hidden': playable }" />
      <span v-else :class="{ 'group-hover:hidden': playable }">{{ index + 1 }}</span>
    </span>
    <span class="flex min-w-0 items-center gap-3">
      <img v-if="cover" :src="cover" alt="" loading="lazy" class="h-11.5 w-11.5 shrink-0 rounded object-cover md:h-9.5 md:w-9.5" />
      <span v-else class="h-11.5 w-11.5 shrink-0 rounded bg-ink-800 md:h-9.5 md:w-9.5" />
      <span class="min-w-0">
        <span class="block truncate text-[13px] font-semibold" :class="isCurrent ? 'text-accent' : 'text-ink-100'">{{ meta.title }}</span>
        <span class="block truncate">{{ author }}<span v-if="series" class="md:hidden"> · {{ series }}</span></span>
        <!-- Phones: length and progress under the title -->
        <span class="mt-0.5 flex items-center gap-1.5 text-[11px] md:hidden">
          <Icon v-if="downloaded" name="download" class="h-3 w-3 text-accent" />
          <span v-if="item.media.duration">{{ formatDuration(item.media.duration) }}</span>
          <template v-if="finished"><Icon name="circleCheck" class="h-3 w-3 text-emerald-400" />Finished</template>
          <template v-else-if="progress > 0">
            <span class="h-0.75 w-10 overflow-hidden rounded-full bg-white/10"><span class="block h-full bg-accent" :style="{ width: `${progress * 100}%` }" /></span>
            {{ Math.round(progress * 100) }}%
          </template>
        </span>
      </span>
    </span>
    <span class="hidden truncate text-ink-300 md:block">{{ series }}</span>
    <span class="hidden truncate xl:block">{{ meta.narratorName }}</span>
    <span class="hidden justify-end gap-1.5 tabular-nums md:flex">
      <Icon v-if="downloaded" name="download" class="h-3.5 w-3.5 text-accent" />{{ formatDuration(item.media.duration) }}
    </span>
    <span class="hidden items-center gap-2 md:flex">
      <template v-if="finished"><Icon name="circleCheck" class="h-3.5 w-3.5 text-emerald-400" />Finished</template>
      <template v-else-if="progress > 0">
        <span class="h-0.75 w-14 overflow-hidden rounded-full bg-white/10"><span class="block h-full bg-accent" :style="{ width: `${progress * 100}%` }" /></span>
        <span class="tabular-nums">{{ Math.round(progress * 100) }}%</span>
      </template>
      <template v-else>—</template>
    </span>
    <span class="hidden xl:block">{{ formatAgo(item.addedAt) }}</span>
  </RouterLink>
</template>

<style scoped>
@reference '../styles.css';
/* Columns: number, title, series, narrator, length, progress, added. Kept in step with LibraryView's header. */
.row {
  grid-template-columns: minmax(0, 1fr);
}
@media (width >= 48rem) {
  .row {
    grid-template-columns: 1.5rem minmax(0, 1fr) minmax(0, 12rem) 4.5rem 7.5rem;
  }
}
@media (width >= 80rem) {
  .row {
    grid-template-columns: 1.5rem minmax(0, 1fr) minmax(0, 12rem) minmax(0, 10rem) 4.5rem 7.5rem 4.5rem;
  }
}
</style>
