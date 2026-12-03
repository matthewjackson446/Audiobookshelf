<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { abs } from '@/api/abs'
import type { LibraryItem } from '@/api/types'
import { formatDuration, formatTime, stripHtml } from '@/lib/format'
import { hasAudio, hasEbook, readableFormat } from '@/lib/media'
import { isNetworkError } from '@/api/client'
import { useAuth } from '@/stores/auth'
import { useDownloads } from '@/stores/downloads'
import { usePendingProgress } from '@/stores/pendingProgress'
import { usePlayer } from '@/stores/player'
import { queueEntry, useQueue } from '@/stores/queue'
import AddToListDialog from '@/components/AddToListDialog.vue'
import DownloadButton from '@/components/DownloadButton.vue'
import EpisodeRow from '@/components/EpisodeRow.vue'
import Icon from '@/components/Icon.vue'

const props = defineProps<{ id: string }>()
const player = usePlayer()
const auth = useAuth()
const downloads = useDownloads()
const pending = usePendingProgress()
const queue = useQueue()
const item = ref<LibraryItem | null>(null)
const error = ref<string | null>(null)

watch(
  () => props.id,
  async (id) => {
    item.value = null
    error.value = null
    try {
      item.value = await abs.item(id)
    } catch (e) {
      // Offline: show what was saved with the download.
      const saved = isNetworkError(e) ? (downloads.get(id) ?? downloads.getEbook(id))?.item : null
      if (saved) item.value = saved
      else error.value = isNetworkError(e) ? "You're offline and this isn't downloaded." : e instanceof Error ? e.message : String(e)
    }
  },
  { immediate: true }
)

const meta = computed(() => item.value?.media.metadata)
const cover = computed(() => (item.value ? abs.coverUrl(item.value, 800) : null))
const authorText = computed(() => meta.value?.authorName || meta.value?.author || '')
const narrators = computed(() => meta.value?.narrators?.join(', ') || meta.value?.narratorName || '')
// Live progress (or progress saved offline), falling back to what came with the item.
const progress = computed(() => (item.value ? (pending.latest(item.value.id) ?? item.value.userMediaProgress) : null))
const percent = computed(() => {
  const p = progress.value
  return p && p.duration ? Math.min(1, p.currentTime / p.duration) : 0
})
const queued = computed(() => !!item.value && queue.has(item.value.id))
const bookmarks = computed(() => (item.value ? auth.bookmarksFor(item.value.id) : []))
const isBook = computed(() => item.value?.mediaType === 'book')
const audio = computed(() => !!item.value && hasAudio(item.value))
const ebook = computed(() => (item.value && hasEbook(item.value) ? item.value.media.ebookFile : null))
const readable = computed(() => (item.value ? readableFormat(item.value) : null))
// Reading progress: the live copy, or the one fetched with the item, whichever is newer.
const readPercent = computed(() => {
  if (!item.value) return 0
  // Includes positions made offline and not yet uploaded.
  const known = pending.latestReading(item.value.id)
  const fetched = item.value.userMediaProgress
  const p = fetched?.ebookLocation && (!known || fetched.lastUpdate > known.lastUpdate) ? (fetched.ebookProgress ?? 0) : (known?.progress ?? 0)
  return Math.round(p * 100)
})
const addingTo = ref(false)
const isCurrent = computed(() => !!item.value && player.session?.libraryItemId === item.value.id && !player.session.episodeId)

