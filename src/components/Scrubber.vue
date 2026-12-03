<script setup lang="ts">
import { computed, ref } from 'vue'
import { formatTime } from '@/lib/format'
import { usePlayer } from '@/stores/player'

// Position slider for the current chapter (or the whole book when it has no chapters).
const player = usePlayer()
const dragging = ref<number | null>(null)
const shown = computed(() => dragging.value ?? player.currentTime)
const range = computed(() => {
  const ch = player.currentChapter
  return ch ? { start: ch.start, end: ch.end } : { start: 0, end: player.duration }
})

function onInput(e: Event) {
  dragging.value = Number((e.target as HTMLInputElement).value)
}
function onChange() {
  if (dragging.value !== null) player.seek(dragging.value)
  dragging.value = null
}
</script>

<template>
  <div class="flex items-center gap-3 text-xs text-ink-500 tabular-nums">
    <span class="w-14 text-right">{{ formatTime(shown - range.start) }}</span>
    <input type="range" class="scrubber" :min="range.start" :max="range.end" step="1" :value="shown" aria-label="Position" @input="onInput" @change="onChange" />
    <span class="w-14">-{{ formatTime(range.end - shown) }}</span>
  </div>
</template>
