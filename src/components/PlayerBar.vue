<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted } from 'vue'
import { abs } from '@/api/abs'
import { formatDuration, formatTime } from '@/lib/format'
import { useAuth } from '@/stores/auth'
import { usePlayer } from '@/stores/player'
import { useSettings } from '@/stores/settings'
import Icon from './Icon.vue'
import Scrubber from './Scrubber.vue'
import SleepMenu from './SleepMenu.vue'
import VolumeControl from './VolumeControl.vue'

const player = usePlayer()
const auth = useAuth()
const { settings } = useSettings()
const RATES = [0.75, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5]

const s = computed(() => player.session)
const cover = computed(() => (s.value ? abs.coverUrl(s.value.libraryItem, 200) : null))
const progress = computed(() => (player.duration ? player.currentTime / player.duration : 0))

const resume = computed(() => (!s.value ? player.resumeItem : null))
const resumeCover = computed(() => (resume.value ? abs.coverUrl(resume.value, 200) : null))
const resumeLeft = computed(() => {
  const p = resume.value && auth.progressFor(resume.value.id)
  return p ? formatDuration(p.duration - p.currentTime) : ''
})

function nextRate() {
  player.setRate(RATES[(RATES.indexOf(player.rate) + 1) % RATES.length])
}

function onKey(e: KeyboardEvent) {
  const target = e.target as HTMLElement
  // Leave keys to fields you type in; sliders (volume, position) still get the shortcuts.
  const typing = ['TEXTAREA', 'SELECT'].includes(target.tagName) || (target.tagName === 'INPUT' && (target as HTMLInputElement).type !== 'range') || target.isContentEditable
  if (!player.session || typing) return
  // On a slider the arrow keys move the slider itself.
  if (target.tagName === 'INPUT' && e.code.startsWith('Arrow')) return
  if (e.code === 'Space') {
    e.preventDefault()
    player.toggle()
  } else if (e.code === 'ArrowLeft') player.skipBack()
  else if (e.code === 'ArrowRight') player.skipForward()
  else if (e.code === 'KeyM' && !e.ctrlKey && !e.metaKey && !e.altKey) player.toggleMute()
}
onMounted(() => window.addEventListener('keydown', onKey))
onBeforeUnmount(() => window.removeEventListener('keydown', onKey))
</script>

