<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch, type Directive } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { abs } from '@/api/abs'
import type { FilterData, LibraryItem } from '@/api/types'
import { useAuth } from '@/stores/auth'
import Icon from '@/components/Icon.vue'
import ItemCard from '@/components/ItemCard.vue'
import ItemRow from '@/components/ItemRow.vue'
import LibraryTabs from '@/components/LibraryTabs.vue'

const props = defineProps<{ libraryId: string }>()
const auth = useAuth()
const route = useRoute()
const router = useRouter()

const PAGE_SIZE = 48
const SORTS = [
  { label: 'Title', value: 'media.metadata.title', desc: false },
  { label: 'Author', value: 'media.metadata.authorNameLF', desc: false },
  { label: 'Recently added', value: 'addedAt', desc: true },
  { label: 'Published', value: 'media.metadata.publishedYear', desc: true },
  { label: 'Length', value: 'media.duration', desc: true }
]
const PROGRESS = [
  { label: 'Not started', value: 'not-started' },
  { label: 'In progress', value: 'in-progress' },
  { label: 'Finished', value: 'finished' }
]

// One slot per item in the library, filled a page at a time as it scrolls into view (or is jumped to),
// so the A–Z index can go straight to any letter without loading everything before it.
const slots = ref<(LibraryItem | null)[]>([])
const total = ref(0)
const loading = ref(false)
const sortIndex = ref(0)
const filterData = ref<FilterData | null>(null)

const library = computed(() => auth.libraries.find((l) => l.id === props.libraryId))
const isPodcast = computed(() => library.value?.mediaType === 'podcast')

// The filter lives in the URL (?filter=genres:Fantasy) so Back and shared links keep it.
const filter = computed(() => {
  const f = route.query.filter
  if (typeof f !== 'string' || !f.includes(':')) return undefined
  const i = f.indexOf(':')
  return { group: f.slice(0, i), value: f.slice(i + 1) }
})
const filterValue = computed({
  get: () => (filter.value ? `${filter.value.group}:${filter.value.value}` : ''),
  set: (v: string) => router.replace({ query: { ...route.query, filter: v || undefined } })
})
// One filter at a time (as the server allows), picked from a menu per group.
const filterGroups = computed(() => {
  const d = filterData.value
  const groups = [
    { key: 'progress', label: 'Progress', options: isPodcast.value ? [] : PROGRESS },
    { key: 'genres', label: 'Genre', options: (d?.genres ?? []).map((g) => ({ label: g, value: g })) },
    { key: 'narrators', label: 'Narrator', options: (d?.narrators ?? []).map((n) => ({ label: n, value: n })) },
    { key: 'tags', label: 'Tag', options: (d?.tags ?? []).map((t) => ({ label: t, value: t })) }
  ]
  return groups.filter((g) => g.options.length)
})
function chipLabel(g: { key: string; label: string; options: { label: string; value: string }[] }) {
  if (filter.value?.group !== g.key) return g.label
  return `${g.label}: ${g.options.find((o) => o.value === filter.value!.value)?.label ?? filter.value.value}`
}

// List (compact rows) or grid (covers), remembered on this device.
const VIEW_KEY = 'shelf.libraryView'
const view = ref<'list' | 'grid'>(localStorage.getItem(VIEW_KEY) === 'grid' ? 'grid' : 'list')
watch(view, (v) => localStorage.setItem(VIEW_KEY, v))

// Bumped on every reset, so pages still arriving for an old sort or filter are dropped.
let generation = 0
let pages = new Map<number, Promise<void>>()

function loadPage(p: number): Promise<void> {
  const known = pages.get(p)
  if (known) return known
  const gen = generation
  const sort = SORTS[sortIndex.value]
  const job = abs
    .libraryItems(props.libraryId, p, PAGE_SIZE, sort.value, sort.desc, filter.value)
    .then((res) => {
      if (gen !== generation) return
      if (slots.value.length !== res.total) {
        total.value = res.total
        slots.value = Array.from({ length: res.total }, (_, i) => slots.value[i] ?? null)
      }
      slots.value.splice(p * PAGE_SIZE, res.results.length, ...res.results)
    })
    .catch((e) => {
      if (gen === generation) pages.delete(p) // let it be tried again when scrolled back to
      throw e
    })
  pages.set(p, job)
  return job
}

async function reset() {
  generation++
  pages = new Map()
  slots.value = []
  total.value = 0
  activeLetter.value = null
  loading.value = true
  const gen = generation
  try {
    await loadPage(0)
  } finally {
    if (gen === generation) loading.value = false
  }
}

// Placeholder rows load their page when they come near the screen. The page scrolls inside <main>.
const observer = new IntersectionObserver(
  (entries) => {
    for (const e of entries) if (e.isIntersecting) loadPage(Number((e.target as HTMLElement).dataset.page)).catch(() => {})
  },
  { root: document.querySelector('main'), rootMargin: '800px 0px' }
)
const vLoadPage: Directive<HTMLElement> = {
  mounted: (el) => observer.observe(el),
  unmounted: (el) => observer.unobserve(el)
}
onBeforeUnmount(() => observer.disconnect())

