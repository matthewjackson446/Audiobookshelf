<script setup lang="ts">
import { ref, watch } from 'vue'
import { abs } from '@/api/abs'
import type { Shelf } from '@/api/types'
import { useAuth } from '@/stores/auth'
import ItemCard from '@/components/ItemCard.vue'

const auth = useAuth()
const shelves = ref<Shelf[]>([])
const loading = ref(true)
const error = ref<string | null>(null)

// Item shelves only for now; series/author shelves come later.
const ITEM_SHELF_TYPES = ['book', 'podcast', 'episode']

watch(
  () => auth.currentLibrary?.id,
  async (id) => {
    if (!id) return
    loading.value = true
    error.value = null
    try {
      shelves.value = (await abs.personalized(id)).filter((s) => ITEM_SHELF_TYPES.includes(s.type) && s.entities.length)
    } catch (e) {
      error.value = e instanceof Error ? e.message : String(e)
    } finally {
      loading.value = false
    }
  },
  { immediate: true }
)
</script>

<template>
  <div class="space-y-10 p-6 lg:p-10">
    <header class="flex flex-wrap items-end justify-between gap-4">
      <div>
        <p class="text-sm text-ink-500">Welcome back, {{ auth.user?.username }}</p>
        <h1 class="text-3xl font-semibold">{{ auth.currentLibrary?.name ?? 'Home' }}</h1>
      </div>
      <select
        v-if="auth.libraries.length > 1"
        :value="auth.currentLibrary?.id"
        class="rounded-md bg-ink-800 px-3 py-2 text-sm md:hidden"
        @change="auth.setLibrary(($event.target as HTMLSelectElement).value)"
      >
        <option v-for="l in auth.libraries" :key="l.id" :value="l.id">{{ l.name }}</option>
      </select>
    </header>

    <p v-if="error" class="text-red-300">{{ error }}</p>
    <div v-else-if="loading" class="grid grid-cols-2 gap-5 sm:grid-cols-4 lg:grid-cols-6">
      <div v-for="n in 6" :key="n" class="aspect-square animate-pulse rounded-lg bg-ink-800" />
    </div>
    <p v-else-if="!shelves.length" class="text-ink-500">Nothing here yet.</p>

    <section v-for="shelf in shelves" :key="shelf.id" class="space-y-4">
      <h2 class="text-lg font-semibold">{{ shelf.label }}</h2>
      <div class="grid grid-cols-2 gap-5 sm:grid-cols-4 lg:grid-cols-6">
        <ItemCard v-for="item in shelf.entities.slice(0, 12)" :key="item.id + (item.recentEpisode?.id ?? '')" :item="item" />
      </div>
    </section>
  </div>
</template>