<template>
  <!-- Now playing -->
  <div v-if="s" class="relative border-t border-ink-800 bg-ink-900/95 backdrop-blur">
    <div v-if="player.upNext" class="flex items-center gap-3 border-b border-ink-800 px-4 py-2 text-sm">
      <span class="text-ink-500">Finished. Up next in the series:</span>
      <span class="min-w-0 flex-1 truncate font-medium">{{ player.upNext.media.metadata.title }}</span>
      <button class="rounded-full bg-accent px-3 py-1 text-xs font-medium text-ink-950 hover:bg-accent-strong" @click="player.playUpNext()">Play</button>
      <button class="text-ink-500 hover:text-ink-100" aria-label="Dismiss" @click="player.upNext = null"><Icon name="close" class="h-4 w-4" /></button>
    </div>
    <!-- Phones: compact bar, tap to open the full player -->
    <div class="absolute inset-x-0 top-0 h-0.5 bg-ink-800 md:hidden"><div class="h-full bg-accent" :style="{ width: `${progress * 100}%` }" /></div>
    <div class="flex items-center gap-3 px-3 py-2 md:hidden">
      <button class="flex min-w-0 flex-1 items-center gap-3 text-left" aria-label="Open player" @click="player.expanded = true">
        <img v-if="cover" :src="cover" class="h-11 w-11 shrink-0 rounded object-cover" alt="" />
        <div class="min-w-0">
          <p class="truncate text-sm font-medium">{{ s.displayTitle }}</p>
          <p class="truncate text-xs text-ink-500">{{ player.currentChapter?.title ?? s.displayAuthor }}</p>
        </div>
      </button>
      <button class="p-2" :aria-label="`Back ${settings.skipBack} seconds`" @click="player.skipBack()"><Icon name="back" class="h-6 w-6 text-ink-300" /></button>
      <button class="p-1" :aria-label="player.playing ? 'Pause' : 'Play'" @click="player.toggle()">
        <Icon :name="player.loading ? 'spinner' : player.playing ? 'pause' : 'play'" class="h-8 w-8" />
      </button>
    </div>

    <!-- Desktop -->
    <div class="mx-auto hidden max-w-6xl items-center gap-4 px-4 py-3 md:flex">
      <button class="flex w-72 min-w-0 items-center gap-3 text-left" aria-label="Open player" @click="player.expanded = true">
        <img v-if="cover" :src="cover" class="h-12 w-12 shrink-0 rounded object-cover" alt="" />
        <div class="min-w-0">
          <p class="truncate text-sm font-medium hover:text-accent">
            {{ s.displayTitle }}
            <span v-if="player.fromDownload" class="ml-1 rounded bg-ink-700 px-1 py-0.5 align-middle text-[10px] font-normal text-accent">{{ player.isLocalSession ? 'Offline' : 'Downloaded' }}</span>
          </p>
          <p class="truncate text-xs text-ink-500">{{ player.currentChapter?.title ?? s.displayAuthor }}</p>
        </div>
      </button>
      <div class="flex flex-1 flex-col gap-1">
        <div class="flex items-center justify-center gap-5">
          <button class="ctrl" aria-label="Previous chapter" @click="player.prevChapter()"><Icon name="prev" class="h-4 w-4" /></button>
          <button class="ctrl" :aria-label="`Back ${settings.skipBack} seconds`" @click="player.skipBack()"><Icon name="back" class="h-5 w-5" /><span class="text-[10px]">{{ settings.skipBack }}</span></button>
          <button class="flex h-10 w-10 items-center justify-center rounded-full bg-ink-100 text-ink-950 hover:bg-white" :aria-label="player.playing ? 'Pause' : 'Play'" @click="player.toggle()">
            <Icon :name="player.loading ? 'spinner' : player.playing ? 'pause' : 'play'" class="h-5 w-5" :class="{ 'ml-0.5': !player.playing && !player.loading }" />
          </button>
          <button class="ctrl" :aria-label="`Forward ${settings.skipForward} seconds`" @click="player.skipForward()"><span class="text-[10px]">{{ settings.skipForward }}</span><Icon name="forward" class="h-5 w-5" /></button>
          <button class="ctrl" aria-label="Next chapter" @click="player.nextChapter()"><Icon name="next" class="h-4 w-4" /></button>
        </div>
        <Scrubber />
      </div>
      <div class="flex w-72 items-center justify-end gap-2">
        <span class="hidden text-xs text-ink-500 tabular-nums lg:inline">{{ formatTime(player.duration - player.currentTime) }} left</span>
        <VolumeControl />
        <button class="rounded-md bg-ink-800 px-2 py-1 text-xs font-medium tabular-nums hover:bg-ink-700" aria-label="Playback speed" @click="nextRate">{{ player.rate }}×</button>
        <SleepMenu />
        <button class="rounded-md p-1 text-ink-300 hover:bg-ink-700" aria-label="Add bookmark" title="Add bookmark" @click="player.addBookmark()">
          <Icon name="bookmark" class="h-4 w-4" />
        </button>
        <button class="rounded-md p-1 text-ink-300 hover:bg-ink-700" aria-label="Open player" title="Open player" @click="player.expanded = true">
          <Icon name="up" class="h-5 w-5" />
        </button>
        <button class="rounded-md p-1 text-ink-500 hover:bg-ink-700 hover:text-ink-100" aria-label="Close player" @click="player.stop()">
          <Icon name="close" class="h-5 w-5" />
        </button>
      </div>
    </div>
    <p v-if="player.error" class="px-4 pb-2 text-xs text-red-400">{{ player.error }}</p>
  </div>

  <!-- Nothing playing: offer to resume the last book -->
  <div v-else-if="resume" class="border-t border-ink-800 bg-ink-900/95 backdrop-blur">
    <div class="mx-auto flex max-w-6xl items-center gap-3 px-3 py-2 md:px-4">
      <img v-if="resumeCover" :src="resumeCover" class="h-11 w-11 shrink-0 rounded object-cover" alt="" />
      <div class="min-w-0 flex-1">
        <p class="text-xs text-ink-500">Pick up where you left off</p>
        <p class="truncate text-sm font-medium">{{ resume.media.metadata.title }}<span v-if="resumeLeft" class="font-normal text-ink-500"> · {{ resumeLeft }} left</span></p>
      </div>
      <button class="flex items-center gap-2 rounded-full bg-accent px-4 py-2 text-sm font-medium text-ink-950 hover:bg-accent-strong" @click="player.play(resume.id)">
        <Icon name="play" class="h-4 w-4" /> Resume
      </button>
      <button class="p-1 text-ink-500 hover:text-ink-100" aria-label="Dismiss" @click="player.dismissResume()"><Icon name="close" class="h-5 w-5" /></button>
    </div>
  </div>
</template>

<style scoped>
@reference '../styles.css';
.ctrl {
  @apply flex items-center gap-0.5 text-ink-300 hover:text-ink-100;
}
</style>
