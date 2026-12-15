<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { abs } from '@/api/abs'
import Icon from '@/components/Icon.vue'
import type { ListeningStats } from '@/api/types'
import { formatDuration } from '@/lib/format'
import { app, appDownloads, changeServer, openPrivacyPolicy, PRIVACY_POLICY, checkForUpdate, installUpdate, isAndroid } from '@/lib/native'
import { online } from '@/lib/network'
import { nativeAudio } from '@/lib/nativeBridge'
import { useAuth } from '@/stores/auth'
import { usePlayer } from '@/stores/player'
import { useSettings } from '@/stores/settings'

const auth = useAuth()
const player = usePlayer()
const { settings, reset } = useSettings()
const router = useRouter()
const origin = location.origin

const stats = ref<ListeningStats | null>(null)
const statsError = ref<string | null>(null)
const showTable = ref(false)
const hovered = ref<number | null>(null)

onMounted(async () => {
  if (!online.value) return
  try {
    stats.value = await abs.listeningStats()
  } catch (e) {
    statsError.value = e instanceof Error ? e.message : String(e)
  }
})

const dayKey = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
/** The last 14 days, oldest first. */
const days = computed(() => {
  const out: { key: string; label: string; short: string; secs: number }[] = []
  for (let i = 13; i >= 0; i--) {
    const d = new Date()
    d.setDate(d.getDate() - i)
    const key = dayKey(d)
    out.push({
      key,
      label: d.toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'short' }),
      short: d.toLocaleDateString(undefined, { weekday: 'narrow' }),
      secs: stats.value?.days[key] ?? 0
    })
  }
  return out
})
const week = computed(() => days.value.slice(-7).reduce((t, d) => t + d.secs, 0))
const max = computed(() => Math.max(...days.value.map((d) => d.secs), 60))
const hm = (secs: number) => (secs < 60 ? (secs ? '<1m' : '0m') : formatDuration(secs))
/** Centre the tooltip over its bar, but keep it inside the chart at either end. */
function tooltipStyle(i: number) {
  const n = days.value.length
  if (i < 3) return { left: `${(i / n) * 100}%` }
  if (i >= n - 3) return { right: `${((n - 1 - i) / n) * 100}%` }
  return { left: `${((i + 0.5) / n) * 100}%`, translate: '-50% -100%' }
}
const recent = computed(() => (stats.value?.recentSessions ?? []).slice(0, 8))

const SKIP_BACK = [5, 10, 15, 30]
const SKIP_FORWARD = [10, 15, 30, 45, 60]
const RATES = [0.75, 1, 1.1, 1.2, 1.25, 1.5, 1.75, 2]

async function logout() {
  await player.stop()
  await auth.logout()
  router.push({ name: 'login' })
}
</script>

