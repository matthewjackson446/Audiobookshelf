<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { admin, type LogLine } from '@/api/admin'
import Icon from '@/components/Icon.vue'
import { useLive } from '@/stores/live'

// The server's log: today's lines, then new ones as they're written, filtered by level and text.
const live = useLive()
const lines = ref<LogLine[]>([])
const loading = ref(true)
const error = ref<string | null>(null)
const level = ref(2)
const search = ref('')
const follow = ref(true)
const box = ref<HTMLElement | null>(null)
let stopWatching: (() => void) | null = null

const MAX_LINES = 10000
const LEVELS = [
  [1, 'Debug'],
  [2, 'Info'],
  [3, 'Warnings'],
  [4, 'Errors']
] as const

const shown = computed(() => {
  const q = search.value.trim().toLowerCase()
  return lines.value.filter((l) => l.level >= level.value && (!q || l.message.toLowerCase().includes(q) || l.source.toLowerCase().includes(q)))
})

onMounted(async () => {
  try {
    lines.value = await admin.todaysLog()
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e)
  } finally {
    loading.value = false
  }
  // Debug and up, so changing the filter shows lines already received.
  stopWatching = live.watchLogs(1, (l) => {
    lines.value.push(l)
    if (lines.value.length > MAX_LINES) lines.value.splice(0, lines.value.length - MAX_LINES)
  })
  scrollToEnd()
})
onBeforeUnmount(() => stopWatching?.())

watch(() => shown.value.length, scrollToEnd)

async function scrollToEnd() {
  if (!follow.value) return
  await nextTick()
  box.value?.scrollTo({ top: box.value.scrollHeight })
}

/** Following stops when scrolled up to read, and starts again at the bottom. */
function onScroll() {
  const el = box.value
  if (el) follow.value = el.scrollHeight - el.scrollTop - el.clientHeight < 24
}

function time(l: LogLine) {
  return l.timestamp.split(' ')[1]?.slice(0, 8) ?? l.timestamp
}

const LEVEL_STYLE: Record<string, string> = {
  TRACE: 'text-ink-500',
  DEBUG: 'text-ink-500',
  INFO: 'text-sky-300',
  WARN: 'text-amber-300',
  ERROR: 'text-red-300',
  FATAL: 'text-red-400 font-semibold',
  NOTE: 'text-emerald-300'
}

function downloadShown() {
  const text = shown.value.map((l) => `${l.timestamp} ${l.levelName} [${l.source}] ${l.message}`).join('\n')
  const url = URL.createObjectURL(new Blob([text + '\n'], { type: 'text/plain' }))
  const a = Object.assign(document.createElement('a'), { href: url, download: `talevault-server-log-${new Date().toISOString().slice(0, 10)}.txt` })
  document.body.append(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 60_000)
}
</script>

<template>
  <section class="space-y-4" aria-labelledby="logs-h">
    <div class="flex flex-wrap items-center justify-between gap-3">
      <h2 id="logs-h" class="text-xl font-semibold">Logs</h2>
      <div class="flex flex-wrap items-center gap-2">
        <input v-model="search" type="search" class="input-field w-44" placeholder="Filter" aria-label="Filter the log" />
        <select v-model.number="level" class="input-field w-auto" aria-label="Lowest level shown">
          <option v-for="[v, l] in LEVELS" :key="v" :value="v">{{ l }}</option>
        </select>
        <button class="btn-quiet h-9 px-3" :disabled="!shown.length" @click="downloadShown"><Icon name="download" class="h-3.5 w-3.5" />Download</button>
      </div>
    </div>
    <p class="text-sm text-ink-500">
      Today’s log, with new lines as the server writes them<template v-if="!live.connected"> (live lines resume when reconnected)</template>. How much it writes is
      the log level under <RouterLink :to="{ name: 'admin-server' }" class="text-accent hover:underline">Server</RouterLink>.
    </p>
    <p v-if="error" class="text-red-300" role="alert">{{ error }}</p>
    <p v-if="loading" class="text-ink-500">Loading…</p>
    <div v-else class="relative">
      <div
        ref="box"
        class="h-[min(36rem,calc(100dvh-20rem))] min-h-64 overflow-y-auto rounded-xl bg-ink-900 p-3 font-mono text-[11px] leading-relaxed"
        data-testid="log-lines"
        @scroll.passive="onScroll"
      >
        <p v-if="!shown.length" class="p-2 font-sans text-sm text-ink-500">{{ lines.length ? 'No lines match.' : 'Nothing logged today yet.' }}</p>
        <div v-for="(l, i) in shown" :key="i" class="flex gap-2 break-all whitespace-pre-wrap" data-testid="log-line">
          <span class="shrink-0 text-ink-500">{{ time(l) }}</span>
          <span class="w-11 shrink-0" :class="LEVEL_STYLE[l.levelName] ?? 'text-ink-300'">{{ l.levelName }}</span>
          <span class="min-w-0 text-ink-100">{{ l.message }}</span>
        </div>
      </div>
      <button v-if="!follow" class="btn-quiet absolute right-4 bottom-3 bg-ink-900" @click="(follow = true), scrollToEnd()"><Icon name="down" class="h-3.5 w-3.5" />Latest</button>
    </div>
  </section>
</template>
