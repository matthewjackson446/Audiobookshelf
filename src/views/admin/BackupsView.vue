<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { admin, type Backup, type ServerSettings } from '@/api/admin'
import Icon from '@/components/Icon.vue'
import Modal from '@/components/Modal.vue'
import { formatBytes } from '@/lib/format'

// Backups of the server's database and covers: make, download, upload, restore and delete them, and the schedule.
const backups = ref<Backup[]>([])
const location = ref('')
const locationFromEnv = ref(false)
const settings = ref<ServerSettings | null>(null)
const loading = ref(true)
const error = ref<string | null>(null)
const busy = ref<string | null>(null)
const savedKey = ref<string | null>(null)
const confirmDelete = ref<string | null>(null)
const restoring = ref<Backup | null>(null)
const restoreModal = ref<InstanceType<typeof Modal> | null>(null)
const uploadInput = ref<HTMLInputElement | null>(null)

const sorted = computed(() => [...backups.value].sort((a, b) => b.createdAt - a.createdAt))

onMounted(async () => {
  try {
    const [b, s] = await Promise.all([admin.backups(), admin.serverSettings()])
    backups.value = b.backups
    location.value = b.backupLocation
    locationFromEnv.value = b.backupPathEnvSet
    settings.value = s
    customCron.value = typeof s.backupSchedule === 'string' ? s.backupSchedule : ''
  } catch (e) {
    error.value = message(e)
  } finally {
    loading.value = false
  }
})

function message(e: unknown) {
  return e instanceof Error ? e.message : String(e)
}

/** Runs one action at a time, showing its error. */
async function run(key: string, fn: () => Promise<unknown>) {
  busy.value = key
  error.value = null
  try {
    await fn()
    return true
  } catch (e) {
    error.value = message(e)
    return false
  } finally {
    busy.value = null
  }
}

const backUpNow = () => run('create', async () => (backups.value = await admin.createBackup()))
const download = (b: Backup) => run(`download-${b.id}`, () => admin.downloadBackup(b))
async function remove(b: Backup) {
  if (await run(`delete-${b.id}`, async () => (backups.value = await admin.deleteBackup(b.id)))) confirmDelete.value = null
}
async function upload(e: Event) {
  const input = e.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (file) await run('upload', async () => (backups.value = await admin.uploadBackup(file)))
}
// The server tells every client to reload once it has restored; this page goes with them.
const restore = (b: Backup) => run(`restore-${b.id}`, () => admin.applyBackup(b.id))

const SCHEDULES = [
  ['30 1 * * *', 'Every day at 1:30am'],
  ['0 */12 * * *', 'Every 12 hours'],
  ['30 1 * * 0', 'Every Sunday at 1:30am']
] as const
const customCron = ref('')
const scheduleChoice = computed(() => {
  const s = settings.value?.backupSchedule
  if (!s) return 'off'
  return SCHEDULES.some(([c]) => c === s) ? s : 'custom'
})
const choosingCustom = ref(false)

async function saveSetting(key: string, patch: Partial<ServerSettings>) {
  const ok = await run(key, async () => (settings.value = await admin.updateServerSettings(patch)))
  if (ok) {
    savedKey.value = key
    setTimeout(() => savedKey.value === key && (savedKey.value = null), 2000)
  } else settings.value = await admin.serverSettings().catch(() => settings.value)
}

function chooseSchedule(value: string) {
  choosingCustom.value = value === 'custom'
  if (value === 'custom') return
  saveSetting('backupSchedule', { backupSchedule: value === 'off' ? false : value })
}

async function saveCustomCron() {
  const cron = customCron.value.trim()
  if (!cron || cron === settings.value?.backupSchedule) return
  if (!(await run('backupSchedule', () => admin.validateCron(cron).catch(() => Promise.reject(new Error('That schedule isn’t a valid cron expression.')))))) return
  await saveSetting('backupSchedule', { backupSchedule: cron })
  choosingCustom.value = false
}

