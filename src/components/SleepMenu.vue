<script setup lang="ts">
import { ref } from 'vue'
import { formatTime } from '@/lib/format'
import { usePlayer } from '@/stores/player'
import Icon from './Icon.vue'

const player = usePlayer()
const open = ref(false)
const OPTIONS = [5, 10, 15, 30, 45, 60]

function choose(v: number | 'chapter' | null) {
  player.setSleep(v)
  open.value = false
}
</script>

<template>
  <div class="relative">
    <button
      class="flex items-center gap-1.5 rounded-md px-2 py-1 text-xs hover:bg-ink-700"
      :class="player.sleep ? 'text-accent' : 'text-ink-300'"
      aria-label="Sleep timer"
      @click="open = !open"
    >
      <Icon name="moon" class="h-4 w-4" />
      <span v-if="player.sleep" class="tabular-nums">{{ formatTime(player.sleepRemaining) }}</span>
    </button>
    <div v-if="open" class="absolute right-0 bottom-full z-10 mb-2 w-44 overflow-hidden rounded-lg border border-ink-700 bg-ink-800 py-1 text-sm shadow-xl">
      <p class="px-3 py-1.5 text-xs text-ink-500">Sleep timer</p>
      <button v-for="m in OPTIONS" :key="m" class="menu-item" @click="choose(m)">{{ m }} minutes</button>
      <button class="menu-item" :disabled="!player.currentChapter" @click="choose('chapter')">End of chapter</button>
      <button v-if="player.sleep" class="menu-item text-red-300" @click="choose(null)">Turn off</button>
    </div>
  </div>
</template>

<style scoped>
@reference '../styles.css';
.menu-item {
  @apply block w-full px-3 py-1.5 text-left hover:bg-ink-700 disabled:opacity-40;
}
</style>
