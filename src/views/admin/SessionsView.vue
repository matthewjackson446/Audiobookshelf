<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { admin, type AdminUser, type ListeningSession, type SessionSort } from '@/api/admin'
import Icon from '@/components/Icon.vue'
import { formatDuration, formatTime } from '@/lib/format'

// Everyone's listening: what's playing now, and the stored history, by user, a page at a time.
const PER_PAGE = 25
const open = ref<ListeningSession[]>([])
const history = ref<ListeningSession[]>([])
const total = ref(0)
const pages = ref(0)
const page = ref(0)
const users = ref<AdminUser[]>([])
const userId = ref('')
const sort = ref<SessionSort>('updatedAt')
const loading = ref(true)
const error = ref<string | null>(null)
const busy = ref<string | null>(null)
const selected = ref<Set<string>>(new Set())
const confirmDelete = ref(false)
let timer: ReturnType<typeof setInterval> | undefined

const SORTS: [SessionSort, string][] = [
  ['updatedAt', 'Last played'],
  ['timeListening', 'Time listened'],
  ['displayTitle', 'Title'],
  ['duration', 'Length']
]
const METHODS = ['Direct play', 'Direct stream', 'Transcoded', 'Offline']

onMounted(async () => {
  await Promise.all([loadOpen(), loadHistory(), admin.users().then((u) => (users.value = u)).catch(() => {})])
  loading.value = false
  // Positions of what's playing move on; the apps sync about every 15 seconds.
  timer = setInterval(loadOpen, 15_000)
})
onBeforeUnmount(() => clearInterval(timer))

watch([userId, sort], () => {
  page.value = 0
  loadHistory()
})
watch(page, loadHistory)

async function loadOpen() {
  try {
    open.value = await admin.openSessions()
  } catch (e) {
    error.value = message(e)
  }
}

async function loadHistory() {
  try {
    const r = await admin.sessions({ page: page.value, itemsPerPage: PER_PAGE, userId: userId.value || undefined, sort: sort.value, desc: sort.value !== 'displayTitle' })
    history.value = r.sessions
    total.value = r.total
    pages.value = r.numPages
    selected.value = new Set([...selected.value].filter((id) => r.sessions.some((s) => s.id === id)))
    confirmDelete.value = false
  } catch (e) {
    error.value = message(e)
  }
}

function message(e: unknown) {
  return e instanceof Error ? e.message : String(e)
}

async function close(s: ListeningSession) {
  busy.value = s.id
  error.value = null
  try {
    await admin.closeSession(s.id)
    await Promise.all([loadOpen(), loadHistory()])
  } catch (e) {
    error.value = message(e)
  } finally {
    busy.value = null
  }
}

async function deleteSelected() {
  busy.value = 'delete'
  error.value = null
  try {
    const ids = [...selected.value]
    await admin.deleteSessions(ids)
    selected.value = new Set()
    // Deleting the whole last page goes back one; the page watcher loads it.
    if (page.value > 0 && page.value === pages.value - 1 && history.value.length <= ids.length) page.value--
    else await loadHistory()
  } catch (e) {
    error.value = message(e)
  } finally {
    busy.value = null
  }
}

function toggle(id: string, on: boolean) {
  const next = new Set(selected.value)
  if (on) next.add(id)
  else next.delete(id)
  selected.value = next
}
const allSelected = computed(() => history.value.length > 0 && history.value.every((s) => selected.value.has(s.id)))
function toggleAll(on: boolean) {
  selected.value = on ? new Set(history.value.map((s) => s.id)) : new Set()
}

function device(s: ListeningSession) {
  const d = s.deviceInfo
  if (!d) return s.mediaPlayer || 'Unknown device'
  const client = [d.clientName, d.clientVersion].filter(Boolean).join(' ')
  const where = d.deviceName || [d.manufacturer, d.model].filter(Boolean).join(' ') || [d.browserName, d.osName].filter(Boolean).join(' on ')
  return [client, where].filter(Boolean).join(' · ') || 'Unknown device'
}

function when(ms: number) {
  return new Date(ms).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
}

function progress(s: ListeningSession) {
  return s.duration ? `${formatTime(s.currentTime)} of ${formatTime(s.duration)}` : formatTime(s.currentTime)
}

const cover = (s: ListeningSession) => `/api/items/${s.libraryItemId}/cover?width=96`
</script>

