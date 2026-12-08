<script setup lang="ts">
import { onMounted, ref, watch } from 'vue'
import { admin, type AdminLibrary, type LibraryStats, type Task } from '@/api/admin'
import Icon from '@/components/Icon.vue'
import { formatBytes, formatDuration } from '@/lib/format'
import { useAuth } from '@/stores/auth'
import { useLive } from '@/stores/live'
import LibraryDialog from './LibraryDialog.vue'

const auth = useAuth()
const live = useLive()
const libraries = ref<AdminLibrary[]>([])
const stats = ref<Record<string, LibraryStats>>({})
const loading = ref(true)
const error = ref<string | null>(null)
const editing = ref<AdminLibrary | null | undefined>(undefined)
/** The latest scan task per library: running, or finished with its results. */
const scans = ref<Record<string, Task>>({})
const scanError = ref<Record<string, string>>({})

onMounted(async () => {
  await load()
  // Scans already running when the page opened.
  const tasks = await admin.tasks().catch(() => [])
  for (const t of tasks) if (t.action === 'library-scan' && t.data.libraryId) scans.value[t.data.libraryId] = t
})

// Scan progress arrives over the live connection.
watch(
  () => live.tasks,
  (tasks) => {
    for (const t of tasks) {
      const id = t.data.libraryId
      if (t.action !== 'library-scan' || !id) continue
      const had = scans.value[id]
      scans.value[id] = t
      if (t.isFinished && !had?.isFinished) loadStats(id)
    }
  },
  { deep: true }
)

async function load() {
  loading.value = true
  error.value = null
  try {
    libraries.value = await admin.libraries()
    await Promise.all(libraries.value.map((l) => loadStats(l.id)))
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e)
  } finally {
    loading.value = false
  }
}

async function loadStats(id: string) {
  stats.value[id] = await admin.libraryStats(id).catch(() => stats.value[id])
}

async function scan(l: AdminLibrary, force = false) {
  delete scanError.value[l.id]
  // Shown as running until the server's task arrives.
  scans.value[l.id] = { id: '', action: 'library-scan', data: { libraryId: l.id }, title: null, description: null, error: null, isFailed: false, isFinished: false, startedAt: Date.now(), finishedAt: null }
  try {
    await admin.scanLibrary(l.id, force)
  } catch (e) {
    delete scans.value[l.id]
    scanError.value[l.id] = e instanceof Error ? e.message : String(e)
  }
}

async function move(i: number, by: -1 | 1) {
  const list = [...libraries.value]
  const [l] = list.splice(i, 1)
  list.splice(i + by, 0, l)
  libraries.value = list
  try {
    await admin.reorderLibraries(list.map((x, n) => ({ id: x.id, newOrder: n + 1 })))
    await auth.refreshLibraries()
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e)
    await load()
  }
}

async function saved(l: AdminLibrary, scanNow: boolean) {
  const i = libraries.value.findIndex((x) => x.id === l.id)
  if (i >= 0) libraries.value.splice(i, 1, l)
  else libraries.value.push(l)
  await auth.refreshLibraries()
  if (scanNow) await scan(l)
  else await loadStats(l.id)
}

async function deleted(id: string) {
  libraries.value = libraries.value.filter((l) => l.id !== id)
  await auth.refreshLibraries()
}

function scanStatus(id: string) {
  const t = scans.value[id]
  if (!t) return null
  if (!t.isFinished) return { running: true, text: 'Scanning…' }
  if (t.isFailed) return { running: false, text: `Scan failed${t.error ? `: ${t.error}` : ''}`, failed: true }
  return { running: false, text: `Scanned: ${t.data.scanResults?.text ?? 'done'}` }
}

function summary(l: AdminLibrary) {
  const s = stats.value[l.id]
  if (!s) return ''
  const parts = [`${s.totalItems} ${l.mediaType === 'podcast' ? (s.totalItems === 1 ? 'podcast' : 'podcasts') : s.totalItems === 1 ? 'item' : 'items'}`]
  if (s.totalDuration) parts.push(formatDuration(s.totalDuration))
  if (s.totalSize) parts.push(formatBytes(s.totalSize))
  return parts.join(' · ')
}
</script>

<template>
  <section class="space-y-4" aria-labelledby="libraries-h">
    <div class="flex items-center justify-between gap-3">
      <h2 id="libraries-h" class="text-xl font-semibold">Libraries</h2>
      <button class="btn-primary h-9 px-4 text-xs" @click="editing = null"><Icon name="plus" class="h-4 w-4" />New library</button>
    </div>
    <p v-if="error" class="text-red-300">{{ error }}</p>
    <p v-if="loading" class="text-ink-500">Loading…</p>
    <p v-else-if="!libraries.length" class="text-ink-500">No libraries yet. Add one to point the server at your books or podcasts.</p>
    <ul v-else class="space-y-3" data-testid="library-list">
      <li v-for="(l, i) in libraries" :key="l.id" class="rounded-xl bg-ink-900 p-4">
        <div class="flex items-start gap-3">
          <div class="flex flex-col">
            <button class="icon-btn h-6 w-6" :disabled="i === 0" :aria-label="`Move ${l.name} up`" @click="move(i, -1)"><Icon name="up" class="h-4 w-4" /></button>
            <button class="icon-btn h-6 w-6" :disabled="i === libraries.length - 1" :aria-label="`Move ${l.name} down`" @click="move(i, 1)"><Icon name="down" class="h-4 w-4" /></button>
          </div>
          <div class="min-w-0 flex-1">
            <h3 class="flex items-center gap-2 font-semibold">
              {{ l.name }}
              <span class="rounded-full bg-ink-800 px-2 py-0.5 text-[11px] font-normal text-ink-300">{{ l.mediaType === 'podcast' ? 'Podcasts' : 'Books' }}</span>
            </h3>
            <p class="text-xs text-ink-500">{{ summary(l) }}</p>
            <ul class="mt-2 space-y-0.5">
              <li v-for="f in l.folders" :key="f.id" class="truncate font-mono text-xs text-ink-300">{{ f.fullPath }}</li>
            </ul>
            <p v-if="scanStatus(l.id)" class="mt-2 flex items-center gap-1.5 text-xs" :class="scanStatus(l.id)!.failed ? 'text-red-300' : 'text-ink-300'" role="status">
              <Icon v-if="scanStatus(l.id)!.running" name="spinner" class="h-3.5 w-3.5 animate-spin text-accent" />{{ scanStatus(l.id)!.text }}
            </p>
            <p v-if="scanError[l.id]" class="mt-2 text-xs text-red-300">{{ scanError[l.id] }}</p>
          </div>
          <div class="flex shrink-0 flex-wrap justify-end gap-2">
            <button class="btn-quiet" :disabled="scanStatus(l.id)?.running" @click="scan(l)">Scan</button>
            <button class="btn-quiet hidden sm:inline-flex" :disabled="scanStatus(l.id)?.running" title="Re-read every file, not just changed ones" @click="scan(l, true)">Full rescan</button>
            <button class="btn-quiet" @click="editing = l"><Icon name="edit" class="h-3.5 w-3.5" />Edit</button>
          </div>
        </div>
      </li>
    </ul>
    <LibraryDialog v-if="editing !== undefined" :library="editing" @close="editing = undefined" @saved="saved" @deleted="deleted" />
  </section>
</template>
