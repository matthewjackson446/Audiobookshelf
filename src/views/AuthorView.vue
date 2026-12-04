<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { abs } from '@/api/abs'
import type { AuthorDetail } from '@/api/types'
import { stripHtml } from '@/lib/format'
import ItemCard from '@/components/ItemCard.vue'

const props = defineProps<{ id: string }>()
const author = ref<AuthorDetail | null>(null)
const error = ref<string | null>(null)

watch(
  () => props.id,
  async (id) => {
    author.value = null
    error.value = null
    try {
      author.value = await abs.author(id)
    } catch (e) {
      error.value = e instanceof Error ? e.message : String(e)
    }
  },
  { immediate: true }
)

const image = computed(() => (author.value ? abs.authorImageUrl(author.value, 400) : null))
const initials = computed(() =>
  (author.value?.name ?? '')
    .split(/\s+/)
    .map((w) => w[0])
    .slice(0, 2)
    .join('')
    .toUpperCase()
)

// Books that aren't part of any series listed on this page.
const standalone = computed(() => {
  if (!author.value) return []
  const inSeries = new Set(author.value.series.flatMap((s) => s.items.map((i) => i.id)))
  return author.value.libraryItems.filter((i) => !inSeries.has(i.id))
})
</script>

<template>
  <div v-if="error" class="p-10 text-red-300">{{ error }}</div>
  <div v-else-if="!author" class="p-10 text-ink-500">Loading…</div>
  <div v-else class="space-y-10 px-4 pt-4 pb-8 md:px-8 md:pt-2">
    <header class="flex flex-col items-start gap-6 sm:flex-row sm:items-center">
      <div class="aspect-square w-28 shrink-0 overflow-hidden rounded-full bg-ink-800 shadow-lg shadow-black/30 sm:w-36">
        <img v-if="image" :src="image" :alt="author.name" class="h-full w-full object-cover" />
        <div v-else class="flex h-full items-center justify-center text-3xl font-semibold text-ink-500">{{ initials }}</div>
      </div>
      <div class="space-y-2">
        <h1 class="text-2xl font-extrabold tracking-tight md:text-[26px]">{{ author.name }}</h1>
        <p class="text-sm text-ink-500">{{ author.libraryItems.length }} {{ author.libraryItems.length === 1 ? 'book' : 'books' }}</p>
        <p v-if="author.description" class="max-w-3xl text-ink-300">{{ stripHtml(author.description) }}</p>
      </div>
    </header>

    <section v-for="s in author.series" :key="s.id" class="space-y-4">
      <RouterLink :to="{ name: 'series', params: { libraryId: author.libraryItems[0]?.libraryId ?? '', seriesId: s.id } }" class="text-lg font-semibold hover:text-accent">
        {{ s.name }} <span class="text-sm font-normal text-ink-500">· series</span>
      </RouterLink>
      <div class="grid grid-cols-3 gap-x-3 gap-y-5 sm:grid-cols-[repeat(auto-fill,minmax(9rem,1fr))] md:gap-x-5">
        <ItemCard v-for="item in s.items" :key="item.id" :item="item" />
      </div>
    </section>

    <section v-if="standalone.length" class="space-y-4">
      <h2 class="text-lg font-semibold">{{ author.series.length ? 'Other books' : 'Books' }}</h2>
      <div class="grid grid-cols-3 gap-x-3 gap-y-5 sm:grid-cols-[repeat(auto-fill,minmax(9rem,1fr))] md:gap-x-5">
        <ItemCard v-for="item in standalone" :key="item.id" :item="item" />
      </div>
    </section>
  </div>
</template>
