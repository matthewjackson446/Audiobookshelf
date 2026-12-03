<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { abs } from '@/api/abs'
import type { LibraryItem } from '@/api/types'
import { formatDuration, formatTime, stripHtml } from '@/lib/format'
import { useAuth } from '@/stores/auth'
import { usePlayer } from '@/stores/player'
import Icon from '@/components/Icon.vue'

const props = defineProps<{ id: string }>()
const player = usePlayer()
const auth = useAuth()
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
      error.value = e instanceof Error ? e.message : String(e)
    }
  },
  { immediate: true }
)

const meta = computed(() => item.value?.media.metadata)
const cover = computed(() => (item.value ? abs.coverUrl(item.value, 800) : null))
const authorText = computed(() => meta.value?.authorName || meta.value?.author || '')
const narrators = computed(() => meta.value?.narrators?.join(', ') || meta.value?.narratorName || '')
// Live progress from the signed-in user, falling back to what came with the item.
const progress = computed(() => (item.value ? (auth.progressFor(item.value.id) ?? item.value.userMediaProgress) : null))
const bookmarks = computed(() => (item.value ? auth.bookmarksFor(item.value.id) : []))
const isBook = computed(() => item.value?.mediaType === 'book')
const isCurrent = computed(() => !!item.value && player.session?.libraryItemId === item.value.id && !player.session.episodeId)
const episodes = computed(() => [...(item.value?.media.episodes ?? [])].sort((a, b) => (b.publishedAt ?? 0) - (a.publishedAt ?? 0)))

function playLabel() {
  if (isCurrent.value) return player.playing ? 'Pause' : 'Resume'
  if (progress.value?.isFinished) return 'Listen again'
  return progress.value?.currentTime ? `Continue · ${formatTime(progress.value.duration - progress.value.currentTime)} left` : 'Play'
}

function playFrom(start: number) {
  if (!item.value) return
  if (isCurrent.value) player.seek(start)
  else player.play(item.value.id).then(() => player.seek(start))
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
            <button class="flex items-center gap-2 rounded-full bg-accent px-6 py-3 font-medium text-ink-950 shadow-lg transition hover:bg-accent-strong" @click="player.play(item.id)">
              <svg v-if="isCurrent && player.playing" viewBox="0 0 24 24" class="h-5 w-5 fill-current"><path d="M6 5h4v14H6zM14 5h4v14h-4z" /></svg>
              <svg v-else viewBox="0 0 24 24" class="h-5 w-5 fill-current"><path d="M7 4.5v15l13-7.5z" /></svg>
              {{ playLabel() }}
            </button>
            <button class="rounded-full border border-ink-700 px-4 py-3 text-sm text-ink-300 hover:border-ink-500 hover:text-ink-100" @click="toggleFinished">
              {{ progress?.isFinished ? 'Mark as not finished' : 'Mark as finished' }}
            </button>
          </div>
          <div v-if="progress && !progress.isFinished && progress.progress > 0" class="max-w-sm">
            <div class="h-1.5 overflow-hidden rounded-full bg-ink-800"><div class="h-full bg-accent" :style="{ width: `${progress.progress * 100}%` }" /></div>
            <p class="mt-1 text-xs text-ink-500">{{ Math.round(progress.progress * 100) }}% listened</p>
          </div>
        </div>
      </section>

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

      <section v-if="episodes.length" class="space-y-3">
        <h2 class="text-lg font-semibold">Episodes</h2>
        <ul class="divide-y divide-ink-800 rounded-xl border border-ink-800 bg-ink-900/60">
          <li v-for="ep in episodes" :key="ep.id" class="flex items-center gap-4 px-4 py-3">
            <button
              class="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-ink-800 hover:bg-accent hover:text-ink-950"
              :aria-label="`Play ${ep.title}`"
              @click="player.play(item.id, ep.id)"
            >
              <svg v-if="player.session?.episodeId === ep.id && player.playing" viewBox="0 0 24 24" class="h-4 w-4 fill-current"><path d="M6 5h4v14H6zM14 5h4v14h-4z" /></svg>
              <svg v-else viewBox="0 0 24 24" class="ml-0.5 h-4 w-4 fill-current"><path d="M7 4.5v15l13-7.5z" /></svg>
            </button>
            <div class="min-w-0 flex-1">
              <p class="truncate text-sm font-medium">{{ ep.title }}</p>
              <p class="text-xs text-ink-500">
                <template v-if="ep.publishedAt">{{ new Date(ep.publishedAt).toLocaleDateString() }} · </template>{{ formatDuration(ep.duration ?? ep.audioFile?.duration) }}
              </p>
            </div>
          </li>
        </ul>
      </section>
    </div>
  </div>
</template>