function saveNumber(key: 'backupsToKeep' | 'maxBackupSize', raw: string) {
  const n = Number(raw)
  if (!Number.isFinite(n) || n < (key === 'backupsToKeep' ? 1 : 0) || n === settings.value?.[key]) return
  saveSetting(key, { [key]: key === 'backupsToKeep' ? Math.round(n) : n })
}

async function saveLocation() {
  const path = location.value.trim()
  if (!path) return
  if (await run('location', () => admin.updateBackupPath(path))) {
    const b = await admin.backups()
    backups.value = b.backups
    location.value = b.backupLocation
    savedKey.value = 'location'
    setTimeout(() => savedKey.value === 'location' && (savedKey.value = null), 2000)
  }
}

function when(b: Backup) {
  return new Date(b.createdAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
}
</script>

<template>
  <section class="space-y-6" aria-labelledby="backups-h">
    <div class="space-y-4">
      <div class="flex flex-wrap items-center justify-between gap-3">
        <h2 id="backups-h" class="text-xl font-semibold">Backups</h2>
        <div class="flex gap-2">
          <button class="btn-quiet h-9 px-4" :disabled="!!busy" @click="uploadInput?.click()">
            <Icon v-if="busy === 'upload'" name="spinner" class="h-3.5 w-3.5 animate-spin" />Upload
          </button>
          <input ref="uploadInput" type="file" accept=".audiobookshelf,.zip" class="hidden" data-testid="backup-upload" @change="upload" />
          <button class="btn-primary h-9 px-4 text-xs" :disabled="!!busy" @click="backUpNow">
            <Icon :name="busy === 'create' ? 'spinner' : 'plus'" class="h-4 w-4" :class="{ 'animate-spin': busy === 'create' }" />
            {{ busy === 'create' ? 'Backing up…' : 'Back up now' }}
          </button>
        </div>
      </div>
      <p class="text-sm text-ink-500">A backup holds the server’s database (accounts, progress, libraries and settings) and its covers and author images. Your audio and ebook files aren’t in it.</p>
      <p v-if="error" class="text-red-300" role="alert">{{ error }}</p>
      <p v-if="loading" class="text-ink-500">Loading…</p>
      <p v-else-if="!backups.length" class="text-ink-500">No backups yet.</p>
      <ul v-else class="divide-y divide-ink-800 rounded-xl bg-ink-900" data-testid="backup-list">
        <li v-for="b in sorted" :key="b.id" class="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center sm:gap-3">
          <div class="min-w-0 sm:flex-1">
            <p class="text-sm font-medium">{{ when(b) }}</p>
            <p class="truncate text-xs text-ink-500">{{ formatBytes(b.fileSize) }} · server v{{ b.serverVersion }} · <span class="font-mono">{{ b.filename }}</span></p>
          </div>
          <div v-if="confirmDelete === b.id" class="flex items-center gap-2 text-xs">
            <span class="text-ink-300">Delete this backup?</span>
            <button class="btn-quiet border-red-500/40 text-red-300" :disabled="!!busy" @click="remove(b)">Delete</button>
            <button class="btn-quiet" @click="confirmDelete = null">Keep</button>
          </div>
          <div v-else class="flex shrink-0 flex-wrap gap-2 sm:justify-end">
            <button class="btn-quiet" :disabled="!!busy" @click="download(b)">
              <Icon :name="busy === `download-${b.id}` ? 'spinner' : 'download'" class="h-3.5 w-3.5" :class="{ 'animate-spin': busy === `download-${b.id}` }" />Download
            </button>
            <button class="btn-quiet" :disabled="!!busy" @click="restoring = b">Restore</button>
            <button class="icon-btn h-8 w-8" :disabled="!!busy" :aria-label="`Delete the backup from ${when(b)}`" @click="confirmDelete = b.id"><Icon name="trash" class="h-4 w-4" /></button>
          </div>
        </li>
      </ul>
    </div>

    <div v-if="settings" class="space-y-2">
      <h3 class="text-sm font-medium text-ink-300">Settings</h3>
      <div class="divide-y divide-ink-800 rounded-xl bg-ink-900">
        <div class="setting">
          <label for="backup-schedule">Back up automatically<small class="block text-ink-500">Old backups beyond the number to keep are removed.</small></label>
          <span class="flex items-center gap-2">
            <span v-if="savedKey === 'backupSchedule'" class="text-xs text-emerald-400">Saved</span>
            <select id="backup-schedule" class="input-field w-auto!" :value="choosingCustom ? 'custom' : scheduleChoice" @change="chooseSchedule(($event.target as HTMLSelectElement).value)">
              <option value="off">Off</option>
              <option v-for="[c, l] in SCHEDULES" :key="c" :value="c">{{ l }}</option>
              <option value="custom">Custom…</option>
            </select>
          </span>
        </div>
        <form v-if="choosingCustom || scheduleChoice === 'custom'" class="setting" @submit.prevent="saveCustomCron">
          <label for="backup-cron">Schedule<small class="block text-ink-500">A cron expression, such as <code>0 4 * * 1</code> for 4am on Mondays.</small></label>
          <span class="flex items-center gap-2">
            <input id="backup-cron" v-model="customCron" class="input-field w-36 font-mono text-xs" placeholder="30 1 * * *" @blur="saveCustomCron" />
          </span>
        </form>
        <label class="setting">
          <span>Backups to keep<small class="block text-ink-500">The oldest is removed when a new one would go over.</small></span>
          <span class="flex items-center gap-2">
            <span v-if="savedKey === 'backupsToKeep'" class="text-xs text-emerald-400">Saved</span>
            <input type="number" min="1" max="99" class="input-field w-20" :value="settings.backupsToKeep" @change="saveNumber('backupsToKeep', ($event.target as HTMLInputElement).value)" />
          </span>
        </label>
        <label class="setting">
          <span>Largest backup (GB)<small class="block text-ink-500">A backup bigger than this fails, so a runaway cover folder can’t fill the disk. 0 for no limit.</small></span>
          <span class="flex items-center gap-2">
            <span v-if="savedKey === 'maxBackupSize'" class="text-xs text-emerald-400">Saved</span>
            <input type="number" min="0" step="0.5" class="input-field w-20" :value="settings.maxBackupSize" @change="saveNumber('maxBackupSize', ($event.target as HTMLInputElement).value)" />
          </span>
        </label>
        <form class="space-y-2 px-4 py-3 text-sm" @submit.prevent="saveLocation">
          <label for="backup-path" class="block">Folder<small class="block text-ink-500">{{ locationFromEnv ? 'Set by BACKUP_PATH on the server: change it there.' : 'Where on the server backups are kept.' }}</small></label>
          <span class="flex items-center gap-2">
            <input id="backup-path" v-model="location" class="input-field min-w-0 flex-1 font-mono text-xs" :disabled="locationFromEnv" />
            <span v-if="savedKey === 'location'" class="text-xs text-emerald-400">Saved</span>
            <button v-if="!locationFromEnv" class="btn-quiet" :disabled="!!busy">Save</button>
          </span>
        </form>
      </div>
    </div>

    <Modal v-if="restoring" ref="restoreModal" title="Restore this backup?" :subtitle="when(restoring)" @close="restoring = null">
      <p class="text-sm text-ink-300">Everything on the server goes back to how it was then: accounts, listening progress, libraries, collections and settings. Anything changed since is lost. Every app signed in to the server reloads.</p>
      <p class="mt-3 text-sm text-ink-500">Back up now first if you might want today’s state again.</p>
      <template #footer>
        <button class="btn-primary h-9 px-4 text-xs" :disabled="!!busy" @click="restore(restoring)">
          <Icon v-if="busy?.startsWith('restore')" name="spinner" class="h-4 w-4 animate-spin" />{{ busy?.startsWith('restore') ? 'Restoring…' : 'Restore' }}
        </button>
        <button class="btn-quiet h-9 px-4" @click="restoreModal?.close()">Cancel</button>
      </template>
    </Modal>
  </section>
</template>

<style scoped>
@reference '../../styles.css';
.setting {
  @apply flex items-center justify-between gap-4 px-4 py-3 text-sm;
}
</style>
