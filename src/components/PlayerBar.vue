<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { abs } from '@/api/abs'
import { formatTime } from '@/lib/format'
import { usePlayer } from '@/stores/player'

const player = usePlayer()
const rates = [0.75, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5]
const scrubbing = ref<number | null>(null)

const s = computed(() => player.session)
const cover = computed(() => (s.value ? abs.coverUrl(s.value.libraryItem, 200) : null))
const shown = computed(() => scrubbing.value ?? player.currentTime)

// The bar shows the current chapter when there is one, otherwise the whole book.
const range = computed(() => {
  const ch = player.currentChapter
  return ch ? { start: ch.start, end: ch.end } : { start: 0, end: player.duration }
})

function onScrub(e: Event) {
  scrubbing.value = Number((e.target as HTMLInputElement).value)
}
function onScrubEnd() {
  if (scrubbing.value !== null) player.seek(scrubbing.value)
  scrubbing.value = null
}
function nextRate() {
  const i = rates.indexOf(player.rate)
  player.setRate(rates[(i + 1) % rates.length])
}

function onKey(e: KeyboardEvent) {
  const target = e.target as HTMLElement
  if (!player.session || ['INPUT', 'TEXTAREA'].includes(target.tagName)) return
  if (e.code === 'Space') {
    e.preventDefault()
    player.toggle()
  } else if (e.code === 'ArrowLeft') player.jump(-10)
  else if (e.code === 'ArrowRight') player.jump(30)
}
onMounted(() => window.addEventListener('keydown', onKey))
onBeforeUnmount(() => window.removeEventListener('keydown', onKey))
</script>

<template>
  <div v-if="s" class="border-t border-ink-800 bg-ink-900/95 px-4 py-3 backdrop-blur">
    <div class="mx-auto flex max-w-6xl items-center gap-4">
      <RouterLink :to="{ name: 'item', params: { id: s.libraryItemId } }" class="flex min-w-0 flex-1 items-center gap-3 md:w-72 md:flex-none">
        <img v-if="cover" :src="cover" class="h-12 w-12 shrink-0 rounded object-cover" alt="" />
        <div class="min-w-0">
          <p class="truncate text-sm font-medium">{{ s.displayTitle }}</p>
          <p class="truncate text-xs text-ink-500">{{ player.currentChapter?.title ?? s.displayAuthor }}</p>
        </div>
      </RouterLink>

      <div class="hidden flex-1 flex-col gap-1 md:flex">
        <div class="flex items-center justify-center gap-5">
          <button class="ctrl" aria-label="Back 10 seconds" @click="player.jump(-10)">
            <svg viewBox="0 0 24 24" class="h-5 w-5 fill-none stroke-current stroke-2"><path d="M3 12a9 9 0 1 0 3-6.7L3 8M3 3v5h5" /></svg>
            <span class="text-[10px]">10</span>
          </button>
          <button class="flex h-10 w-10 items-center justify-center rounded-full bg-ink-100 text-ink-950 hover:bg-white" :aria-label="player.playing ? 'Pause' : 'Play'" @click="player.toggle()">
            <svg v-if="player.loading" viewBox="0 0 24 24" class="h-5 w-5 animate-spin fill-none stroke-current stroke-2"><path d="M12 3a9 9 0 1 0 9 9" /></svg>
            <svg v-else-if="player.playing" viewBox="0 0 24 24" class="h-5 w-5 fill-current"><path d="M6 5h4v14H6zM14 5h4v14h-4z" /></svg>
            <svg v-else viewBox="0 0 24 24" class="ml-0.5 h-5 w-5 fill-current"><path d="M7 4.5v15l13-7.5z" /></svg>
          </button>
          <button class="ctrl" aria-label="Forward 30 seconds" @click="player.jump(30)">
            <span class="text-[10px]">30</span>
            <svg viewBox="0 0 24 24" class="h-5 w-5 fill-none stroke-current stroke-2"><path d="M21 12a9 9 0 1 1-3-6.7L21 8M21 3v5h-5" /></svg>
          </button>
        </div>
        <div class="flex items-center gap-3 text-xs text-ink-500 tabular-nums">
          <span class="w-14 text-right">{{ formatTime(shown - range.start) }}</span>
          <input
            type="range"
            class="scrubber"
            :min="range.start"
            :max="range.end"
            step="1"
            :value="shown"
            aria-label="Position"
            @input="onScrub"
            @change="onScrubEnd"
          />
          <span class="w-14">-{{ formatTime(range.end - shown) }}</span>
        </div>
      </div>

      <div class="flex items-center gap-3 md:w-72 md:justify-end">
        <button class="md:hidden" :aria-label="player.playing ? 'Pause' : 'Play'" @click="player.toggle()">
          <svg v-if="player.playing" viewBox="0 0 24 24" class="h-7 w-7 fill-current"><path d="M6 5h4v14H6zM14 5h4v14h-4z" /></svg>
          <svg v-else viewBox="0 0 24 24" class="h-7 w-7 fill-current"><path d="M7 4.5v15l13-7.5z" /></svg>
        </button>
        <span class="hidden text-xs text-ink-500 tabular-nums lg:inline">{{ formatTime(player.duration - shown) }} left</span>
        <button class="rounded-md bg-ink-800 px-2 py-1 text-xs font-medium tabular-nums hover:bg-ink-700" aria-label="Playback speed" @click="nextRate">{{ player.rate }}×</button>
        <button class="text-ink-500 hover:text-ink-100" aria-label="Close player" @click="player.stop()">
          <svg viewBox="0 0 24 24" class="h-5 w-5 fill-none stroke-current stroke-2"><path d="M6 6l12 12M18 6 6 18" /></svg>
        </button>
      </div>
    </div>
    <p v-if="player.error" class="mx-auto mt-2 max-w-6xl text-xs text-red-400">{{ player.error }}</p>
  </div>
</template>

<style scoped>
@reference '../styles.css';
.ctrl {
  @apply flex items-center gap-0.5 text-ink-300 hover:text-ink-100;
}
</style>
