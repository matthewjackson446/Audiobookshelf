<script setup lang="ts">
import { computed } from 'vue'
import { abs } from '@/api/abs'
import { setMini } from '@/lib/desktop'
import { usePlayer } from '@/stores/player'
import Icon from './Icon.vue'
import Scrubber from './Scrubber.vue'

// The Windows app's mini player: the whole (small, always-on-top) window is this.
const player = usePlayer()
const s = computed(() => player.session)
const resume = computed(() => (!s.value ? player.resumeItem : null))
const cover = computed(() => (s.value ? abs.coverUrl(s.value.libraryItem, 200) : resume.value ? abs.coverUrl(resume.value, 200) : null))
const chapter = computed(() => player.currentChapter?.title)
</script>

<template>
  <div class="flex h-full items-center gap-3 bg-ink-900 p-3 select-none" data-testid="mini-player">
    <img v-if="cover" :src="cover" alt="" class="h-[104px] w-[104px] shrink-0 rounded-lg object-cover shadow-lg" />
    <div v-else class="h-[104px] w-[104px] shrink-0 rounded-lg bg-ink-800" />
    <div class="flex min-w-0 flex-1 flex-col gap-1.5">
      <div class="flex items-start gap-2">
        <div class="min-w-0 flex-1">
          <p class="truncate text-sm font-medium">{{ s?.displayTitle ?? resume?.media.metadata.title ?? 'Nothing playing' }}</p>
          <p class="truncate text-xs text-ink-500">{{ chapter ?? s?.displayAuthor ?? (resume ? 'Pick up where you left off' : '') }}</p>
        </div>
        <button class="rounded p-1 text-ink-500 hover:bg-ink-800 hover:text-ink-100" aria-label="Back to the full window" title="Back to the full window" @click="setMini(false)">
          <Icon name="up" class="h-4 w-4" />
        </button>
      </div>
      <Scrubber v-if="s" class="text-[10px]" />
      <div class="flex items-center justify-center gap-4">
        <button class="text-ink-300 hover:text-ink-100 disabled:opacity-30" :disabled="!s" aria-label="Skip back" @click="player.skipBack()"><Icon name="back" class="h-5 w-5" /></button>
        <button
          class="flex h-9 w-9 items-center justify-center rounded-full bg-accent text-ink-950 hover:bg-accent-strong disabled:opacity-30"
          :disabled="!s && !resume"
          :aria-label="player.playing ? 'Pause' : 'Play'"
          @click="s ? player.toggle() : resume && player.play(resume.id)"
        >
          <Icon :name="player.playing ? 'pause' : 'play'" class="h-4 w-4" :class="{ 'ml-0.5': !player.playing }" />
        </button>
        <button class="text-ink-300 hover:text-ink-100 disabled:opacity-30" :disabled="!s" aria-label="Skip forward" @click="player.skipForward()"><Icon name="forward" class="h-5 w-5" /></button>
      </div>
    </div>
  </div>
</template>