// Podcast episodes: filter and sort.
const episodeFilter = ref<'all' | 'unplayed' | 'in-progress' | 'played'>('unplayed')
const oldestFirst = ref(false)
const episodeState = (epId: string) => {
  const p = auth.progressFor(item.value!.id, epId)
  return p?.isFinished ? 'played' : p && p.currentTime > 0 ? 'in-progress' : 'unplayed'
}
const allEpisodes = computed(() =>
  [...(item.value?.media.episodes ?? [])].sort((a, b) => ((b.publishedAt ?? 0) - (a.publishedAt ?? 0)) * (oldestFirst.value ? -1 : 1))
)
const episodes = computed(() => {
  const f = episodeFilter.value
  if (f === 'all') return allEpisodes.value
  // "Unplayed" includes ones in progress, as podcast apps usually do.
  return allEpisodes.value.filter((e) => (f === 'unplayed' ? episodeState(e.id) !== 'played' : episodeState(e.id) === f))
})
const latestUnplayed = computed(() =>
  [...(item.value?.media.episodes ?? [])].sort((a, b) => (b.publishedAt ?? 0) - (a.publishedAt ?? 0)).find((e) => episodeState(e.id) !== 'played')
)

function toggleQueue() {
  if (!item.value) return
  if (queued.value) queue.drop(item.value.id, null)
  else queue.add(queueEntry(item.value))
}

function playLabel() {
  if (isCurrent.value) return player.playing ? 'Pause' : 'Resume'
  if (progress.value?.isFinished) return 'Listen again'
  return progress.value?.currentTime ? `Continue · ${formatTime(progress.value.duration - progress.value.currentTime)} left` : 'Play'
}

function readLabel() {
  if (readPercent.value >= 100) return 'Read again'
  return readPercent.value > 0 ? `Continue reading · ${readPercent.value}%` : 'Read'
}

/** Save the ebook file (for formats the reader can't open). It needs the bearer token, so fetch then save. */
async function downloadEbook() {
  if (!item.value || !ebook.value) return
  const blob = new Blob([await abs.ebook(item.value.id)])
  const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(blob), download: ebook.value.metadata.filename })
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 10_000)
}

function playFrom(start: number) {
  if (item.value) player.play(item.value.id, null, start)
}

async function toggleFinished() {
  if (!item.value) return
  await abs.markFinished(item.value.id, !progress.value?.isFinished)
  // The server pushes the new progress over the live connection; refetch in case it isn't connected.
  item.value = await abs.item(item.value.id)
}
</script>

