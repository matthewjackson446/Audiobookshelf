<script setup lang="ts">
import { computed } from 'vue'
import { downloadKey, ebookKey, useDownloads } from '@/stores/downloads'
import { formatBytes } from '@/lib/format'
import { canStore } from '@/lib/insecure'
import Icon from './Icon.vue'

// Download / cancel / remove for a book's audio, one podcast episode (episodeId), or a book's ebook (ebook).
const props = defineProps<{ itemId: string; episodeId?: string | null; ebook?: boolean; compact?: boolean }>()
const downloads = useDownloads()
const key = computed(() => (props.ebook ? ebookKey(props.itemId) : downloadKey(props.itemId, props.episodeId)))
const done = computed(() => downloads.index[key.value])
const active = computed(() => downloads.active[key.value])
const percent = computed(() => (active.value?.total ? Math.round((active.value.received / active.value.total) * 100) : 0))
const error = computed(() => downloads.errors[key.value])

async function click() {
  if (active.value) props.ebook ? downloads.cancelEbook(props.itemId) : downloads.cancel(props.itemId, props.episodeId)
  else if (done.value) {
    if (!confirm('Remove this download from this device?')) return
    if (props.ebook) downloads.removeEbook(props.itemId)
    else downloads.remove(props.itemId, props.episodeId)
  } else {
    await (props.ebook ? downloads.downloadEbook(props.itemId) : downloads.download(props.itemId, props.episodeId))
    // Trying again won't help, so say why: the button's label is only a tooltip where it's just an icon.
    if (!canStore && error.value) alert(error.value)
  }
}

const what = computed(() => (props.ebook ? 'ebook ' : ''))
const label = computed(() =>
  active.value
    ? `Downloading ${what.value}${percent.value}% (tap to cancel)`
    : done.value
      ? `Downloaded ${what.value}· ${formatBytes(done.value.bytes)} (tap to remove)`
      : error.value
        ? `Download ${what.value}failed: ${error.value} (tap to try again)`
        : `Download ${what.value}for offline`
)
</script>

<template>
  <button
    :title="label"
    :aria-label="label"
    :class="
      compact
        ? 'relative flex h-9 w-9 shrink-0 items-center justify-center rounded-full transition-colors hover:bg-white/10 hover:text-ink-100'
        : 'flex items-center gap-2 rounded-full border border-ink-700 px-4 py-3 text-sm text-ink-300 hover:border-ink-500 hover:text-ink-100'
    "
    @click.prevent.stop="click"
  >
    <template v-if="active">
      <svg viewBox="0 0 36 36" class="h-4.5 w-4.5 -rotate-90">
        <circle cx="18" cy="18" r="15" fill="none" stroke="currentColor" stroke-width="4" class="text-ink-700" />
        <circle cx="18" cy="18" r="15" fill="none" stroke="currentColor" stroke-width="4" class="text-accent" :stroke-dasharray="`${percent * 0.94} 100`" />
      </svg>
      <span v-if="!compact" class="tabular-nums">{{ percent }}%</span>
    </template>
    <template v-else-if="done">
      <Icon name="check" class="h-4.5 w-4.5 text-accent" />
      <span v-if="!compact">{{ ebook ? 'Ebook downloaded' : 'Downloaded' }}</span>
    </template>
    <template v-else>
      <Icon name="download" class="h-4.5 w-4.5" :class="{ 'text-red-300': error }" />
      <span v-if="!compact">{{ error && !canStore ? 'Download needs https' : error ? 'Download failed · retry' : ebook ? 'Download ebook' : 'Download' }}</span>
    </template>
  </button>
</template>
