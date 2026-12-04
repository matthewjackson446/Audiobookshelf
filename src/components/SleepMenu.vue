<script setup lang="ts">
import { ref } from 'vue'
import { formatTime } from '@/lib/format'
import { usePlayer } from '@/stores/player'
import Icon from './Icon.vue'

// pill: a labelled button for the full player; otherwise an icon button for the player bar.
defineProps<{ pill?: boolean }>()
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
      class="flex items-center gap-1.5 rounded-full text-xs font-semibold transition-colors"
      :class="[
        pill ? 'h-8 px-3' : 'h-8 min-w-8 justify-center px-2',
        player.sleep ? 'bg-accent/10 text-accent' : pill ? 'bg-white/8 text-ink-100 hover:bg-white/14' : 'text-ink-300 hover:bg-white/10 hover:text-ink-100'
      ]"
      aria-label="Sleep timer"
      title="Sleep timer"
      @click="open = !open"
    >
      <Icon name="moon" class="h-4 w-4" />
      <span v-if="player.sleep" class="tabular-nums">{{ formatTime(player.sleepRemaining) }}</span>
      <span v-else-if="pill">Sleep</span>
    </button>
    <div
      v-if="open"
      class="absolute bottom-full z-10 mb-2 w-44 overflow-hidden rounded-lg border border-ink-700 bg-ink-800 py-1 text-sm shadow-xl"
      :class="pill ? 'left-0' : 'right-0'"
    >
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
