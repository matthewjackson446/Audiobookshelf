<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { admin, type AdminLibrary, type AppNotification, type NotificationEvent, type NotificationSettings } from '@/api/admin'
import Icon from '@/components/Icon.vue'
import NotificationDialog from './NotificationDialog.vue'
import { formatAgo } from '@/lib/format'

// Notifications: messages the server sends through Apprise when something happens (a new episode, a backup).
const settings = ref<NotificationSettings | null>(null)
const events = ref<NotificationEvent[]>([])
const libraries = ref<AdminLibrary[]>([])
const loading = ref(true)
const error = ref<string | null>(null)
const busy = ref<string | null>(null)
const savedKey = ref<string | null>(null)
const tested = ref<Record<string, 'sent' | 'failed'>>({})
const confirmDelete = ref<string | null>(null)
// undefined: closed; null: a new notification; otherwise the one being edited.
const editing = ref<AppNotification | null | undefined>(undefined)
const apprise = ref({ url: '', maxFailedAttempts: 5, maxNotificationQueue: 20 })

const LABELS: Record<string, string> = {
  onPodcastEpisodeDownloaded: 'New podcast episode',
  onBackupCompleted: 'Backup finished',
  onBackupFailed: 'Backup failed',
  onRSSFeedFailed: 'RSS feed failing',
  onRSSFeedDisabled: 'RSS feed turned off',
  onTest: 'Test'
}
const label = (name: string) => LABELS[name] ?? name

const list = computed(() => settings.value?.notifications ?? [])
const configured = computed(() => !!settings.value?.appriseApiUrl)

onMounted(async () => {
  try {
    const [n, libs] = await Promise.all([admin.notifications(), admin.libraries()])
    events.value = n.data.events
    setSettings(n.settings)
    libraries.value = libs
  } catch (e) {
    error.value = message(e)
  } finally {
    loading.value = false
  }
})

function setSettings(s: NotificationSettings) {
  settings.value = s
  apprise.value = { url: s.appriseApiUrl ?? '', maxFailedAttempts: s.maxFailedAttempts, maxNotificationQueue: s.maxNotificationQueue }
}

function message(e: unknown) {
  return e instanceof Error ? e.message : String(e)
}

async function saveApprise(key: string) {
  const s = settings.value
  if (!s) return
  const next = {
    appriseApiUrl: apprise.value.url.trim() || null,
    maxFailedAttempts: Math.max(1, Math.round(Number(apprise.value.maxFailedAttempts) || 5)),
    maxNotificationQueue: Math.max(1, Math.round(Number(apprise.value.maxNotificationQueue) || 20))
  }
  if (next.appriseApiUrl === s.appriseApiUrl && next.maxFailedAttempts === s.maxFailedAttempts && next.maxNotificationQueue === s.maxNotificationQueue) return
  busy.value = key
  error.value = null
  try {
    await admin.updateNotificationSettings(next)
    setSettings((await admin.notifications()).settings)
    savedKey.value = key
    setTimeout(() => savedKey.value === key && (savedKey.value = null), 2000)
  } catch (e) {
    error.value = message(e)
  } finally {
    busy.value = null
  }
}

async function toggle(n: AppNotification, enabled: boolean) {
  busy.value = n.id
  error.value = null
  try {
    setSettings(await admin.updateNotification(n.id, { enabled }))
  } catch (e) {
    error.value = message(e)
  } finally {
    busy.value = null
  }
}

async function test(n: AppNotification) {
  busy.value = `test-${n.id}`
  error.value = null
  try {
    await admin.testNotification(n.id)
    tested.value = { ...tested.value, [n.id]: 'sent' }
  } catch {
    tested.value = { ...tested.value, [n.id]: 'failed' }
  } finally {
    busy.value = null
    setTimeout(() => {
      const { [n.id]: _, ...rest } = tested.value
      tested.value = rest
    }, 4000)
  }
}

async function remove(n: AppNotification) {
  busy.value = n.id
  error.value = null
  try {
    setSettings(await admin.deleteNotification(n.id))
    confirmDelete.value = null
  } catch (e) {
    error.value = message(e)
  } finally {
    busy.value = null
  }
}

function status(n: AppNotification) {
  if (n.lastAttemptFailed) return `Last send failed${n.numConsecutiveFailedAttempts > 1 ? ` ${n.numConsecutiveFailedAttempts} times` : ''}`
  if (n.numTimesFired) return `Sent ${n.numTimesFired} ${n.numTimesFired === 1 ? 'time' : 'times'}, last ${formatAgo(n.lastFiredAt ?? undefined)}`
  return 'Not sent yet'
}

function where(n: AppNotification) {
  const lib = n.libraryId ? libraries.value.find((l) => l.id === n.libraryId)?.name : null
  const urls = `${n.urls.length} ${n.urls.length === 1 ? 'URL' : 'URLs'}`
  return lib ? `${lib} · ${urls}` : urls
}
</script>

