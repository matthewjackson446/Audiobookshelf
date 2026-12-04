<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { abs } from '@/api/abs'
import type { Author } from '@/api/types'
import { useAuth } from '@/stores/auth'
import AuthorCard from '@/components/AuthorCard.vue'
import LibraryTabs from '@/components/LibraryTabs.vue'

const props = defineProps<{ libraryId: string }>()
const auth = useAuth()
const authors = ref<Author[]>([])
const loading = ref(true)
const filter = ref('')
const library = computed(() => auth.libraries.find((l) => l.id === props.libraryId))
const shown = computed(() => {
  const q = filter.value.trim().toLowerCase()
  return q ? authors.value.filter((a) => a.name.toLowerCase().includes(q)) : authors.value
})

watch(
  () => props.libraryId,
  async (id) => {
    auth.setLibrary(id)
    loading.value = true
    try {
      authors.value = (await abs.authors(id)).sort((a, b) => a.name.localeCompare(b.name))
    } finally {
      loading.value = false
    }
  },
  { immediate: true }
)
</script>

<template>
  <div class="space-y-6 px-4 pt-4 pb-8 md:px-8 md:pt-2">
    <header class="flex flex-wrap items-end justify-between gap-4">
      <div>
        <h1 class="text-2xl font-extrabold tracking-tight md:text-[26px]">Authors</h1>
        <p class="text-sm text-ink-500">{{ authors.length }} in {{ library?.name }}</p>
      </div>
      <div class="flex flex-wrap items-center gap-3">
        <input v-model="filter" type="search" placeholder="Filter authors" class="rounded-md bg-ink-800 px-3 py-2 text-sm outline-none placeholder:text-ink-500 focus:ring-2 focus:ring-accent/60" />
        <LibraryTabs :library-id="libraryId" />
      </div>
    </header>
    <p v-if="loading" class="text-ink-500">Loading…</p>
    <p v-else-if="!shown.length" class="text-ink-500">No authors found.</p>
    <div class="grid grid-cols-3 gap-x-3 gap-y-5 sm:grid-cols-[repeat(auto-fill,minmax(8rem,1fr))] md:gap-x-5">
      <AuthorCard v-for="a in shown" :key="a.id" :author="a" />
    </div>
  </div>
</template>
