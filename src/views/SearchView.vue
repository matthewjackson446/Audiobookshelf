<script setup lang="ts">
import { ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { abs } from '@/api/abs'
import type { LibraryItem } from '@/api/types'
import { useAuth } from '@/stores/auth'
import ItemCard from '@/components/ItemCard.vue'

const route = useRoute()
const router = useRouter()
const input = ref(typeof route.query.q === 'string' ? route.query.q : '')

function submit() {
  if (input.value.trim()) router.replace({ name: 'search', query: { q: input.value.trim() } })
}
const auth = useAuth()
const results = ref<LibraryItem[]>([])
const loading = ref(false)

watch(
  () => [route.query.q, auth.currentLibrary?.id] as const,
  async ([q, libraryId]) => {
    if (typeof q !== 'string' || !q || !libraryId) {
      results.value = []
      return
    }
    input.value = q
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
  <div class="space-y-6 px-4 pt-4 pb-8 md:px-8 md:pt-2">
    <form class="md:hidden" @submit.prevent="submit">
      <input v-model="input" type="search" enterkeyhint="search" :placeholder="`Search ${auth.currentLibrary?.name ?? ''}`" class="w-full rounded-lg bg-ink-800 px-4 py-3 outline-none placeholder:text-ink-500 focus:ring-2 focus:ring-accent/60" />
    </form>
    <template v-if="route.query.q">
      <h1 class="text-2xl font-semibold">Results for “{{ route.query.q }}” <span class="text-base font-normal text-ink-500">in {{ auth.currentLibrary?.name }}</span></h1>
      <p v-if="loading" class="text-ink-500">Searching…</p>
      <p v-else-if="!results.length" class="text-ink-500">No matches.</p>
    </template>
    <div class="grid grid-cols-3 gap-x-3 gap-y-5 sm:grid-cols-[repeat(auto-fill,minmax(9rem,1fr))] md:gap-x-5">
      <ItemCard v-for="item in results" :key="item.id" :item="item" />
    </div>
  </div>
</template>
