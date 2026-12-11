<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { abs } from '@/api/abs'
import { formatDuration, formatTime } from '@/lib/format'
import { useAuth } from '@/stores/auth'
import { BOOSTS, usePlayer } from '@/stores/player'
import { useQueue } from '@/stores/queue'
import { useSettings } from '@/stores/settings'
import DownloadButton from './DownloadButton.vue'
import Icon from './Icon.vue'
import Scrubber from './Scrubber.vue'
import SkipIcon from './SkipIcon.vue'
import SleepMenu from './SleepMenu.vue'
import VolumeControl from './VolumeControl.vue'

const player = usePlayer()
const auth = useAuth()
const router = useRouter()
const queue = useQueue()
const { settings } = useSettings()
const RATES = [0.75, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5]
type Tab = 'chapters' | 'bookmarks' | 'queue'
const tab = ref<Tab>(player.chapters.length ? 'chapters' : 'queue')
// Phones show chapters, queue and bookmarks in a sheet over the player; larger screens beside it.
const sheet = ref(false)

const s = computed(() => player.session!)
const cover = computed(() => abs.coverUrl(s.value.libraryItem, 800))
const bookmarks = computed(() => auth.bookmarksFor(s.value.libraryItemId))
const isEpisode = computed(() => !!s.value.episodeId)
const meta = computed(() => s.value.libraryItem.media.metadata)
const series = computed(() => (isEpisode.value ? null : meta.value.series?.[0]))
const narrators = computed(() => meta.value.narrators?.join(', ') || meta.value.narratorName || '')

// Book-wide position, drawn as one segment per chapter. Dragging shows where you'll land.
const dragging = ref<number | null>(null)
const shown = computed(() => dragging.value ?? player.currentTime)
const segments = computed(() => {
  const chs = player.chapters.length ? player.chapters : [{ id: 0, start: 0, end: player.duration, title: '' }]
  return chs.map((c) => ({ id: c.id, title: c.title, grow: Math.max(1, c.end - c.start), fill: Math.min(1, Math.max(0, (shown.value - c.start) / (c.end - c.start || 1))) }))
})
const left = computed(() => Math.max(0, player.duration - shown.value))
const percent = computed(() => (player.duration ? Math.round((shown.value / player.duration) * 100) : 0))
const endsAt = computed(() => new Date(Date.now() + (left.value / player.rate) * 1000).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }))
const nextChapter = computed(() => {
  const ch = player.currentChapter
  return ch ? (player.chapters[player.chapters.indexOf(ch) + 1] ?? null) : null
})

function onScrub(e: Event) {
  dragging.value = Number((e.target as HTMLInputElement).value)
}
function onScrubEnd() {
  if (dragging.value !== null) player.seek(dragging.value)
  dragging.value = null
}
function nextRate() {
  player.setRate(RATES[(RATES.indexOf(player.rate) + 1) % RATES.length])
}
// Volume boost for this book: off, +50%, +100%.
const boostLabel = computed(() => (player.boost > 1 ? `+${Math.round((player.boost - 1) * 100)}%` : ''))
function nextBoost() {
  const i = BOOSTS.indexOf(player.boost as (typeof BOOSTS)[number])
  player.setBoost(BOOSTS[(i + 1) % BOOSTS.length])
}
function openItem() {
  player.expanded = false
  router.push({ name: 'item', params: { id: s.value.libraryItemId } })
}
function openSeries() {
  if (!series.value) return openItem()
  player.expanded = false
  router.push({ name: 'series', params: { libraryId: s.value.libraryItem.libraryId, seriesId: series.value.id } })
}
function showPanel(t: Tab) {
  tab.value = t
  sheet.value = true
}
function onKey(e: KeyboardEvent) {
  if (e.key !== 'Escape') return
  if (sheet.value) sheet.value = false
  else player.expanded = false
}
onMounted(() => window.addEventListener('keydown', onKey))
onBeforeUnmount(() => window.removeEventListener('keydown', onKey))
</script>

