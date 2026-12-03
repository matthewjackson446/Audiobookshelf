<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { abs } from '@/api/abs'
import { formatTime } from '@/lib/format'
import { useAuth } from '@/stores/auth'
import { usePlayer } from '@/stores/player'
import { useQueue } from '@/stores/queue'
import { useSettings } from '@/stores/settings'
import Icon from './Icon.vue'
import Scrubber from './Scrubber.vue'
import SleepMenu from './SleepMenu.vue'
import VolumeControl from './VolumeControl.vue'

const player = usePlayer()
const auth = useAuth()
const router = useRouter()
const queue = useQueue()
const { settings } = useSettings()
const RATES = [0.75, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5]
const tab = ref<'chapters' | 'bookmarks' | 'queue'>(player.chapters.length ? 'chapters' : 'queue')

const s = computed(() => player.session!)
const cover = computed(() => abs.coverUrl(s.value.libraryItem, 800))
const bookmarks = computed(() => auth.bookmarksFor(s.value.libraryItemId))
const isEpisode = computed(() => !!s.value.episodeId)

function nextRate() {
  player.setRate(RATES[(RATES.indexOf(player.rate) + 1) % RATES.length])
}
function openItem() {
  player.expanded = false
  router.push({ name: 'item', params: { id: s.value.libraryItemId } })
}
function onKey(e: KeyboardEvent) {
  if (e.key === 'Escape') player.expanded = false
}
onMounted(() => window.addEventListener('keydown', onKey))
onBeforeUnmount(() => window.removeEventListener('keydown', onKey))
</script>

