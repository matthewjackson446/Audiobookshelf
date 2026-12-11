<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted } from 'vue'
import { abs } from '@/api/abs'
import { formatDuration, formatTime } from '@/lib/format'
import { useAuth } from '@/stores/auth'
import { usePlayer } from '@/stores/player'
import { useSettings } from '@/stores/settings'
import DownloadButton from './DownloadButton.vue'
import Icon from './Icon.vue'
import Scrubber from './Scrubber.vue'
import SkipIcon from './SkipIcon.vue'
import SleepMenu from './SleepMenu.vue'
import VolumeControl from './VolumeControl.vue'

const player = usePlayer()
const auth = useAuth()
const { settings } = useSettings()
const RATES = [0.75, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5]

const s = computed(() => player.session)
const cover = computed(() => (s.value ? abs.coverUrl(s.value.libraryItem, 200) : null))
const progress = computed(() => (player.duration ? player.currentTime / player.duration : 0))

// Time left in the current chapter (or the book), at the current speed.
const chapterLeft = computed(() => {
  const end = player.currentChapter?.end ?? player.duration
  return formatTime((end - player.currentTime) / player.rate)
})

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
  <footer v-if="s" class="relative border-t border-ink-800 bg-[#111113]">
    <div v-if="player.upNext" class="flex items-center gap-3 border-b border-ink-800 px-4 py-2 text-sm">
      <span class="text-ink-500">Finished. Up next in the series:</span>
      <span class="min-w-0 flex-1 truncate font-medium">{{ player.upNext.media.metadata.title }}</span>
      <DownloadButton :item-id="player.upNext.id" compact class="text-ink-400" />
      <button class="rounded-full bg-accent px-3 py-1 text-xs font-semibold text-ink-950 hover:bg-accent-strong" @click="player.playUpNext()">Play</button>
      <button class="icon-btn h-7 w-7" aria-label="Dismiss" @click="player.upNext = null"><Icon name="close" class="h-4 w-4" /></button>
    </div>

    <!-- Phones: compact bar above the tabs; tap to open the full player -->
    <div class="h-0.5 bg-white/10 md:hidden"><div class="h-full bg-accent" :style="{ width: `${progress * 100}%` }" /></div>
    <div class="flex items-center gap-3 py-2 pr-2 pl-3 md:hidden">
      <button class="flex min-w-0 flex-1 items-center gap-3 text-left" aria-label="Open player" @click="player.expanded = true">
        <img v-if="cover" :src="cover" class="h-10.5 w-10.5 shrink-0 rounded object-cover" alt="" />
        <div class="min-w-0">
          <p class="truncate text-[13px] font-semibold">{{ s.displayTitle }}</p>
          <p class="truncate text-xs text-ink-500">{{ player.currentChapter?.title ?? s.displayAuthor }} · {{ chapterLeft }} left</p>
        </div>
      </button>
      <button class="icon-btn h-10 w-10" :aria-label="`Back ${settings.skipBack} seconds`" @click="player.skipBack()">
        <SkipIcon :seconds="settings.skipBack" class="h-6.5 w-6.5" />
      </button>
      <button class="icon-btn h-10 w-10 text-ink-100" :aria-label="player.playing ? 'Pause' : 'Play'" @click="player.toggle()">
        <Icon :name="player.loading ? 'spinner' : player.playing ? 'pause' : 'play'" class="h-7 w-7" />
      </button>
    </div>

    <!-- Desktop -->
    <div class="hidden h-20 items-center gap-6 px-4 md:flex">
      <div class="flex w-72 min-w-0 items-center gap-3 lg:w-80">
        <button class="flex min-w-0 flex-1 items-center gap-3 text-left" aria-label="Open player" @click="player.expanded = true">
          <img v-if="cover" :src="cover" class="h-13 w-13 shrink-0 rounded object-cover" alt="" />
          <div class="min-w-0">
            <p class="truncate text-[13px] font-semibold hover:underline">{{ s.displayTitle }}</p>
            <p class="truncate text-xs text-ink-500">
              <span v-if="player.fromDownload" class="mr-1 text-accent">{{ player.isLocalSession ? 'Offline ·' : 'Downloaded ·' }}</span>{{ player.currentChapter?.title ?? s.displayAuthor }}
            </p>
          </div>
        </button>
        <button v-if="!s.episodeId" class="icon-btn h-8 w-8" aria-label="Add bookmark" title="Add bookmark" @click="player.addBookmark()">
          <Icon name="bookmarkPlus" class="h-4 w-4" />
        </button>
      </div>

      <div class="flex min-w-0 flex-1 flex-col items-center gap-1">
        <div class="flex items-center gap-2.5">
          <button class="icon-btn h-8 w-8" aria-label="Previous chapter" title="Previous chapter" @click="player.prevChapter()"><Icon name="prev" class="h-4 w-4" /></button>
          <button class="icon-btn h-8 w-8" :aria-label="`Back ${settings.skipBack} seconds`" :title="`Back ${settings.skipBack} seconds`" @click="player.skipBack()">
            <SkipIcon :seconds="settings.skipBack" class="h-5.5 w-5.5" />
          </button>
          <button class="mx-1 flex h-9 w-9 items-center justify-center rounded-full bg-ink-100 text-ink-950 transition-transform hover:scale-105" :aria-label="player.playing ? 'Pause' : 'Play'" @click="player.toggle()">
            <Icon :name="player.loading ? 'spinner' : player.playing ? 'pause' : 'play'" class="h-4.5 w-4.5" :class="{ 'ml-0.5': !player.playing && !player.loading }" />
          </button>
          <button class="icon-btn h-8 w-8" :aria-label="`Forward ${settings.skipForward} seconds`" :title="`Forward ${settings.skipForward} seconds`" @click="player.skipForward()">
            <SkipIcon :seconds="settings.skipForward" forward class="h-5.5 w-5.5" />
          </button>
          <button class="icon-btn h-8 w-8" aria-label="Next chapter" title="Next chapter" @click="player.nextChapter()"><Icon name="next" class="h-4 w-4" /></button>
        </div>
        <Scrubber compact class="w-full max-w-2xl" />
      </div>

      <div class="flex w-72 items-center justify-end gap-1 lg:w-80">
        <button class="rounded border border-ink-750 px-2 py-0.5 text-xs font-semibold tabular-nums hover:border-ink-500" aria-label="Playback speed" title="Playback speed" @click="nextRate">{{ player.rate }}×</button>
        <SleepMenu />
        <button class="icon-btn h-8 w-8" aria-label="Chapters and queue" title="Chapters and queue" @click="player.expanded = true"><Icon name="chapters" class="h-4 w-4" /></button>
        <VolumeControl />
        <button class="icon-btn h-8 w-8" aria-label="Open player" title="Open player" @click="player.expanded = true"><Icon name="expand" class="h-4 w-4" /></button>
        <button class="icon-btn h-8 w-8 text-ink-500" aria-label="Close player" title="Stop and close" @click="player.stop()"><Icon name="close" class="h-4 w-4" /></button>
      </div>
    </div>
    <p v-if="player.error" class="px-4 pb-2 text-xs text-red-400">{{ player.error }}</p>
  </footer>

  <!-- Nothing playing: offer to resume the last book -->
  <div v-else-if="resume" class="border-t border-ink-800 bg-[#111113]">
    <div class="flex items-center gap-3 px-3 py-2 md:px-4">
      <img v-if="resumeCover" :src="resumeCover" class="h-10.5 w-10.5 shrink-0 rounded object-cover" alt="" />
      <div class="min-w-0 flex-1">
        <p class="text-[11px] text-ink-500">Pick up where you left off</p>
        <p class="truncate text-[13px] font-semibold">{{ resume.media.metadata.title }}<span v-if="resumeLeft" class="font-normal text-ink-500"> · {{ resumeLeft }} left</span></p>
      </div>
      <button class="btn-primary h-9 px-4" @click="player.play(resume.id)"><Icon name="play" class="h-4 w-4" /> Resume</button>
      <button class="icon-btn" aria-label="Dismiss" @click="player.dismissResume()"><Icon name="close" class="h-4 w-4" /></button>
    </div>
  </div>
</template>
