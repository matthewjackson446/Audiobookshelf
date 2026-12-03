<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { abs } from '@/api/abs'
import type { LibraryItem } from '@/api/types'
import { useAuth } from '@/stores/auth'
import ItemCard from '@/components/ItemCard.vue'
import LibraryTabs from '@/components/LibraryTabs.vue'

const props = defineProps<{ libraryId: string }>()
const auth = useAuth()

const PAGE_SIZE = 48
const SORTS = [
  { label: 'Title', value: 'media.metadata.title', desc: false },
  { label: 'Author', value: 'media.metadata.authorNameLF', desc: false },
  { label: 'Recently added', value: 'addedAt', desc: true },
  { label: 'Published', value: 'media.metadata.publishedYear', desc: true },
  { label: 'Length', value: 'media.duration', desc: true }
]

const items = ref<LibraryItem[]>([])
const total = ref(0)
const page = ref(0)
const loading = ref(false)
const sortIndex = ref(0)
const sentinel = ref<HTMLElement | null>(null)

const library = computed(() => auth.libraries.find((l) => l.id === props.libraryId))
const done = computed(() => items.value.length >= total.value && page.value > 0)

async function loadMore() {
  if (loading.value || done.value) return
  loading.value = true
  const sort = SORTS[sortIndex.value]
  const forLibrary = props.libraryId
  try {
    const res = await abs.libraryItems(forLibrary, page.value, PAGE_SIZE, sort.value, sort.desc)
    if (forLibrary !== props.libraryId) return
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

watch(() => props.libraryId, (id) => {
  auth.setLibrary(id)
  reset()
}, { immediate: true })
watch(sortIndex, reset)

let observer: IntersectionObserver | null = null
onMounted(() => {
  observer = new IntersectionObserver((entries) => entries[0]?.isIntersecting && loadMore(), { rootMargin: '600px' })
  if (sentinel.value) observer.observe(sentinel.value)
})
onBeforeUnmount(() => observer?.disconnect())
</script>

<template>
  <div class="space-y-6 p-5 lg:p-10">
    <header class="flex flex-wrap items-end justify-between gap-4">
      <div>
        <h1 class="text-3xl font-semibold">{{ library?.name }}</h1>
        <p class="text-sm text-ink-500">{{ total }} {{ library?.mediaType === 'podcast' ? 'podcasts' : 'books' }}</p>
      </div>
      <LibraryTabs v-if="library?.mediaType === 'book'" :library-id="libraryId" />
      <label class="flex items-center gap-2 text-sm text-ink-300">
        Sort
        <select v-model="sortIndex" class="rounded-md bg-ink-800 px-3 py-2">
          <option v-for="(s, i) in SORTS" :key="s.value" :value="i">{{ s.label }}</option>
        </select>
      </label>
    </header>

    <div class="grid grid-cols-3 gap-4 sm:grid-cols-4 sm:gap-5 lg:grid-cols-6 2xl:grid-cols-8">
      <ItemCard v-for="item in items" :key="item.id" :item="item" />
      <template v-if="loading">
        <div v-for="n in 6" :key="'s' + n" class="aspect-square animate-pulse rounded-lg bg-ink-800" />
      </template>
    </div>
    <div ref="sentinel" class="h-1" />
  </div>
</template>
