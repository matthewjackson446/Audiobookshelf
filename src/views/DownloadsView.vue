<script setup lang="ts">
import { computed, onBeforeUnmount, reactive, watch } from 'vue'
import { formatBytes, formatDuration } from '@/lib/format'
import { canStore } from '@/lib/insecure'
import { online } from '@/lib/network'
import { useDownloads } from '@/stores/downloads'
import { usePendingProgress } from '@/stores/pendingProgress'
import { usePlayer } from '@/stores/player'
import type { Download } from '@/stores/downloads'
import Icon from '@/components/Icon.vue'

const downloads = useDownloads()
const pending = usePendingProgress()
const player = usePlayer()

// Covers come from Cache Storage so they show offline too.
const covers = reactive<Record<string, string>>({})
watch(
  () => downloads.list.map((d) => d.key),
  async (keys) => {
    for (const key of keys) if (!covers[key]) covers[key] = (await downloads.fileObjectUrl(key, 'cover')) ?? ''
  },
  { immediate: true }
)
onBeforeUnmount(() => Object.values(covers).forEach((u) => u && URL.revokeObjectURL(u)))
downloads.refreshUsage()
const waiting = computed(() => Object.keys(pending.pending).length)

function progress(itemId: string, episodeId: string | null, duration: number) {
  const p = pending.latest(itemId, episodeId)
  if (p?.isFinished) return 'Finished'
  const at = p?.currentTime ?? 0
  return at > 0 ? `${formatDuration(Math.max(0, duration - at))} left` : formatDuration(duration)
}

function reading(itemId: string) {
  const pct = Math.round((pending.latestReading(itemId)?.progress ?? 0) * 100)
  return pct >= 100 ? 'Finished' : pct > 0 ? `${pct}% read` : 'Not started'
}

async function remove(d: Download) {
  if (!confirm(`Remove the download of "${d.title}"? Your progress is kept.`)) return
  if (d.kind === 'ebook') await downloads.removeEbook(d.itemId)
  else await downloads.remove(d.itemId, d.episodeId)
}

const isPlaying = (itemId: string, episodeId: string | null) =>
  player.session?.libraryItemId === itemId && (player.session?.episodeId ?? null) === episodeId && player.playing
</script>

<template>
  <div class="space-y-6 px-4 pt-4 pb-8 md:px-8 md:pt-2">
    <header class="space-y-2">
      <h1 class="text-2xl font-extrabold tracking-tight md:text-[26px]">Downloads</h1>
      <p class="text-sm text-ink-500">
        Saved on this device, so they play (or read) without a connection. Progress syncs when you're back online.
        <template v-if="downloads.usage"> · {{ formatBytes(downloads.usage.used) }} used of {{ formatBytes(downloads.usage.quota) }} available</template>
      </p>
      <p v-if="!canStore" class="text-sm text-accent" data-testid="needs-https">
        This address starts with http://, so Talevault can't open without a connection. To listen or read offline, use an https:// address.
      </p>
      <p v-if="waiting" class="text-sm text-accent">
        {{ waiting }} offline progress {{ waiting === 1 ? 'update' : 'updates' }} waiting to sync{{ online ? '…' : ' when you reconnect.' }}
      </p>
    </header>

    <ul v-if="Object.keys(downloads.active).length" class="space-y-2">
      <li v-for="(a, key) in downloads.active" :key="key" class="flex items-center gap-3 rounded-lg bg-ink-900 p-3 text-sm">
        <span class="flex-1 truncate">Downloading… {{ formatBytes(a.received) }}<template v-if="a.total"> of {{ formatBytes(a.total) }}</template></span>
        <div class="h-1.5 w-32 overflow-hidden rounded-full bg-ink-800"><div class="h-full bg-accent" :style="{ width: a.total ? `${(a.received / a.total) * 100}%` : '0%' }" /></div>
        <button class="text-ink-500 hover:text-ink-100" @click="a.controller.abort()">Cancel</button>
      </li>
    </ul>

    <div v-if="!downloads.list.length" class="rounded-xl border border-dashed border-ink-700 p-10 text-center text-ink-500">
      <Icon name="download" class="mx-auto mb-3 h-8 w-8" />
      Nothing downloaded yet. Use the download button on a book, ebook or episode to keep it on this device.
    </div>
    <ul v-else class="divide-y divide-ink-800/70" data-testid="downloads">
      <li v-for="d in downloads.list" :key="d.key" class="flex items-center gap-3 p-3">
        <RouterLink v-if="d.kind === 'ebook'" :to="{ name: 'reader', params: { id: d.itemId } }" class="group relative h-14 w-14 shrink-0 overflow-hidden rounded-md bg-ink-800" :aria-label="`Read ${d.title}`">
          <img v-if="covers[d.key]" :src="covers[d.key]" alt="" class="h-full w-full object-cover" />
          <span class="absolute inset-0 flex items-center justify-center bg-black/40 opacity-100 sm:opacity-0 sm:group-hover:opacity-100">
            <Icon name="read" class="h-6 w-6 text-white" />
          </span>
        </RouterLink>
        <button v-else class="group relative h-14 w-14 shrink-0 overflow-hidden rounded-md bg-ink-800" :aria-label="`Play ${d.title}`" @click="isPlaying(d.itemId, d.episodeId) ? player.toggle() : player.play(d.itemId, d.episodeId)">
          <img v-if="covers[d.key]" :src="covers[d.key]" alt="" class="h-full w-full object-cover" />
          <span class="absolute inset-0 flex items-center justify-center bg-black/40 opacity-100 sm:opacity-0 sm:group-hover:opacity-100">
            <Icon :name="isPlaying(d.itemId, d.episodeId) ? 'pause' : 'play'" class="h-6 w-6 text-white" />
          </span>
        </button>
        <div class="min-w-0 flex-1">
          <RouterLink :to="{ name: 'item', params: { id: d.itemId } }" class="block truncate font-medium hover:text-accent">{{ d.title }}</RouterLink>
          <p class="truncate text-sm text-ink-500">{{ d.author }}</p>
          <p class="text-xs text-ink-500">
            <template v-if="d.kind === 'ebook'">{{ d.ebookFormat?.toUpperCase() }} · {{ reading(d.itemId) }}</template>
            <template v-else>{{ progress(d.itemId, d.episodeId, d.duration) }}</template>
            · {{ formatBytes(d.bytes) }}
          </p>
        </div>
        <button class="rounded-full p-2 text-ink-500 hover:bg-ink-800 hover:text-red-300" :aria-label="`Remove download of ${d.title}${d.kind === 'ebook' ? ' (ebook)' : ''}`" @click="remove(d)">
          <Icon name="close" class="h-5 w-5" />
        </button>
      </li>
    </ul>
  </div>
</template>