<template>
  <section class="space-y-6" aria-labelledby="sessions-h">
    <h2 id="sessions-h" class="text-xl font-semibold">Listening sessions</h2>
    <p v-if="error" class="text-red-300" role="alert">{{ error }}</p>
    <p v-if="loading" class="text-ink-500">Loading…</p>
    <template v-else>
      <div class="space-y-2">
        <h3 class="text-sm font-medium text-ink-300">Playing now</h3>
        <p v-if="!open.length" class="text-sm text-ink-500">Nobody is listening right now.</p>
        <ul v-else class="divide-y divide-ink-800 rounded-xl bg-ink-900" data-testid="open-sessions">
          <li v-for="s in open" :key="s.id" class="flex items-center gap-3 px-4 py-3">
            <span class="h-11 w-11 shrink-0 overflow-hidden rounded-md bg-ink-800"><img :src="cover(s)" alt="" class="h-full w-full object-cover" loading="lazy" @error="($event.target as HTMLImageElement).style.opacity = '0'" /></span>
            <div class="min-w-0 flex-1">
              <p class="truncate text-sm font-medium">{{ s.displayTitle }}</p>
              <p class="truncate text-xs text-ink-500">{{ s.user?.username ?? 'Unknown user' }} · {{ device(s) }}</p>
              <p class="text-xs text-ink-300">{{ progress(s) }} · since {{ when(s.startedAt) }}</p>
            </div>
            <button class="btn-quiet" :disabled="busy === s.id" title="End this session, keeping what it played" @click="close(s)">
              <Icon v-if="busy === s.id" name="spinner" class="h-3.5 w-3.5 animate-spin" />Close
            </button>
          </li>
        </ul>
      </div>

      <div class="space-y-3">
        <div class="flex flex-wrap items-center justify-between gap-3">
          <h3 class="text-sm font-medium text-ink-300">History<span v-if="total" class="font-normal text-ink-500"> · {{ total }}</span></h3>
          <div class="flex flex-wrap gap-2">
            <select v-model="userId" class="input-field w-auto!" aria-label="Whose sessions">
              <option value="">Everyone</option>
              <option v-for="u in users" :key="u.id" :value="u.id">{{ u.username }}</option>
            </select>
            <select v-model="sort" class="input-field w-auto!" aria-label="Sort by">
              <option v-for="[v, l] in SORTS" :key="v" :value="v">{{ l }}</option>
            </select>
          </div>
        </div>

        <p v-if="!history.length" class="text-sm text-ink-500">No sessions{{ userId ? ' for this account' : '' }} yet.</p>
        <template v-else>
          <div class="flex min-h-9 flex-wrap items-center gap-3 text-sm">
            <label class="flex items-center gap-2 text-ink-300">
              <input type="checkbox" class="h-4 w-4 accent-accent" :checked="allSelected" @change="toggleAll(($event.target as HTMLInputElement).checked)" />
              Select all on this page
            </label>
            <template v-if="selected.size">
              <template v-if="confirmDelete">
                <span class="text-ink-300">Delete {{ selected.size }} {{ selected.size === 1 ? 'session' : 'sessions' }}? Listening stats lose them; progress stays.</span>
                <button class="btn-quiet border-red-500/40 text-red-300" :disabled="busy === 'delete'" @click="deleteSelected">Delete</button>
                <button class="btn-quiet" @click="confirmDelete = false">Keep</button>
              </template>
              <button v-else class="btn-quiet" @click="confirmDelete = true"><Icon name="trash" class="h-3.5 w-3.5" />Delete {{ selected.size }}</button>
            </template>
          </div>
          <ul class="divide-y divide-ink-800 rounded-xl bg-ink-900" data-testid="session-history">
            <li v-for="s in history" :key="s.id">
              <label class="flex cursor-pointer items-center gap-3 px-4 py-3">
                <input type="checkbox" class="h-4 w-4 shrink-0 accent-accent" :checked="selected.has(s.id)" :aria-label="`Select ${s.displayTitle} on ${when(s.updatedAt)}`" @change="toggle(s.id, ($event.target as HTMLInputElement).checked)" />
                <span class="h-11 w-11 shrink-0 overflow-hidden rounded-md bg-ink-800"><img :src="cover(s)" alt="" class="h-full w-full object-cover" loading="lazy" @error="($event.target as HTMLImageElement).style.opacity = '0'" /></span>
                <span class="min-w-0 flex-1">
                  <span class="block truncate text-sm font-medium">{{ s.displayTitle }}</span>
                  <span class="block truncate text-xs text-ink-500">{{ s.user?.username ?? 'Unknown user' }} · {{ device(s) }} · {{ METHODS[s.playMethod] ?? 'Played' }}</span>
                </span>
                <span class="shrink-0 text-right text-xs">
                  <span class="block text-ink-100">{{ formatDuration(s.timeListening) || '0m' }} listened</span>
                  <span class="block text-ink-500">{{ when(s.updatedAt) }}</span>
                </span>
              </label>
            </li>
          </ul>
          <nav v-if="pages > 1" class="flex items-center justify-center gap-3 text-sm" aria-label="Pages">
            <button class="icon-btn h-8 w-8" :disabled="page === 0" aria-label="Previous page" @click="page--"><Icon name="chevronLeft" class="h-4 w-4" /></button>
            <span class="text-ink-300">Page {{ page + 1 }} of {{ pages }}</span>
            <button class="icon-btn h-8 w-8" :disabled="page >= pages - 1" aria-label="Next page" @click="page++"><Icon name="chevronRight" class="h-4 w-4" /></button>
          </nav>
        </template>
      </div>
    </template>
  </section>
</template>
