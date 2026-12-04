<script setup lang="ts">
import { computed } from 'vue'
import type { Narrator } from '@/api/types'

// Narrators have no page or picture of their own on the server: a card opens the library filtered by them.
const props = defineProps<{ narrator: Narrator; libraryId: string }>()
const initials = computed(() =>
  props.narrator.name
    .split(/\s+/)
    .map((w) => w[0])
    .slice(0, 2)
    .join('')
    .toUpperCase()
)
</script>

<template>
  <RouterLink
    :to="{ name: 'library', params: { libraryId }, query: { filter: `narrators:${narrator.name}` } }"
    class="group flex flex-col items-center gap-2 text-center"
  >
    <div class="flex aspect-square w-full items-center justify-center rounded-full bg-ink-800 text-2xl font-semibold text-ink-500 shadow-lg shadow-black/30 transition-colors group-hover:bg-ink-750">
      {{ initials }}
    </div>
    <div class="w-full min-w-0">
      <p class="truncate text-[13px] font-semibold group-hover:underline">{{ narrator.name }}</p>
      <p v-if="narrator.numBooks" class="text-xs text-ink-500">{{ narrator.numBooks }} {{ narrator.numBooks === 1 ? 'book' : 'books' }}</p>
    </div>
  </RouterLink>
</template>
