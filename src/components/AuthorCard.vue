<script setup lang="ts">
import { computed } from 'vue'
import { abs } from '@/api/abs'
import type { Author } from '@/api/types'

const props = defineProps<{ author: Author }>()
const image = computed(() => abs.authorImageUrl(props.author, 300))
const initials = computed(() =>
  props.author.name
    .split(/\s+/)
    .map((w) => w[0])
    .slice(0, 2)
    .join('')
    .toUpperCase()
)
</script>

<template>
  <RouterLink :to="{ name: 'author', params: { id: author.id } }" class="group flex flex-col items-center gap-2 text-center">
    <div class="aspect-square w-full overflow-hidden rounded-full bg-ink-800 shadow-lg shadow-black/30">
      <img v-if="image" :src="image" :alt="author.name" loading="lazy" class="h-full w-full object-cover" />
      <div v-else class="flex h-full items-center justify-center text-2xl font-semibold text-ink-500">{{ initials }}</div>
    </div>
    <div class="w-full min-w-0">
      <p class="truncate text-[13px] font-semibold group-hover:underline">{{ author.name }}</p>
      <p v-if="author.numBooks" class="text-xs text-ink-500">{{ author.numBooks }} {{ author.numBooks === 1 ? 'book' : 'books' }}</p>
    </div>
  </RouterLink>
</template>