// A–Z index: shown when sorted by title or author, where items run in letter order.
const LETTERS = ['#', ...'ABCDEFGHIJKLMNOPQRSTUVWXYZ']
const showAz = computed(() => !SORTS[sortIndex.value].desc && total.value > PAGE_SIZE / 2)
const activeLetter = ref<string | null>(null)

function sortKey(item: LibraryItem) {
  const m = item.media.metadata
  if (sortIndex.value === 1) return m.authorNameLF ?? m.authorName ?? ''
  return (auth.sortingIgnorePrefix ? m.titleIgnorePrefix : null) ?? m.title ?? ''
}
// '#' (numbers and symbols) is 0, A–Z are 1–26. Accents are dropped, so É files under E.
function letterRank(s: string) {
  const c = s.trim().normalize('NFD').charAt(0).toUpperCase()
  return c >= 'A' && c <= 'Z' ? c.charCodeAt(0) - 64 : 0
}
const rankAt = (i: number) => letterRank(sortKey(slots.value[i]!))

let jumpToken = 0
async function jumpTo(letter: string) {
  if (!total.value) return
  const token = ++jumpToken
  const target = LETTERS.indexOf(letter)
  activeLetter.value = letter
  // Binary search over pages for the first one that reaches the letter, then within that page.
  let lo = 0
  let hi = Math.ceil(total.value / PAGE_SIZE) - 1
  try {
    while (lo < hi) {
      const mid = (lo + hi) >> 1
      await loadPage(mid)
      if (token !== jumpToken) return
      if (rankAt(Math.min((mid + 1) * PAGE_SIZE, total.value) - 1) >= target) hi = mid
      else lo = mid + 1
    }
    await loadPage(lo)
  } catch {
    return
  }
  if (token !== jumpToken) return
  let i = lo * PAGE_SIZE
  const end = Math.min(i + PAGE_SIZE, total.value) - 1
  while (i < end && rankAt(i) < target) i++
  document.querySelector(`[data-index="${i}"]`)?.scrollIntoView({ block: 'start' })
}

// Dragging a finger (or the mouse, held down) along the index jumps as it goes, like a phone's contacts list.
let dragging = false
function letterAt(e: PointerEvent) {
  return (document.elementFromPoint(e.clientX, e.clientY) as HTMLElement | null)?.dataset.letter
}
function azDown(e: PointerEvent) {
  dragging = true
  ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
  const l = letterAt(e)
  if (l) jumpTo(l)
}
function azMove(e: PointerEvent) {
  if (!dragging) return
  const l = letterAt(e)
  if (l && l !== activeLetter.value) jumpTo(l)
}
const azUp = () => (dragging = false)
// Keyboard: the letters are buttons too.
function azKey(e: KeyboardEvent, l: string) {
  if (e.key === 'Enter' || e.key === ' ') {
    e.preventDefault()
    jumpTo(l)
  }
}

watch(
  () => props.libraryId,
  async (id) => {
    auth.setLibrary(id)
    reset()
    filterData.value = await abs.filterData(id).catch(() => null)
  },
  { immediate: true }
)
watch([sortIndex, filterValue], reset)
</script>

