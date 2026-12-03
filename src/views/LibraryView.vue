<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { abs } from '@/api/abs'
import type { FilterData, LibraryItem } from '@/api/types'
import { useAuth } from '@/stores/auth'
import ItemCard from '@/components/ItemCard.vue'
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
  <div class="space-y-6 p-5 lg:p-10">
    <header class="space-y-4">
      <div>
        <h1 class="text-3xl font-semibold">{{ library?.name }}</h1>
        <p class="text-sm text-ink-500">{{ total }} {{ isPodcast ? 'podcasts' : 'books' }}<template v-if="filter"> · filtered</template></p>
      </div>
      <div class="flex flex-wrap items-center justify-between gap-3">
        <LibraryTabs :library-id="libraryId" />
        <div class="flex flex-wrap items-center gap-2 text-sm">
          <select v-model="filterValue" class="max-w-48 rounded-md bg-ink-800 px-3 py-2" :class="{ 'text-accent': filter }" aria-label="Filter">
            <option value="">All {{ isPodcast ? 'podcasts' : 'books' }}</option>
            <optgroup v-if="!isPodcast" label="Progress">
              <option v-for="p in PROGRESS" :key="p.value" :value="`progress:${p.value}`">{{ p.label }}</option>
            </optgroup>
            <optgroup v-if="filterData?.genres.length" label="Genre">
              <option v-for="g in filterData.genres" :key="g" :value="`genres:${g}`">{{ g }}</option>
            </optgroup>
            <optgroup v-if="filterData?.narrators?.length" label="Narrator">
              <option v-for="n in filterData.narrators" :key="n" :value="`narrators:${n}`">{{ n }}</option>
            </optgroup>
            <optgroup v-if="filterData?.tags.length" label="Tag">
              <option v-for="t in filterData.tags" :key="t" :value="`tags:${t}`">{{ t }}</option>
            </optgroup>
          </select>
          <select v-model="sortIndex" class="rounded-md bg-ink-800 px-3 py-2" aria-label="Sort">
            <option v-for="(s, i) in SORTS" :key="s.value" :value="i">{{ s.label }}</option>
          </select>
        </div>
      </div>
    </header>

    <p v-if="!loading && !items.length" class="text-ink-500">Nothing matches{{ filter ? ' this filter' : '' }}.</p>
    <div class="grid grid-cols-3 gap-4 sm:grid-cols-4 sm:gap-5 lg:grid-cols-6 2xl:grid-cols-8">
      <ItemCard v-for="item in items" :key="item.id" :item="item" />
      <template v-if="loading">
        <div v-for="n in 6" :key="'s' + n" class="aspect-square animate-pulse rounded-lg bg-ink-800" />
      </template>
    </div>
    <div ref="sentinel" class="h-1" />
  </div>
</template>