<template>
  <div class="fixed inset-0 z-50 flex flex-col overflow-hidden bg-ink-950" role="dialog" aria-label="Now playing">
    <img v-if="cover" :src="cover" alt="" class="pointer-events-none absolute inset-0 h-full w-full scale-125 object-cover opacity-25 blur-3xl" />
    <div class="absolute inset-0 bg-gradient-to-b from-ink-950/40 to-ink-950" />

    <div class="relative flex items-center justify-between px-4 pt-[max(1rem,env(safe-area-inset-top))]">
      <button class="rounded-full p-2 text-ink-300 hover:bg-ink-800 hover:text-ink-100" aria-label="Close" @click="player.expanded = false">
        <Icon name="down" class="h-6 w-6" />
      </button>
      <button class="truncate px-4 text-xs text-ink-300 hover:text-ink-100" @click="openItem">{{ s.displayAuthor }}</button>
      <button class="rounded-full p-2 text-ink-500 hover:bg-ink-800 hover:text-ink-100" aria-label="Stop and close player" @click="player.stop()">
        <Icon name="close" class="h-5 w-5" />
      </button>
    </div>

    <div class="relative mx-auto flex min-h-0 w-full max-w-5xl flex-1 flex-col gap-6 overflow-y-auto px-6 pb-[max(1.5rem,env(safe-area-inset-bottom))] lg:flex-row lg:items-center lg:gap-12">
      <!-- Now playing -->
      <div class="flex flex-col items-center gap-6 lg:w-1/2">
        <img v-if="cover" :src="cover" :alt="s.displayTitle" class="mt-4 aspect-square w-full max-w-[22rem] rounded-2xl object-cover shadow-2xl shadow-black/60" />
        <div class="w-full max-w-md text-center">
          <h2 class="truncate text-xl font-semibold">{{ s.displayTitle }}</h2>
          <p class="truncate text-sm text-accent">{{ player.currentChapter?.title ?? s.displayAuthor }}</p>
        </div>
        <div class="w-full max-w-md space-y-1">
          <Scrubber />
          <p class="text-center text-xs text-ink-500 tabular-nums">{{ formatTime(player.duration - player.currentTime) }} left in book</p>
        </div>
        <div class="flex items-center gap-4 sm:gap-6">
          <button class="ctrl" aria-label="Previous chapter" @click="player.prevChapter()"><Icon name="prev" class="h-6 w-6" /></button>
          <button class="ctrl flex-col" :aria-label="`Back ${settings.skipBack} seconds`" @click="player.skipBack()">
            <Icon name="back" class="h-7 w-7" /><span class="text-[10px]">{{ settings.skipBack }}</span>
          </button>
          <button class="flex h-16 w-16 items-center justify-center rounded-full bg-accent text-ink-950 shadow-lg hover:bg-accent-strong" :aria-label="player.playing ? 'Pause' : 'Play'" @click="player.toggle()">
            <Icon :name="player.loading ? 'spinner' : player.playing ? 'pause' : 'play'" class="h-7 w-7" :class="{ 'ml-1': !player.playing && !player.loading }" />
          </button>
          <button class="ctrl flex-col" :aria-label="`Forward ${settings.skipForward} seconds`" @click="player.skipForward()">
            <Icon name="forward" class="h-7 w-7" /><span class="text-[10px]">{{ settings.skipForward }}</span>
          </button>
          <button class="ctrl" aria-label="Next chapter" @click="player.nextChapter()"><Icon name="next" class="h-6 w-6" /></button>
        </div>
        <div class="flex items-center gap-2 rounded-lg bg-ink-900/70 p-1">
          <button class="rounded-md px-2 py-1 text-xs font-medium tabular-nums hover:bg-ink-700" aria-label="Playback speed" @click="nextRate">{{ player.rate }}×</button>
          <SleepMenu />
          <VolumeControl wide />
          <button v-if="!isEpisode" class="flex items-center gap-1.5 rounded-md px-2 py-1 text-xs text-ink-300 hover:bg-ink-700" @click="player.addBookmark()">
            <Icon name="bookmark" class="h-4 w-4" /> Bookmark
          </button>
        </div>
        <p v-if="player.fromDownload" class="text-xs text-accent">{{ player.isLocalSession ? 'Playing offline. Progress uploads when you reconnect.' : 'Playing from your download' }}</p>
        <div v-if="player.upNext" class="flex w-full max-w-md items-center gap-3 rounded-xl bg-ink-900/80 p-3 text-sm">
          <div class="min-w-0 flex-1">
            <p class="text-xs text-ink-500">Finished. Up next in the series</p>
            <p class="truncate font-medium">{{ player.upNext.media.metadata.title }}</p>
          </div>
          <button class="rounded-full bg-accent px-4 py-1.5 font-medium text-ink-950 hover:bg-accent-strong" @click="player.playUpNext()">Play</button>
        </div>
        <p v-if="player.error" class="text-xs text-red-400">{{ player.error }}</p>
      </div>

      <!-- Chapters and bookmarks -->
      <div class="flex min-h-0 flex-col lg:h-[70vh] lg:w-1/2">
        <div class="mb-2 flex gap-1 text-sm">
          <button v-if="player.chapters.length" class="tab" :class="{ 'tab-active': tab === 'chapters' }" @click="tab = 'chapters'">Chapters</button>
          <button v-if="!isEpisode" class="tab" :class="{ 'tab-active': tab === 'bookmarks' }" @click="tab = 'bookmarks'">Bookmarks ({{ bookmarks.length }})</button>
          <button class="tab" :class="{ 'tab-active': tab === 'queue' }" @click="tab = 'queue'">Up next ({{ queue.items.length }})</button>
        </div>
        <ul v-if="tab === 'queue'" class="divide-y divide-ink-800/70 overflow-y-auto rounded-xl bg-ink-900/60">
          <li v-if="!queue.items.length" class="px-4 py-3 text-sm text-ink-500">Nothing queued. Use "Add to queue" on a book or episode.</li>
          <li v-for="(q, i) in queue.items" :key="q.itemId + (q.episodeId ?? '')" class="flex items-center gap-3 px-3 py-2 text-sm hover:bg-ink-800">
            <img v-if="q.cover" :src="q.cover" alt="" class="h-9 w-9 shrink-0 rounded object-cover" />
            <button class="min-w-0 flex-1 text-left" @click="queue.remove(i), player.playEntry(q)">
              <p class="truncate">{{ q.title }}</p>
              <p class="truncate text-xs text-ink-500">{{ q.subtitle }}</p>
            </button>
            <button class="text-ink-500 hover:text-ink-100 disabled:opacity-30" :disabled="i === 0" aria-label="Move up" @click="queue.move(i, -1)"><Icon name="up" class="h-4 w-4" /></button>
            <button class="text-ink-500 hover:text-ink-100 disabled:opacity-30" :disabled="i === queue.items.length - 1" aria-label="Move down" @click="queue.move(i, 1)"><Icon name="down" class="h-4 w-4" /></button>
            <button class="text-ink-500 hover:text-red-300" aria-label="Remove from queue" @click="queue.remove(i)"><Icon name="close" class="h-4 w-4" /></button>
          </li>
          <li v-if="queue.items.length > 1" class="px-3 py-2 text-right">
            <button class="text-xs text-ink-500 hover:text-red-300" @click="queue.clear()">Clear queue</button>
          </li>
        </ul>
        <ol v-else-if="tab === 'chapters'" class="divide-y divide-ink-800/70 overflow-y-auto rounded-xl bg-ink-900/60">
          <li v-for="ch in player.chapters" :key="ch.id">
            <button
              class="flex w-full items-center gap-3 px-4 py-2.5 text-left text-sm hover:bg-ink-800"
              :class="{ 'text-accent': player.currentChapter?.id === ch.id }"
              @click="player.seek(ch.start)"
            >
              <span class="flex-1 truncate">{{ ch.title }}</span>
              <span class="text-xs text-ink-500 tabular-nums">{{ formatTime(ch.end - ch.start) }}</span>
            </button>
          </li>
        </ol>
        <ul v-else class="divide-y divide-ink-800/70 overflow-y-auto rounded-xl bg-ink-900/60">
          <li v-if="!bookmarks.length" class="px-4 py-3 text-sm text-ink-500">No bookmarks yet.</li>
          <li v-for="b in bookmarks" :key="b.time" class="flex items-center gap-3 px-4 py-2.5 text-sm hover:bg-ink-800">
            <button class="flex flex-1 items-center gap-3 truncate text-left" @click="player.seek(b.time)">
              <span class="w-16 text-xs text-accent tabular-nums">{{ formatTime(b.time) }}</span>
              <span class="truncate">{{ b.title }}</span>
            </button>
            <button class="text-ink-500 hover:text-red-300" aria-label="Delete bookmark" @click="player.removeBookmark(b.libraryItemId, b.time)">
              <Icon name="trash" class="h-4 w-4" />
            </button>
          </li>
        </ul>
      </div>
    </div>
  </div>
</template>

<style scoped>
@reference '../styles.css';
.ctrl {
  @apply flex items-center text-ink-300 hover:text-ink-100;
}
.tab {
  @apply rounded-md px-3 py-1.5 text-ink-300 hover:text-ink-100;
}
.tab-active {
  @apply bg-ink-800 text-ink-100;
}
</style>
