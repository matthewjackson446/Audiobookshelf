<script setup lang="ts">
import { ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import { abs } from '@/api/abs'
import type { LibraryItem } from '@/api/types'
import { useAuth } from '@/stores/auth'
import ItemCard from '@/components/ItemCard.vue'

const route = useRoute()
const auth = useAuth()
const results = ref<LibraryItem[]>([])
const loading = ref(false)

watch(
  () => [route.query.q, auth.currentLibrary?.id] as const,
  async ([q, libraryId]) => {
    if (typeof q !== 'string' || !q || !libraryId) return
    loading.value = true
    try {
      const res = await abs.search(libraryId, q)
      results.value = [...(res.book ?? []), ...(res.podcast ?? [])].map((r) => r.libraryItem)
    } finally {
      loading.value = false
    }
  },
  { immediate: true }
)
</script>

<template>
  <div class="space-y-6 p-6 lg:p-10">
    <h1 class="text-2xl font-semibold">Results for “{{ route.query.q }}” <span class="text-base font-normal text-ink-500">in {{ auth.currentLibrary?.name }}</span></h1>
    <p v-if="loading" class="text-ink-500">Searching…</p>
    <p v-else-if="!results.length" class="text-ink-500">No matches.</p>
    <div class="grid grid-cols-2 gap-5 sm:grid-cols-4 lg:grid-cols-6">
      <ItemCard v-for="item in results" :key="item.id" :item="item" />
    </div>
  </div>
</template>