<template>
  <div class="max-w-4xl space-y-10 px-4 pt-4 pb-8 md:px-8 md:pt-2">
    <header class="flex items-end justify-between gap-4">
      <div>
        <h1 class="text-2xl font-extrabold tracking-tight md:text-[26px]">{{ auth.user?.username }}</h1>
        <p class="text-sm text-ink-500">Stats and settings<template v-if="auth.serverVersion"> · server v{{ auth.serverVersion }}</template></p>
      </div>
      <button class="rounded-full border border-ink-700 px-4 py-2 text-sm text-ink-300 hover:bg-ink-800 hover:text-ink-100" @click="logout">Log out</button>
    </header>

    <RouterLink v-if="auth.isAdmin" to="/admin" class="flex items-center gap-3 rounded-xl bg-ink-900 px-4 py-3 text-sm hover:bg-ink-800 md:hidden">
      <Icon name="settings" class="h-5 w-5 text-accent" />
      <span class="flex-1">Administration<small class="block text-ink-500">Users, libraries and server settings</small></span>
      <Icon name="chevronRight" class="h-4 w-4 text-ink-500" />
    </RouterLink>

    <section class="space-y-5" aria-labelledby="stats-h">
      <h2 id="stats-h" class="text-xl font-semibold">Listening</h2>
      <p v-if="!online" class="text-ink-500">Stats need a connection to your server.</p>
      <p v-else-if="statsError" class="text-red-300">{{ statsError }}</p>
      <p v-else-if="!stats" class="text-ink-500">Loading…</p>
      <template v-else>
        <dl class="grid grid-cols-3 gap-3">
          <div v-for="t in [{ k: 'Today', v: stats.today }, { k: 'Last 7 days', v: week }, { k: 'All time', v: stats.totalTime }]" :key="t.k" class="rounded-xl bg-ink-900 p-4">
            <dt class="text-xs text-ink-500">{{ t.k }}</dt>
            <dd class="mt-1 text-2xl font-semibold tabular-nums">{{ hm(t.v) }}</dd>
          </div>
        </dl>

        <figure class="rounded-xl bg-ink-900 p-4">
          <figcaption class="mb-3 flex items-center justify-between text-sm">
            <span class="text-ink-300">Time listened per day, last 14 days</span>
            <button class="text-xs text-ink-500 underline-offset-2 hover:text-ink-100 hover:underline" @click="showTable = !showTable">{{ showTable ? 'Show chart' : 'Show as table' }}</button>
          </figcaption>
          <div v-if="!showTable" class="relative" @mouseleave="hovered = null">
            <div class="flex h-40 items-end gap-[2px] border-b border-ink-700" role="img" :aria-label="`Bar chart of time listened per day; most was ${hm(max)}.`">
              <div
                v-for="(d, i) in days"
                :key="d.key"
                class="flex h-full flex-1 cursor-default items-end justify-center"
                @mouseenter="hovered = i"
                @focus="hovered = i"
                @blur="hovered = null"
                tabindex="0"
                :aria-label="`${d.label}: ${hm(d.secs)}`"
              >
                <div class="w-full max-w-6 rounded-t bg-accent transition-opacity" :class="{ 'opacity-60': hovered !== null && hovered !== i }" :style="{ height: d.secs ? `max(2px, ${(d.secs / max) * 100}%)` : '0' }" />
              </div>
            </div>
            <div class="mt-1 flex gap-[2px] text-center text-[10px] text-ink-500">
              <span v-for="d in days" :key="d.key" class="flex-1">{{ d.short }}</span>
            </div>
            <div
              v-if="hovered !== null"
              class="pointer-events-none absolute -top-2 z-10 -translate-y-full rounded-md bg-ink-800 px-2 py-1 text-xs whitespace-nowrap shadow-lg"
              :style="tooltipStyle(hovered)"
            >
              <span class="text-ink-300">{{ days[hovered].label }}</span> · <span class="font-medium text-ink-100">{{ hm(days[hovered].secs) }}</span>
            </div>
          </div>
          <table v-else class="w-full text-sm">
            <thead><tr class="text-left text-ink-500"><th class="py-1 font-normal">Day</th><th class="py-1 text-right font-normal">Listened</th></tr></thead>
            <tbody>
              <tr v-for="d in [...days].reverse()" :key="d.key" class="border-t border-ink-800"><td class="py-1">{{ d.label }}</td><td class="py-1 text-right tabular-nums">{{ hm(d.secs) }}</td></tr>
            </tbody>
          </table>
        </figure>

        <div v-if="recent.length">
          <h3 class="mb-2 text-sm font-medium text-ink-300">Recent sessions</h3>
          <ul class="divide-y divide-ink-800 rounded-xl bg-ink-900 text-sm">
            <li v-for="s in recent" :key="s.id" class="flex items-center gap-3 px-4 py-2.5">
              <RouterLink :to="{ name: 'item', params: { id: s.libraryItemId } }" class="min-w-0 flex-1 truncate hover:text-accent">
                {{ s.displayTitle }} <span class="text-ink-500">· {{ s.displayAuthor }}</span>
              </RouterLink>
              <span class="shrink-0 text-ink-500 tabular-nums">{{ hm(s.timeListening) }}</span>
              <span class="hidden shrink-0 text-xs text-ink-500 sm:inline">{{ new Date(s.updatedAt).toLocaleDateString() }}</span>
            </li>
          </ul>
        </div>
      </template>
    </section>

    <section class="space-y-4" aria-labelledby="settings-h">
      <div class="flex items-baseline justify-between">
        <h2 id="settings-h" class="text-xl font-semibold">Playback settings</h2>
        <button class="text-xs text-ink-500 hover:text-ink-100" @click="reset">Reset to defaults</button>
      </div>
      <p class="text-sm text-ink-500">Saved on this device.</p>
      <div class="divide-y divide-ink-800 rounded-xl bg-ink-900">
        <label class="setting">
          <span>Skip back</span>
          <select v-model.number="settings.skipBack" class="field" data-testid="skip-back">
            <option v-for="s in SKIP_BACK" :key="s" :value="s">{{ s }} seconds</option>
          </select>
        </label>
        <label class="setting">
          <span>Skip forward</span>
          <select v-model.number="settings.skipForward" class="field" data-testid="skip-forward">
            <option v-for="s in SKIP_FORWARD" :key="s" :value="s">{{ s }} seconds</option>
          </select>
        </label>
        <label class="setting">
          <span>Playback speed</span>
          <select :value="player.rate" class="field" @change="player.setRate(Number(($event.target as HTMLSelectElement).value))">
            <option v-for="r in RATES" :key="r" :value="r">{{ r }}×</option>
          </select>
        </label>
        <label class="setting">
          <span>
            Play the next item in the queue automatically
            <small class="block text-ink-500">When something finishes and your Up next queue isn't empty.</small>
          </span>
          <input v-model="settings.autoplayQueue" type="checkbox" class="h-5 w-5 accent-accent" />
        </label>
        <label class="setting">
          <span>
            When a book in a series finishes
            <small class="block text-ink-500">Used when nothing is queued.</small>
          </span>
          <select v-model="settings.seriesNext" class="field">
            <option value="ask">Offer the next book</option>
            <option value="play">Play the next book</option>
            <option value="off">Do nothing</option>
          </select>
        </label>
        <label class="setting">
          <span>
            Go back a little when resuming
            <small class="block text-ink-500">3 seconds after a short pause, up to 30 after an hour or more. Never before the start of the chapter.</small>
          </span>
          <input v-model="settings.rewindOnResume" type="checkbox" class="h-5 w-5 accent-accent" data-testid="rewind-on-resume" />
        </label>
        <label v-if="isAndroid" class="setting">
          <span>
            Shake to extend the sleep timer
            <small class="block text-ink-500">In its last minute, shake your phone to start the timer again.</small>
          </span>
          <input v-model="settings.shakeToExtend" type="checkbox" class="h-5 w-5 accent-accent" />
        </label>
        <label v-if="nativeAudio.available" class="setting">
          <span>
            Skip silence
            <small class="block text-ink-500">Quiet stretches between sentences and chapters are skipped.</small>
          </span>
          <input v-model="settings.skipSilence" type="checkbox" class="h-5 w-5 accent-accent" data-testid="skip-silence" />
        </label>
      </div>
    </section>

    <section v-if="appDownloads" class="space-y-4" aria-labelledby="get-apps-h" data-testid="get-apps">
      <h2 id="get-apps-h" class="text-xl font-semibold">Talevault apps</h2>
      <p class="text-sm text-ink-500">Talevault with your server, plus what a browser can't do. Both keep themselves up to date.</p>
      <div class="flex flex-col divide-y divide-ink-800 rounded-xl bg-ink-900" :class="{ 'flex-col-reverse divide-y-reverse': appDownloads.thisDevice === 'windows' }">
        <div class="setting">
          <span>
            Android
            <small class="block text-ink-500">
              Background playback with lock-screen controls. Android asks you to allow installing apps from your browser.
            </small>
          </span>
          <a :href="appDownloads.android" class="btn-small shrink-0 font-medium" :class="appDownloads.thisDevice === 'android' ? 'bg-accent text-ink-950 hover:bg-accent-strong' : 'border border-ink-700 text-ink-300 hover:bg-ink-800 hover:text-ink-100'">Download APK</a>
        </div>
        <div class="setting">
          <span>
            Windows
            <small class="block text-ink-500">Tray controls, a mini player and launch at login. Windows may ask you to confirm ("More info" → "Run anyway").</small>
          </span>
          <a :href="appDownloads.windows" class="btn-small shrink-0 font-medium" :class="appDownloads.thisDevice === 'windows' ? 'bg-accent text-ink-950 hover:bg-accent-strong' : 'border border-ink-700 text-ink-300 hover:bg-ink-800 hover:text-ink-100'">Download installer</a>
        </div>
      </div>
      <p class="text-xs text-ink-500">When the app asks for your Talevault address, enter <span class="text-ink-300">{{ origin }}</span>. <a :href="appDownloads.releases" class="underline-offset-2 hover:text-ink-100 hover:underline" target="_blank" rel="noopener">All releases</a></p>
    </section>

    <section v-if="app.info" class="space-y-4" aria-labelledby="app-h">
      <h2 id="app-h" class="text-xl font-semibold">{{ app.info.platform === 'android' ? 'Android app' : 'Windows app' }}</h2>
      <div class="divide-y divide-ink-800 rounded-xl bg-ink-900">
        <div class="setting">
          <span>
            Version {{ app.info.version }}
            <small class="block text-ink-500">
              <template v-if="app.info.googlePlay">Updates come from Google Play.</template>
              <template v-else-if="!app.info.updates">This build doesn't update itself.</template>
              <template v-else-if="app.checking">Checking for updates…</template>
              <template v-else-if="app.update">Version {{ app.update.version }} is available.</template>
              <template v-else>Up to date.</template>
              <span v-if="app.error" class="text-red-300"> {{ app.error }}</span>
            </small>
          </span>
          <button v-if="app.update" class="btn-small bg-accent font-medium text-ink-950 hover:bg-accent-strong" :disabled="app.installing" @click="installUpdate">
            {{ app.installing ? 'Downloading…' : 'Update' }}
          </button>
          <button v-else-if="app.info.updates" class="btn-small border border-ink-700 text-ink-300 hover:bg-ink-800 hover:text-ink-100" :disabled="app.checking" @click="checkForUpdate">
            Check now
          </button>
        </div>
        <div class="setting">
          <span>
            Server
            <small class="block break-all text-ink-500">{{ app.info.server }}</small>
          </span>
          <button class="btn-small border border-ink-700 text-ink-300 hover:bg-ink-800 hover:text-ink-100" @click="changeServer">Change</button>
        </div>
        <div class="setting">
          <a :href="PRIVACY_POLICY" class="underline-offset-2 hover:underline" @click.prevent="openPrivacyPolicy">Privacy policy</a>
        </div>
      </div>
    </section>
  </div>
</template>

<style scoped>
@reference '../styles.css';
.setting {
  @apply flex items-center justify-between gap-4 px-4 py-3 text-sm;
}
.btn-small {
  @apply shrink-0 rounded-full px-3 py-1.5 text-xs disabled:opacity-50;
}
.field {
  @apply rounded-md bg-ink-800 px-2 py-1.5 text-sm outline-none focus:ring-2 focus:ring-accent/60;
}
</style>
