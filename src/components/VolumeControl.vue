<script setup lang="ts">
import { computed } from 'vue'
import { usePlayer, volumeAdjustable } from '@/stores/player'
import { nativeAudio } from '@/lib/nativeBridge'
import Icon from './Icon.vue'

// Mute button and volume slider for the app itself. Scroll over it to adjust in 5% steps.
// Hidden on iPhone and iPad, where only the hardware buttons change the volume.
defineProps<{ wide?: boolean }>()
const player = usePlayer()
const level = computed(() => (player.muted ? 0 : player.volume))
const icon = computed(() => (level.value === 0 ? 'muted' : level.value < 0.5 ? 'volumeLow' : 'volume'))
const percent = computed(() => Math.round(level.value * 100))

function onWheel(e: WheelEvent) {
  player.setVolume(level.value + (e.deltaY < 0 ? 0.05 : -0.05))
}
</script>

<template>
  <div v-if="volumeAdjustable && !nativeAudio.available" class="flex items-center gap-1.5" @wheel.prevent="onWheel">
    <button
      class="icon-btn h-8 w-8"
      :aria-label="player.muted ? 'Unmute' : 'Mute'"
      :title="player.muted ? 'Unmute (M)' : 'Mute (M)'"
      @click="player.toggleMute()"
    >
      <Icon :name="icon" class="h-4 w-4" />
    </button>
    <input
      type="range"
      class="scrubber"
      :class="wide ? 'w-28' : 'w-20'"
      min="0"
      max="100"
      step="1"
      :value="percent"
      aria-label="Volume"
      :aria-valuetext="`${percent}%`"
      :title="`Volume ${percent}%`"
      @input="player.setVolume(Number(($event.target as HTMLInputElement).value) / 100)"
    />
  </div>
</template>
