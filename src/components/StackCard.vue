<script setup lang="ts">
import { computed } from 'vue'
import { abs } from '@/api/abs'
import type { LibraryItem } from '@/api/types'

// A card with up to three covers fanned out: used for collections and playlists.
const props = defineProps<{ name: string; items: LibraryItem[]; count: number; noun: string; to: object }>()
const covers = computed(() => props.items.map((b) => abs.coverUrl(b, 300)).filter(Boolean).slice(0, 3) as string[])
</script>

<template>
  <RouterLink :to="to" class="group flex flex-col gap-2">
    <div class="relative aspect-square">
      <img
        v-for="(src, i) in [...covers].reverse()"
        :key="src + i"
        :src="src"
        alt=""
        loading="lazy"
        class="absolute h-[85%] w-[85%] rounded-md object-cover shadow-md shadow-black/40 transition-transform group-hover:-translate-y-1"
        :style="{ left: `${(covers.length - 1 - i) * 7.5}%`, top: `${(covers.length - 1 - i) * 7.5}%`, zIndex: i }"
      />
      <div v-if="!covers.length" class="flex h-full items-center justify-center rounded-md bg-ink-800 p-3 text-center text-sm text-ink-300">{{ name }}</div>
    </div>
    <div class="min-w-0">
      <p class="truncate text-[13px] font-semibold group-hover:underline">{{ name }}</p>
      <p class="text-xs text-ink-500">{{ count }} {{ count === 1 ? noun : noun + 's' }}</p>
    </div>
  </RouterLink>
</template>
