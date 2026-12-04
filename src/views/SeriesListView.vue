<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { abs } from '@/api/abs'
import type { Series } from '@/api/types'
import { useAuth } from '@/stores/auth'
import LibraryTabs from '@/components/LibraryTabs.vue'
import SeriesCard from '@/components/SeriesCard.vue'

const props = defineProps<{ libraryId: string }>()
const auth = useAuth()
const PAGE_SIZE = 36

const series = ref<Series[]>([])
const total = ref(0)
const page = ref(0)
const loading = ref(false)
const sentinel = ref<HTMLElement | null>(null)
const library = computed(() => auth.libraries.find((l) => l.id === props.libraryId))

async function loadMore() {
  if (loading.value || (page.value > 0 && series.value.length >= total.value)) return
  loading.value = true
  const forLibrary = props.libraryId
  try {
    const res = await abs.series(forLibrary, page.value, PAGE_SIZE)
    if (forLibrary !== props.libraryId) return
    series.value.push(...res.results)
    total.value = res.total
    page.value++
  } finally {
    loading.value = false
  }
}

watch(
  () => props.libraryId,
  (id) => {
    auth.setLibrary(id)
    series.value = []
    total.value = 0
    page.value = 0
    loadMore()
  },
  { immediate: true }
)

let observer: IntersectionObserver | null = null
onMounted(() => {
  observer = new IntersectionObserver((e) => e[0]?.isIntersecting && loadMore(), { rootMargin: '600px' })
  if (sentinel.value) observer.observe(sentinel.value)
})
onBeforeUnmount(() => observer?.disconnect())
</script>

<template>
  <div class="space-y-6 px-4 pt-4 pb-8 md:px-8 md:pt-2">
    <header class="flex flex-wrap items-end justify-between gap-4">
      <div>
        <h1 class="text-2xl font-extrabold tracking-tight md:text-[26px]">Series</h1>
        <p class="text-sm text-ink-500">{{ total }} in {{ library?.name }}</p>
      </div>
      <LibraryTabs :library-id="libraryId" />
    </header>
    <p v-if="!loading && !series.length" class="text-ink-500">No series in this library.</p>
    <div class="grid grid-cols-3 gap-x-3 gap-y-5 sm:grid-cols-[repeat(auto-fill,minmax(9rem,1fr))] md:gap-x-5">
      <SeriesCard v-for="s in series" :key="s.id" :series="s" :library-id="libraryId" />
    </div>
    <div ref="sentinel" class="h-1" />
  </div>
</template>
