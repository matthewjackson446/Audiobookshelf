<script setup lang="ts">
import { computed } from 'vue'
import { abs } from '@/api/abs'
import { dragWindow, hideWindow, setMini } from '@/lib/native'
import { usePlayer } from '@/stores/player'
import { useSettings } from '@/stores/settings'
import Icon from './Icon.vue'
import Scrubber from './Scrubber.vue'
import SkipIcon from './SkipIcon.vue'
import VolumeControl from './VolumeControl.vue'

// The Windows app's mini player: the whole small, borderless, always-on-top window is this.
// Drag anywhere that isn't a control to move it.
const player = usePlayer()
const { settings } = useSettings()
const s = computed(() => player.session)
const resume = computed(() => (!s.value ? player.resumeItem : null))
const cover = computed(() => (s.value ? abs.coverUrl(s.value.libraryItem, 200) : resume.value ? abs.coverUrl(resume.value, 200) : null))
const title = computed(() => s.value?.displayTitle ?? resume.value?.media.metadata.title ?? 'Nothing playing')
const subtitle = computed(() => player.currentChapter?.title ?? s.value?.displayAuthor ?? (resume.value ? 'Pick up where you left off' : ''))

function onMouseDown(e: MouseEvent) {
  if (e.button !== 0 || (e.target as HTMLElement).closest('button, input, a')) return
  e.preventDefault()
  dragWindow()
}
</script>

<template>
  <div class="relative flex h-full cursor-default items-center gap-3 overflow-hidden bg-ink-900 p-3 select-none" data-testid="mini-player" @mousedown="onMouseDown">
    <!-- The cover, blurred, as a soft backdrop. -->
    <img v-if="cover" :src="cover" alt="" class="pointer-events-none absolute inset-0 h-full w-full scale-125 object-cover opacity-20 blur-2xl" />
    <img v-if="cover" :src="cover" alt="" class="relative aspect-square h-full shrink-0 rounded-lg object-cover shadow-lg" />
    <div v-else class="relative aspect-square h-full shrink-0 rounded-lg bg-ink-800" />

    <div class="relative flex h-full min-w-0 flex-1 flex-col justify-between">
      <div class="flex items-start gap-1">
        <div class="min-w-0 flex-1 pt-0.5">
          <p class="truncate text-sm leading-tight font-medium" :title="title">{{ title }}</p>
          <p class="truncate text-xs text-ink-500" :title="subtitle">{{ subtitle }}</p>
        </div>
        <button class="-mt-1 rounded-md p-1 text-ink-500 hover:bg-ink-700 hover:text-ink-100" aria-label="Back to the full window" title="Back to the full window" @click="setMini(false)">
          <Icon name="expand" class="h-4 w-4" />
        </button>
        <button class="-mt-1 -mr-1 rounded-md p-1 text-ink-500 hover:bg-ink-700 hover:text-ink-100" aria-label="Hide to tray" title="Hide to tray (keeps playing)" @click="hideWindow()">
          <Icon name="close" class="h-4 w-4" />
        </button>
      </div>

      <Scrubber v-if="s" compact />

      <div class="flex items-center">
        <div class="flex flex-1 items-center gap-3">
          <button class="text-ink-300 hover:text-ink-100 disabled:opacity-30" :disabled="!s" aria-label="Skip back" title="Skip back" @click="player.skipBack()">
            <SkipIcon :seconds="settings.skipBack" class="h-5.5 w-5.5" />
          </button>
          <button
            class="flex h-8 w-8 items-center justify-center rounded-full bg-accent text-ink-950 hover:bg-accent-strong disabled:opacity-30"
            :disabled="!s && !resume"
            :aria-label="player.playing ? 'Pause' : 'Play'"
            @click="s ? player.toggle() : resume && player.play(resume.id)"
          >
            <Icon :name="player.playing ? 'pause' : 'play'" class="h-4 w-4" :class="{ 'ml-0.5': !player.playing }" />
          </button>
          <button class="text-ink-300 hover:text-ink-100 disabled:opacity-30" :disabled="!s" aria-label="Skip forward" title="Skip forward" @click="player.skipForward()">
            <SkipIcon :seconds="settings.skipForward" forward class="h-5.5 w-5.5" />
          </button>
        </div>
        <VolumeControl />
      </div>
    </div>
  </div>
</template>
