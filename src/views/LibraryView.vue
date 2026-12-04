<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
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

const items = ref<LibraryItem[]>([])
const total = ref(0)
const page = ref(0)
const loading = ref(false)
const sortIndex = ref(0)
const sentinel = ref<HTMLElement | null>(null)
const filterData = ref<FilterData | null>(null)

const library = computed(() => auth.libraries.find((l) => l.id === props.libraryId))
const isPodcast = computed(() => library.value?.mediaType === 'podcast')
const done = computed(() => items.value.length >= total.value && page.value > 0)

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

async function loadMore() {
  if (loading.value || done.value) return
  loading.value = true
  const sort = SORTS[sortIndex.value]
  const forLibrary = props.libraryId
  const forFilter = filterValue.value
  try {
    const res = await abs.libraryItems(forLibrary, page.value, PAGE_SIZE, sort.value, sort.desc, filter.value)
    if (forLibrary !== props.libraryId || forFilter !== filterValue.value) return
    items.value.push(...res.results)
    total.value = res.total
    page.value++
  } finally {
    loading.value = false
  }
}

function reset() {
  items.value = []
  total.value = 0
  page.value = 0
  loadMore()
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

let observer: IntersectionObserver | null = null
onMounted(() => {
  observer = new IntersectionObserver((entries) => entries[0]?.isIntersecting && loadMore(), { rootMargin: '600px' })
  if (sentinel.value) observer.observe(sentinel.value)
})
onBeforeUnmount(() => observer?.disconnect())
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

    <p v-if="!loading && !items.length" class="py-6 text-ink-500">Nothing matches{{ filter ? ' this filter' : '' }}.</p>

    <div v-if="view === 'list'" class="-mx-1 md:mx-0">
      <div v-if="items.length" class="row-head hidden gap-x-4 border-b border-ink-800 px-3 pb-2 text-[11px] font-semibold tracking-wider text-ink-500 uppercase md:grid">
        <span class="text-right">#</span><span>Title</span><span>{{ isPodcast ? 'Episodes' : 'Series' }}</span><span class="hidden xl:block">Narrator</span>
        <span class="text-right">Length</span><span>Progress</span><span class="hidden xl:block">Added</span>
      </div>
      <div class="mt-1 flex flex-col px-1 md:px-0">
        <ItemRow v-for="(item, i) in items" :key="item.id" :item="item" :index="i" />
        <template v-if="loading">
          <div v-for="n in 6" :key="'s' + n" class="my-1 h-11 animate-pulse rounded-md bg-ink-800/70" />
        </template>
      </div>
    </div>
    <div v-else class="grid grid-cols-3 gap-x-3 gap-y-5 sm:grid-cols-[repeat(auto-fill,minmax(9rem,1fr))] md:gap-x-5">
      <ItemCard v-for="item in items" :key="item.id" :item="item" />
      <template v-if="loading">
        <div v-for="n in 6" :key="'s' + n" class="aspect-square animate-pulse rounded-md bg-ink-800" />
      </template>
    </div>
    <div ref="sentinel" class="h-1" />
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