<template>
  <div class="fixed inset-0 z-50 flex flex-col overflow-hidden bg-[#0b0b0d]" role="dialog" aria-label="Now playing">
    <img v-if="cover" :src="cover" alt="" class="pointer-events-none absolute inset-0 h-full w-full scale-125 object-cover opacity-40 blur-3xl" />
    <div class="absolute inset-0 bg-gradient-to-b from-[#0b0b0d]/50 to-[#0b0b0d]/95" />

    <!-- Top bar -->
    <div class="relative flex items-center gap-3 px-3 pt-[max(0.75rem,env(safe-area-inset-top))] lg:px-10 lg:pt-5">
      <button class="icon-btn h-10 w-10 text-ink-100 lg:bg-white/8" aria-label="Close" title="Close (Esc)" @click="player.expanded = false">
        <Icon name="down" class="h-6 w-6" />
      </button>
      <button class="min-w-0 flex-1 text-center lg:flex-none lg:text-left" @click="openSeries">
        <span class="block text-[10px] font-bold tracking-wider text-ink-500 uppercase">{{ series ? 'Playing from series' : 'Now playing' }}</span>
        <span class="block truncate text-[13px] font-semibold hover:underline">{{ series?.name ?? s.displayAuthor }}</span>
      </button>
      <span v-if="player.fromDownload" class="ml-auto hidden items-center gap-1.5 rounded-full bg-white/6 px-3 py-1 text-[11px] text-ink-300 lg:flex">
        <Icon name="download" class="h-3 w-3 text-accent" />{{ player.isLocalSession ? 'Playing offline · progress uploads when you reconnect' : 'Playing from your download' }}
      </span>
      <button class="icon-btn h-10 w-10 text-ink-300 lg:bg-white/8" :class="{ 'lg:ml-auto': !player.fromDownload }" aria-label="Stop and close player" title="Stop and close player" @click="player.stop()">
        <Icon name="close" class="h-5 w-5" />
      </button>
    </div>

    <div class="relative flex min-h-0 flex-1 flex-col lg:flex-row lg:items-center lg:gap-16 lg:px-24">
      <!-- Artwork, title and (on phones) the controls -->
      <div class="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-6 pt-3 pb-[max(1.25rem,env(safe-area-inset-bottom))] lg:items-center lg:justify-center lg:overflow-visible lg:p-0">
        <img
          v-if="cover"
          :src="cover"
          :alt="s.displayTitle"
          class="mx-auto aspect-square w-full max-w-[22rem] shrink-0 rounded-xl object-cover shadow-2xl shadow-black/70 lg:max-w-[min(25rem,48vh)]"
        />
        <div class="flex items-center gap-3 lg:flex-col lg:gap-1.5 lg:text-center">
          <div class="min-w-0 flex-1 lg:flex lg:flex-col-reverse lg:gap-1.5">
            <div class="min-w-0">
              <button class="block max-w-full truncate text-xl font-extrabold tracking-tight hover:underline lg:text-3xl" @click="openItem">{{ s.displayTitle }}</button>
              <p class="hidden truncate text-sm text-ink-300 lg:block">{{ s.displayAuthor }}<template v-if="narrators"> · {{ narrators }}</template></p>
            </div>
            <p class="truncate text-sm font-medium text-accent">{{ player.currentChapter?.title ?? s.displayAuthor }}</p>
          </div>
          <button v-if="!isEpisode" class="icon-btn h-10 w-10 bg-white/8 text-ink-100 lg:hidden" aria-label="Add bookmark" @click="player.addBookmark()">
            <Icon name="bookmarkPlus" class="h-5 w-5" />
          </button>
        </div>

        <!-- Phones: chapter scrubber, controls and tools -->
        <div class="flex flex-col gap-5 lg:hidden">
          <div class="space-y-1">
            <Scrubber compact />
            <p class="text-center text-[11px] text-ink-500 tabular-nums">Book {{ percent }}% · {{ formatDuration(left) || '0m' }} left</p>
          </div>
          <div class="flex items-center justify-between">
            <button class="icon-btn h-12 w-12 text-ink-100" aria-label="Previous chapter" @click="player.prevChapter()"><Icon name="prev" class="h-6 w-6" /></button>
            <button class="icon-btn h-13 w-13 text-ink-100" :aria-label="`Back ${settings.skipBack} seconds`" @click="player.skipBack()">
              <SkipIcon :seconds="settings.skipBack" class="h-9 w-9" />
            </button>
            <button class="flex h-18 w-18 items-center justify-center rounded-full bg-ink-100 text-ink-950" :aria-label="player.playing ? 'Pause' : 'Play'" @click="player.toggle()">
              <Icon :name="player.loading ? 'spinner' : player.playing ? 'pause' : 'play'" class="h-8 w-8" :class="{ 'ml-1': !player.playing && !player.loading }" />
            </button>
            <button class="icon-btn h-13 w-13 text-ink-100" :aria-label="`Forward ${settings.skipForward} seconds`" @click="player.skipForward()">
              <SkipIcon :seconds="settings.skipForward" forward class="h-9 w-9" />
            </button>
            <button class="icon-btn h-12 w-12 text-ink-100" aria-label="Next chapter" @click="player.nextChapter()"><Icon name="next" class="h-6 w-6" /></button>
          </div>
          <div class="phone-tools flex items-center gap-1.5">
            <button class="tool" aria-label="Playback speed" @click="nextRate"><Icon name="gauge" class="h-4 w-4" />{{ player.rate }}×</button>
            <SleepMenu pill />
            <button class="tool" :class="{ 'tool-on': player.boost > 1 }" aria-label="Volume boost" title="Volume boost for this book" @click="nextBoost"><Icon name="volume" class="h-4 w-4" /><span v-if="boostLabel">{{ boostLabel }}</span><span v-else class="narrow-hide">Boost</span></button>
            <button v-if="player.chapters.length" class="tool" aria-label="Chapters" @click="showPanel('chapters')"><Icon name="chapters" class="h-4 w-4" /><span class="narrow-hide">Chapters</span></button>
            <button class="tool" aria-label="Up next" @click="showPanel('queue')"><Icon name="queue" class="h-4 w-4" /><span class="narrow-hide">Up next</span></button>
          </div>
          <button v-if="nextChapter" class="flex items-center gap-3 rounded-xl bg-white/5 px-3 py-2.5 text-left" @click="showPanel('chapters')">
            <span class="text-[10px] font-bold tracking-wider text-ink-500">NEXT</span>
            <span class="min-w-0 flex-1 truncate text-[13px] font-medium">{{ nextChapter.title }}</span>
            <span class="text-xs text-ink-500 tabular-nums">{{ formatTime(nextChapter.end - nextChapter.start) }}</span>
            <Icon name="up" class="h-4 w-4 text-ink-500" />
          </button>
          <div v-if="player.upNext" class="flex items-center gap-3 rounded-xl bg-white/5 p-3 text-sm">
            <div class="min-w-0 flex-1">
              <p class="text-xs text-ink-500">Finished. Up next in the series</p>
              <p class="truncate font-medium">{{ player.upNext.media.metadata.title }}</p>
            </div>
            <DownloadButton :item-id="player.upNext.id" compact class="bg-white/6 text-ink-400" />
            <button class="btn-primary h-8 px-4" @click="player.playUpNext()">Play</button>
          </div>
          <p v-if="player.fromDownload" class="text-center text-xs text-accent">{{ player.isLocalSession ? 'Playing offline. Progress uploads when you reconnect.' : 'Playing from your download' }}</p>
          <p v-if="player.error" class="text-center text-xs text-red-400">{{ player.error }}</p>
        </div>
      </div>

      <!-- Chapters, up next and bookmarks: beside the art on large screens, a sheet on phones -->
      <section
        class="absolute inset-x-0 top-16 bottom-0 z-10 min-h-0 flex-col gap-2 rounded-t-2xl bg-ink-900 p-3 shadow-2xl lg:static lg:flex lg:h-[min(62vh,580px)] lg:w-[440px] lg:shrink-0 lg:rounded-xl lg:bg-black/35 lg:p-2 lg:shadow-none"
        :class="sheet ? 'flex' : 'hidden'"
        aria-label="Chapters, up next and bookmarks"
      >
        <div class="flex items-center gap-2">
          <div class="flex flex-1 gap-1 rounded-lg bg-white/5 p-1 text-xs font-semibold">
            <button v-if="player.chapters.length" class="seg" :class="{ 'seg-on': tab === 'chapters' }" @click="tab = 'chapters'">Chapters</button>
            <button class="seg" :class="{ 'seg-on': tab === 'queue' }" @click="tab = 'queue'">Up next ({{ queue.items.length }})</button>
            <button v-if="!isEpisode" class="seg" :class="{ 'seg-on': tab === 'bookmarks' }" @click="tab = 'bookmarks'">Bookmarks ({{ bookmarks.length }})</button>
          </div>
          <button class="icon-btn h-8 w-8 lg:hidden" aria-label="Hide list" @click="sheet = false"><Icon name="down" class="h-5 w-5" /></button>
        </div>
        <ul v-if="tab === 'queue'" class="min-h-0 flex-1 overflow-y-auto">
          <li v-if="!queue.items.length" class="px-3 py-3 text-sm text-ink-500">Nothing queued. Use "Add to queue" on a book or episode.</li>
          <li v-for="(q, i) in queue.items" :key="q.itemId + (q.episodeId ?? '')" class="flex items-center gap-3 rounded-md px-2 py-1.5 text-sm hover:bg-white/5">
            <img v-if="q.cover" :src="q.cover" alt="" class="h-9 w-9 shrink-0 rounded object-cover" />
            <button class="min-w-0 flex-1 text-left" @click="queue.remove(i), player.playEntry(q)">
              <p class="truncate text-[13px]">{{ q.title }}</p>
              <p class="truncate text-xs text-ink-500">{{ q.subtitle }}</p>
            </button>
            <button class="icon-btn h-7 w-7" :disabled="i === 0" aria-label="Move up" @click="queue.move(i, -1)"><Icon name="up" class="h-4 w-4" /></button>
            <button class="icon-btn h-7 w-7" :disabled="i === queue.items.length - 1" aria-label="Move down" @click="queue.move(i, 1)"><Icon name="down" class="h-4 w-4" /></button>
            <button class="icon-btn h-7 w-7 hover:text-red-300" aria-label="Remove from queue" @click="queue.remove(i)"><Icon name="close" class="h-4 w-4" /></button>
          </li>
          <li v-if="queue.items.length > 1" class="px-3 py-2 text-right">
            <button class="text-xs text-ink-500 hover:text-red-300" @click="queue.clear()">Clear queue</button>
          </li>
        </ul>
        <ol v-else-if="tab === 'chapters'" class="min-h-0 flex-1 overflow-y-auto">
          <li v-for="(ch, i) in player.chapters" :key="ch.id">
            <button
              class="flex h-9.5 w-full items-center gap-3 rounded-md px-2.5 text-left text-[13px] hover:bg-white/5"
              :class="player.currentChapter?.id === ch.id ? 'bg-accent/10 font-semibold text-accent' : ch.end <= player.currentTime ? 'text-ink-500' : 'text-ink-100'"
              @click="player.seek(ch.start)"
            >
              <span class="flex w-6 shrink-0 justify-end text-xs text-ink-500 tabular-nums">
                <Icon v-if="player.currentChapter?.id === ch.id" name="playing" class="h-3.5 w-3.5 text-accent" />
                <template v-else>{{ i + 1 }}</template>
              </span>
              <span class="flex-1 truncate">{{ ch.title }}</span>
              <span class="text-xs tabular-nums" :class="player.currentChapter?.id === ch.id ? 'text-accent' : 'text-ink-500'">
                <template v-if="player.currentChapter?.id === ch.id">{{ formatTime(player.currentTime - ch.start) }} / </template>{{ formatTime(ch.end - ch.start) }}
              </span>
            </button>
          </li>
        </ol>
        <ul v-else class="min-h-0 flex-1 overflow-y-auto">
          <li v-if="!bookmarks.length" class="px-3 py-3 text-sm text-ink-500">No bookmarks yet.</li>
          <li v-for="b in bookmarks" :key="b.time" class="flex items-center gap-3 rounded-md px-2.5 py-2 text-[13px] hover:bg-white/5">
            <button class="flex flex-1 items-center gap-3 truncate text-left" @click="player.seek(b.time)">
              <span class="w-16 text-xs text-accent tabular-nums">{{ formatTime(b.time) }}</span>
              <span class="truncate">{{ b.title }}</span>
            </button>
            <button class="icon-btn h-7 w-7 hover:text-red-300" aria-label="Delete bookmark" @click="player.removeBookmark(b.libraryItemId, b.time)">
              <Icon name="trash" class="h-4 w-4" />
            </button>
          </li>
        </ul>
      </section>
    </div>

    <!-- Large screens: book-wide scrubber in chapter segments, then the controls -->
    <div class="relative hidden flex-col gap-3 px-10 pt-4 pb-7 lg:flex">
      <div class="relative h-4">
        <div class="pointer-events-none absolute inset-x-0 top-1/2 flex h-1.5 -translate-y-1/2 gap-0.5">
          <div v-for="seg in segments" :key="seg.id" class="h-full min-w-px overflow-hidden rounded-[1px] bg-white/15" :style="{ flexGrow: seg.grow, flexBasis: 0 }">
            <div class="h-full bg-accent" :style="{ width: `${seg.fill * 100}%` }" />
          </div>
        </div>
        <input
          type="range"
          class="absolute inset-0 h-full w-full cursor-pointer opacity-0"
          min="0"
          :max="player.duration"
          step="1"
          :value="shown"
          aria-label="Position in book"
          :aria-valuetext="`${formatTime(shown)} of ${formatTime(player.duration)}`"
          @input="onScrub"
          @change="onScrubEnd"
        />
      </div>
      <div class="flex items-center text-xs tabular-nums">
        <span class="text-ink-300">{{ formatTime(shown) }}</span>
        <span class="flex-1 text-center text-ink-500">{{ formatDuration(left) || '0m' }} left in book · ends ~{{ endsAt }}<template v-if="player.rate !== 1"> at {{ player.rate }}×</template></span>
        <span class="text-ink-300">{{ formatTime(player.duration) }}</span>
      </div>
      <div class="flex items-center">
        <div class="flex flex-1 items-center gap-2">
          <button class="tool" aria-label="Playback speed" title="Playback speed" @click="nextRate"><Icon name="gauge" class="h-4 w-4" />{{ player.rate }}×</button>
          <SleepMenu pill />
          <button class="tool" :class="{ 'tool-on': player.boost > 1 }" aria-label="Volume boost" title="Volume boost for this book" @click="nextBoost"><Icon name="volume" class="h-4 w-4" /><span v-if="boostLabel">{{ boostLabel }}</span><span v-else class="narrow-hide">Boost</span></button>
        </div>
        <div class="flex items-center gap-5">
          <button class="icon-btn h-10 w-10 text-ink-100" aria-label="Previous chapter" title="Previous chapter" @click="player.prevChapter()"><Icon name="prev" class="h-5.5 w-5.5" /></button>
          <button class="icon-btn h-11 w-11 text-ink-100" :aria-label="`Back ${settings.skipBack} seconds`" :title="`Back ${settings.skipBack} seconds`" @click="player.skipBack()">
            <SkipIcon :seconds="settings.skipBack" class="h-8 w-8" />
          </button>
          <button class="flex h-15 w-15 items-center justify-center rounded-full bg-ink-100 text-ink-950 transition-transform hover:scale-105" :aria-label="player.playing ? 'Pause' : 'Play'" @click="player.toggle()">
            <Icon :name="player.loading ? 'spinner' : player.playing ? 'pause' : 'play'" class="h-7 w-7" :class="{ 'ml-1': !player.playing && !player.loading }" />
          </button>
          <button class="icon-btn h-11 w-11 text-ink-100" :aria-label="`Forward ${settings.skipForward} seconds`" :title="`Forward ${settings.skipForward} seconds`" @click="player.skipForward()">
            <SkipIcon :seconds="settings.skipForward" forward class="h-8 w-8" />
          </button>
          <button class="icon-btn h-10 w-10 text-ink-100" aria-label="Next chapter" title="Next chapter" @click="player.nextChapter()"><Icon name="next" class="h-5.5 w-5.5" /></button>
        </div>
        <div class="flex flex-1 items-center justify-end gap-2">
          <div v-if="player.upNext" class="flex min-w-0 items-center gap-2 rounded-full bg-white/8 py-1 pr-1 pl-3 text-xs">
            <span class="truncate text-ink-300">Up next: {{ player.upNext.media.metadata.title }}</span>
            <DownloadButton :item-id="player.upNext.id" compact class="h-7! w-7! text-ink-400" />
            <button class="btn-primary h-7 px-3 text-xs" @click="player.playUpNext()">Play</button>
          </div>
          <button v-if="!isEpisode" class="tool" @click="player.addBookmark()"><Icon name="bookmarkPlus" class="h-4 w-4" />Bookmark</button>
          <VolumeControl wide />
        </div>
      </div>
      <p v-if="player.error" class="text-center text-xs text-red-400">{{ player.error }}</p>
    </div>
  </div>
</template>

<style scoped>
@reference '../styles.css';
.tool {
  @apply flex h-8 items-center gap-1.5 rounded-full bg-white/8 px-3 text-xs font-semibold whitespace-nowrap text-ink-100 tabular-nums transition-colors hover:bg-white/14;
}
.tool-on {
  @apply bg-accent/10 text-accent hover:bg-accent/15;
}
.phone-tools .tool {
  @apply flex-1 justify-center px-2;
}
/* Five pills don't fit across a phone with their labels: the ones that are only an icon and a word lose the word. */
@media (max-width: 440px) {
  .phone-tools .narrow-hide {
    @apply sr-only;
  }
}
.seg {
  @apply flex-1 rounded-md px-2 py-1.5 whitespace-nowrap text-ink-500 transition-colors hover:text-ink-100;
}
.seg-on {
  @apply bg-white/12 text-ink-100;
}
</style>