<template>
  <div v-if="error" class="p-10 text-red-300">{{ error }}</div>
  <div v-else-if="!item || !meta" class="p-10 text-ink-500">Loading…</div>
  <div v-else class="relative">
    <div v-if="cover" class="pointer-events-none absolute inset-x-0 top-0 h-96 overflow-hidden opacity-30">
      <img :src="cover" class="h-full w-full scale-110 object-cover blur-3xl" alt="" />
      <div class="absolute inset-0 bg-gradient-to-b from-transparent to-ink-950" />
    </div>

    <div class="relative mx-auto max-w-5xl space-y-10 p-5 lg:p-10">
      <section class="flex flex-col gap-8 md:flex-row">
        <img v-if="cover" :src="cover" :alt="meta.title" class="w-48 shrink-0 self-center rounded-xl sm:w-56 md:self-start shadow-2xl shadow-black/50 md:w-64" />
        <div class="min-w-0 space-y-4">
          <div>
            <p v-if="meta.series?.length" class="flex flex-wrap gap-x-3 text-sm">
              <RouterLink
                v-for="s in meta.series"
                :key="s.id"
                :to="{ name: 'series', params: { libraryId: item.libraryId, seriesId: s.id } }"
                class="text-accent hover:underline"
              >
                {{ s.name }}<template v-if="s.sequence"> #{{ s.sequence }}</template>
              </RouterLink>
            </p>
            <h1 class="text-3xl font-semibold lg:text-4xl">{{ meta.title }}</h1>
            <p v-if="meta.subtitle" class="mt-1 text-lg text-ink-300">{{ meta.subtitle }}</p>
          </div>
          <dl class="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
            <template v-if="meta.authors?.length">
              <dt class="text-ink-500">By</dt>
              <dd class="flex flex-wrap gap-x-1">
                <template v-for="(a, i) in meta.authors" :key="a.id">
                  <RouterLink :to="{ name: 'author', params: { id: a.id } }" class="hover:text-accent hover:underline">{{ a.name }}</RouterLink><span v-if="i < meta.authors.length - 1">,</span>
                </template>
              </dd>
            </template>
            <template v-else-if="authorText"><dt class="text-ink-500">By</dt><dd>{{ authorText }}</dd></template>
            <template v-if="narrators"><dt class="text-ink-500">Narrated by</dt><dd>{{ narrators }}</dd></template>
            <template v-if="item.media.duration"><dt class="text-ink-500">Length</dt><dd>{{ formatDuration(item.media.duration) }}</dd></template>
            <template v-if="meta.publishedYear"><dt class="text-ink-500">Published</dt><dd>{{ meta.publishedYear }}</dd></template>
            <template v-if="meta.genres?.length"><dt class="text-ink-500">Genres</dt><dd>{{ meta.genres.join(', ') }}</dd></template>
          </dl>

          <div v-if="isBook" class="flex flex-wrap items-center gap-3 pt-2">
            <button v-if="audio" class="flex items-center gap-2 rounded-full bg-accent px-6 py-3 font-medium text-ink-950 shadow-lg transition hover:bg-accent-strong" @click="player.play(item.id)">
              <Icon :name="isCurrent && player.playing ? 'pause' : 'play'" class="h-5 w-5" />
              {{ playLabel() }}
            </button>
            <RouterLink
              v-if="readable && (!auth.offline || downloads.hasEbook(item.id))"
              :to="{ name: 'reader', params: { id: item.id } }"
              :class="audio ? 'secondary' : 'flex items-center gap-2 rounded-full bg-accent px-6 py-3 font-medium text-ink-950 shadow-lg transition hover:bg-accent-strong'"
            >
              <Icon name="read" class="h-5 w-5" />{{ readLabel() }}
            </RouterLink>
            <button v-else-if="ebook && !auth.offline" class="secondary" :title="`The reader can't open ${ebook.ebookFormat.toUpperCase()} files`" @click="downloadEbook">
              <Icon name="download" class="h-5 w-5" />Download {{ ebook.ebookFormat.toUpperCase() }}
            </button>
            <DownloadButton v-if="readable && !auth.offline" :item-id="item.id" ebook />
            <DownloadButton v-if="audio" :item-id="item.id" />
            <button v-if="audio" class="secondary" :class="{ 'text-accent': queued }" @click="toggleQueue">
              <Icon name="queue" class="h-5 w-5" />{{ queued ? 'Queued' : 'Add to queue' }}
            </button>
            <button v-if="!auth.offline" class="secondary" @click="addingTo = true">
              <Icon name="playlist" class="h-5 w-5" />Add to…
            </button>
            <button v-if="!auth.offline" class="secondary" @click="toggleFinished">
              <Icon name="check" class="h-5 w-5" />{{ progress?.isFinished ? 'Mark not finished' : 'Mark finished' }}
            </button>
          </div>
          <div v-else-if="latestUnplayed" class="flex flex-wrap items-center gap-3 pt-2">
            <button class="flex items-center gap-2 rounded-full bg-accent px-6 py-3 font-medium text-ink-950 shadow-lg transition hover:bg-accent-strong" @click="player.play(item.id, latestUnplayed.id)">
              <Icon name="play" class="h-5 w-5" /> Play latest: {{ latestUnplayed.title }}
            </button>
          </div>
          <div v-if="isBook && audio && progress && !progress.isFinished && percent > 0" class="max-w-sm">
            <div class="h-1.5 overflow-hidden rounded-full bg-ink-800"><div class="h-full bg-accent" :style="{ width: `${percent * 100}%` }" /></div>
            <p class="mt-1 text-xs text-ink-500">{{ Math.round(percent * 100) }}% listened</p>
          </div>
          <div v-if="isBook && readable && progress && !progress.isFinished && readPercent > 0" class="max-w-sm">
            <div class="h-1.5 overflow-hidden rounded-full bg-ink-800"><div class="h-full bg-accent/70" :style="{ width: `${readPercent}%` }" /></div>
            <p class="mt-1 text-xs text-ink-500">{{ readPercent }}% read</p>
          </div>
        </div>
      </section>
      <AddToListDialog v-if="addingTo" :item="item" @close="addingTo = false" />

      <p v-if="meta.description" class="max-w-3xl leading-relaxed whitespace-pre-line text-ink-300">{{ stripHtml(meta.description) }}</p>

      <section v-if="bookmarks.length" class="space-y-3">
        <h2 class="text-lg font-semibold">Bookmarks</h2>
        <ul class="divide-y divide-ink-800 rounded-xl border border-ink-800 bg-ink-900/60">
          <li v-for="b in bookmarks" :key="b.time" class="flex items-center gap-3 px-4 py-2.5 text-sm hover:bg-ink-800">
            <button class="flex flex-1 items-center gap-4 truncate text-left" @click="playFrom(b.time)">
              <span class="w-16 text-xs text-accent tabular-nums">{{ formatTime(b.time) }}</span>
              <span class="truncate">{{ b.title }}</span>
            </button>
            <button class="text-ink-500 hover:text-red-300" aria-label="Delete bookmark" @click="player.removeBookmark(b.libraryItemId, b.time)">
              <Icon name="trash" class="h-4 w-4" />
            </button>
          </li>
        </ul>
      </section>

      <section v-if="item.media.chapters?.length" class="space-y-3">
        <h2 class="text-lg font-semibold">Chapters</h2>
        <ol class="divide-y divide-ink-800 rounded-xl border border-ink-800 bg-ink-900/60">
          <li v-for="ch in item.media.chapters" :key="ch.id">
            <button
              class="flex w-full items-center gap-4 px-4 py-2.5 text-left text-sm hover:bg-ink-800"
              :class="{ 'text-accent': isCurrent && player.currentChapter?.id === ch.id }"
              @click="playFrom(ch.start)"
            >
              <span class="flex-1 truncate">{{ ch.title }}</span>
              <span class="text-xs text-ink-500 tabular-nums">{{ formatTime(ch.end - ch.start) }}</span>
            </button>
          </li>
        </ol>
      </section>

      <section v-if="!isBook && allEpisodes.length" class="space-y-3">
        <div class="flex flex-wrap items-center justify-between gap-3">
          <h2 class="text-lg font-semibold">Episodes <span class="text-sm font-normal text-ink-500">({{ allEpisodes.length }})</span></h2>
          <div class="flex items-center gap-2 text-sm">
            <select v-model="episodeFilter" class="rounded-md bg-ink-800 px-2 py-1.5" aria-label="Show episodes">
              <option value="unplayed">Unplayed</option>
              <option value="in-progress">In progress</option>
              <option value="played">Played</option>
              <option value="all">All</option>
            </select>
            <button class="rounded-md bg-ink-800 px-2 py-1.5 hover:bg-ink-700" @click="oldestFirst = !oldestFirst">{{ oldestFirst ? 'Oldest first' : 'Newest first' }}</button>
          </div>
        </div>
        <p v-if="!episodes.length" class="text-sm text-ink-500">No {{ episodeFilter === 'all' ? '' : episodeFilter.replace('-', ' ') }} episodes.</p>
        <ul v-else class="divide-y divide-ink-800 rounded-xl border border-ink-800 bg-ink-900/60">
          <EpisodeRow v-for="ep in episodes" :key="ep.id" :item="item" :episode="ep" />
        </ul>
      </section>
    </div>
  </div>
</template>

<style scoped>
@reference '../styles.css';
.secondary {
  @apply flex items-center gap-2 rounded-full border border-ink-700 px-4 py-3 text-sm text-ink-300 hover:border-ink-500 hover:text-ink-100;
}
</style>