<template>
  <section class="space-y-6" aria-labelledby="notifications-h">
    <div class="space-y-4">
      <div class="flex items-center justify-between gap-3">
        <h2 id="notifications-h" class="text-xl font-semibold">Notifications</h2>
        <button class="btn-primary h-9 px-4 text-xs" :disabled="!settings" @click="editing = null"><Icon name="plus" class="h-4 w-4" />New notification</button>
      </div>
      <p class="text-sm text-ink-500">
        The server sends notifications through
        <a href="https://github.com/caronc/apprise-api" target="_blank" rel="noopener" class="text-accent hover:underline">Apprise</a>, which passes them on to
        Discord, Telegram, Pushover, email and many more. Run Apprise’s API next to the server and give its address below.
      </p>
      <p v-if="error" class="text-red-300" role="alert">{{ error }}</p>
      <p v-if="loading" class="text-ink-500">Loading…</p>
      <template v-else-if="settings">
        <p v-if="!list.length" class="text-ink-500">No notifications yet.</p>
        <ul v-else class="divide-y divide-ink-800 rounded-xl bg-ink-900" data-testid="notification-list">
          <li v-for="n in list" :key="n.id" class="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center sm:gap-3">
            <div class="min-w-0 sm:flex-1">
              <p class="flex items-center gap-2 text-sm font-medium">
                {{ label(n.eventName) }}
                <span v-if="!n.enabled" class="rounded-full bg-ink-800 px-2 py-0.5 text-[11px] font-normal text-ink-300">Off</span>
              </p>
              <p class="truncate text-xs text-ink-500">{{ where(n) }} · <span :class="{ 'text-red-300': n.lastAttemptFailed }">{{ status(n) }}</span></p>
            </div>
            <div v-if="confirmDelete === n.id" class="flex items-center gap-2 text-xs">
              <span class="text-ink-300">Delete this notification?</span>
              <button class="btn-quiet border-red-500/40 text-red-300" :disabled="busy === n.id" @click="remove(n)">Delete</button>
              <button class="btn-quiet" @click="confirmDelete = null">Keep</button>
            </div>
            <div v-else class="flex shrink-0 flex-wrap items-center gap-2">
              <span v-if="tested[n.id]" class="text-xs" :class="tested[n.id] === 'sent' ? 'text-emerald-400' : 'text-red-300'" role="status">
                {{ tested[n.id] === 'sent' ? 'Test sent' : 'Test failed: see Logs' }}
              </span>
              <label class="flex items-center gap-2 text-xs text-ink-300">
                <input type="checkbox" class="h-4 w-4 accent-accent" :checked="n.enabled" :disabled="busy === n.id" @change="toggle(n, ($event.target as HTMLInputElement).checked)" />
                On
              </label>
              <button class="btn-quiet" :disabled="!configured || !!busy" :title="configured ? 'Send it once with sample values' : 'Set the Apprise address first'" @click="test(n)">
                <Icon v-if="busy === `test-${n.id}`" name="spinner" class="h-3.5 w-3.5 animate-spin" />Test
              </button>
              <button class="btn-quiet" @click="editing = n"><Icon name="edit" class="h-3.5 w-3.5" />Edit</button>
              <button class="icon-btn h-8 w-8" :aria-label="`Delete the ${label(n.eventName)} notification`" @click="confirmDelete = n.id"><Icon name="trash" class="h-4 w-4" /></button>
            </div>
          </li>
        </ul>
      </template>
    </div>

    <div v-if="settings" class="space-y-2">
      <h3 class="text-sm font-medium text-ink-300">Apprise</h3>
      <div class="divide-y divide-ink-800 rounded-xl bg-ink-900">
        <form class="space-y-2 px-4 py-3 text-sm" @submit.prevent="saveApprise('url')">
          <label for="apprise-url" class="block">Apprise API address<small class="block text-ink-500">Its notify endpoint, such as <code>http://apprise:8000/notify</code>. Nothing is sent without it.</small></label>
          <span class="flex items-center gap-2">
            <input id="apprise-url" v-model="apprise.url" class="input-field min-w-0 flex-1 font-mono text-xs" placeholder="http://apprise:8000/notify" @blur="saveApprise('url')" />
            <span v-if="savedKey === 'url'" class="text-xs text-emerald-400">Saved</span>
          </span>
        </form>
        <label class="setting">
          <span>Failures before turning off<small class="block text-ink-500">A notification that keeps failing is turned off after this many tries in a row.</small></span>
          <span class="flex items-center gap-2">
            <span v-if="savedKey === 'fails'" class="text-xs text-emerald-400">Saved</span>
            <input v-model.number="apprise.maxFailedAttempts" type="number" min="1" class="input-field w-20" @change="saveApprise('fails')" />
          </span>
        </label>
        <label class="setting">
          <span>Queue size<small class="block text-ink-500">How many waiting notifications are kept while others send; more are dropped.</small></span>
          <span class="flex items-center gap-2">
            <span v-if="savedKey === 'queue'" class="text-xs text-emerald-400">Saved</span>
            <input v-model.number="apprise.maxNotificationQueue" type="number" min="1" class="input-field w-20" @change="saveApprise('queue')" />
          </span>
        </label>
      </div>
    </div>

    <NotificationDialog
      v-if="editing !== undefined"
      :notification="editing"
      :events="events"
      :libraries="libraries"
      :label="label"
      @close="editing = undefined"
      @saved="setSettings"
    />
  </section>
</template>

<style scoped>
@reference '../../styles.css';
.setting {
  @apply flex items-center justify-between gap-4 px-4 py-3 text-sm;
}
</style>