<template>
  <div class="space-y-4 px-4 pt-4 pb-8 md:px-8 md:pt-2">
    <header class="flex items-end gap-3">
      <div class="min-w-0 flex-1">
        <h1 class="truncate text-2xl font-extrabold tracking-tight md:text-[26px]">{{ library?.name }}</h1>
        <p class="text-[13px] text-ink-500">{{ total.toLocaleString() }} {{ isPodcast ? 'podcasts' : 'books' }}<template v-if="filter"> · filtered</template></p>
      </div>
      <div class="flex rounded-md bg-ink-800 p-0.5" role="group" aria-label="View">
        <button class="view-btn" :class="{ 'view-on': view === 'grid' }" aria-label="Show as grid" :aria-pressed="view === 'grid'" @click="view = 'grid'">
          <Icon name="grid" class="h-3.5 w-3.5" />
        </button>
        <button class="view-btn" :class="{ 'view-on': view === 'list' }" aria-label="Show as list" :aria-pressed="view === 'list'" @click="view = 'list'">
          <Icon name="rows" class="h-3.5 w-3.5" />
        </button>
      </div>
    </header>
    <LibraryTabs :library-id="libraryId" />

    <div class="no-scrollbar -mx-4 flex items-center gap-2 overflow-x-auto px-4 md:mx-0 md:px-0">
      <label v-for="g in filterGroups" :key="g.key" class="chip relative cursor-pointer" :class="{ 'chip-on': filter?.group === g.key }">
        {{ chipLabel(g) }}
        <Icon name="down" class="h-3 w-3 opacity-70" />
        <select
          class="absolute inset-0 cursor-pointer opacity-0"
          :aria-label="g.label"
          :value="filter?.group === g.key ? filter.value : ''"
          @change="filterValue = ($event.target as HTMLSelectElement).value ? `${g.key}:${($event.target as HTMLSelectElement).value}` : ''"
        >
          <option value="">Any {{ g.label.toLowerCase() }}</option>
          <option v-for="o in g.options" :key="o.value" :value="o.value">{{ o.label }}</option>
        </select>
      </label>
      <button v-if="filter" class="chip" aria-label="Clear filter" @click="filterValue = ''"><Icon name="close" class="h-3 w-3" />Clear</button>
      <label class="relative ml-auto flex shrink-0 cursor-pointer items-center gap-1.5 pl-2 text-xs font-semibold">
        <Icon name="sort" class="h-3.5 w-3.5 text-ink-500" />
        {{ SORTS[sortIndex].label }}
        <select v-model="sortIndex" class="absolute inset-0 cursor-pointer opacity-0" aria-label="Sort">
          <option v-for="(s, i) in SORTS" :key="s.value" :value="i">{{ s.label }}</option>
        </select>
      </label>
    </div>

    <p v-if="!loading && !total" class="py-6 text-ink-500">Nothing matches{{ filter ? ' this filter' : '' }}.</p>

    <div class="flex gap-1 md:gap-3">
      <div class="min-w-0 flex-1">
        <div v-if="view === 'list'" class="-mx-1 md:mx-0">
          <div v-if="total" class="row-head hidden gap-x-4 border-b border-ink-800 px-3 pb-2 text-[11px] font-semibold tracking-wider text-ink-500 uppercase md:grid">
            <span class="text-right">#</span><span>Title</span><span>{{ isPodcast ? 'Episodes' : 'Series' }}</span><span class="hidden xl:block">Narrator</span>
            <span class="text-right">Length</span><span>Progress</span><span class="hidden xl:block">Added</span>
          </div>
          <div class="mt-1 flex flex-col px-1 md:px-0">
            <template v-for="(item, i) in slots" :key="item?.id ?? 'slot' + i">
              <ItemRow v-if="item" :item="item" :index="i" :data-index="i" class="slot" />
              <div v-else v-load-page :data-index="i" :data-page="Math.floor(i / PAGE_SIZE)" class="slot row-skeleton" />
            </template>
            <template v-if="loading">
              <div v-for="n in 8" :key="'s' + n" class="row-skeleton" />
            </template>
          </div>
        </div>
        <div v-else class="grid grid-cols-3 gap-x-3 gap-y-5 sm:grid-cols-[repeat(auto-fill,minmax(9rem,1fr))] md:gap-x-5">
          <template v-for="(item, i) in slots" :key="item?.id ?? 'slot' + i">
            <ItemCard v-if="item" :item="item" :data-index="i" class="slot" />
            <div v-else v-load-page :data-index="i" :data-page="Math.floor(i / PAGE_SIZE)" class="slot card-skeleton"><div /></div>
          </template>
          <template v-if="loading">
            <div v-for="n in 6" :key="'s' + n" class="card-skeleton"><div /></div>
          </template>
        </div>
      </div>

      <nav
        v-if="showAz"
        aria-label="Jump to letter"
        class="az sticky top-2 flex shrink-0 touch-none flex-col self-start py-1 select-none md:top-16"
        @pointerdown="azDown"
        @pointermove="azMove"
        @pointerup="azUp"
        @pointercancel="azUp"
      >
        <span
          v-for="l in LETTERS"
          :key="l"
          role="button"
          tabindex="0"
          :data-letter="l"
          :aria-label="l === '#' ? 'Jump to numbers' : `Jump to ${l}`"
          class="az-letter"
          :class="{ 'az-on': l === activeLetter }"
          @keydown="azKey($event, l)"
        >{{ l }}</span>
      </nav>
    </div>
  </div>
</template>

<style scoped>
@reference '../styles.css';
.view-btn {
  @apply flex h-6.5 w-7.5 items-center justify-center rounded text-ink-500 transition-colors hover:text-ink-100;
}
.view-on {
  @apply bg-ink-700 text-ink-100;
}
/* Placeholders match the real rows and cards, so the page doesn't jump as they fill in. */
.row-skeleton {
  @apply my-0.5 h-[62px] shrink-0 animate-pulse rounded-md bg-ink-800/60 md:h-[46px];
}
.card-skeleton > div {
  @apply aspect-square animate-pulse rounded-md bg-ink-800;
}
.card-skeleton::after {
  content: '';
  @apply mt-2 block h-9;
}
.slot {
  @apply scroll-mt-2 md:scroll-mt-16;
}
.az-letter {
  @apply flex w-5 cursor-pointer items-center justify-center rounded text-[10px] leading-[15px] font-bold text-ink-500 transition-colors outline-none hover:text-ink-100 focus-visible:ring-2 focus-visible:ring-accent/60 md:w-6 md:text-[11px] md:leading-4;
}
.az-on {
  @apply text-accent hover:text-accent;
}
@media (width >= 48rem) {
  .row-head {
    grid-template-columns: 1.5rem minmax(0, 1fr) minmax(0, 12rem) 4.5rem 7.5rem;
  }
}
@media (width >= 80rem) {
  .row-head {
    grid-template-columns: 1.5rem minmax(0, 1fr) minmax(0, 12rem) minmax(0, 10rem) 4.5rem 7.5rem 4.5rem;
  }
}
</style>
