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
  <div class="space-y-6 p-5 lg:p-10">
    <header class="flex flex-wrap items-end justify-between gap-4">
      <div>
        <h1 class="text-3xl font-semibold">Authors</h1>
        <p class="text-sm text-ink-500">{{ authors.length }} in {{ library?.name }}</p>
      </div>
      <div class="flex flex-wrap items-center gap-3">
        <input v-model="filter" type="search" placeholder="Filter authors" class="rounded-md bg-ink-800 px-3 py-2 text-sm outline-none placeholder:text-ink-500 focus:ring-2 focus:ring-accent/60" />
        <LibraryTabs :library-id="libraryId" />
      </div>
    </header>
    <p v-if="loading" class="text-ink-500">Loading…</p>
    <p v-else-if="!shown.length" class="text-ink-500">No authors found.</p>
    <div class="grid grid-cols-3 gap-5 sm:grid-cols-5 lg:grid-cols-8">
      <AuthorCard v-for="a in shown" :key="a.id" :author="a" />
    </div>
  </div>
</template>
