<script setup lang="ts">
import { computed } from 'vue'
import { abs } from '@/api/abs'
import type { Series } from '@/api/types'

const props = defineProps<{ series: Series; libraryId: string }>()
// Up to three covers fanned out behind each other.
const covers = computed(() => (props.series.books ?? []).map((b) => abs.coverUrl(b, 300)).filter(Boolean).slice(0, 3) as string[])
const count = computed(() => props.series.books?.length ?? 0)
</script>

<template>
  <RouterLink :to="{ name: 'series', params: { libraryId, seriesId: series.id } }" class="group flex flex-col gap-2">
    <div class="relative aspect-square">
      <template v-if="covers.length">
        <img
          v-for="(src, i) in [...covers].reverse()"
          :key="src"
          :src="src"
          alt=""
          loading="lazy"
          class="absolute top-0 h-[85%] w-[85%] rounded-lg object-cover shadow-lg shadow-black/40 transition-transform group-hover:-translate-y-1"
          :style="{ left: `${(covers.length - 1 - i) * 7.5}%`, top: `${(covers.length - 1 - i) * 7.5}%`, zIndex: i }"
        />
      </template>
      <div v-else class="flex h-full items-center justify-center rounded-lg bg-ink-800 p-3 text-center text-sm text-ink-300">{{ series.name }}</div>
    </div>
    <div class="min-w-0">
      <p class="truncate text-sm font-medium group-hover:text-accent">{{ series.name }}</p>
      <p class="text-xs text-ink-500">{{ count }} {{ count === 1 ? 'book' : 'books' }}</p>
    </div>
  </RouterLink>
</template>
