<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { admin, type AdminUser, type ApiKey } from '@/api/admin'
import Icon from '@/components/Icon.vue'
import { copyText } from '@/lib/insecure'
import Modal from '@/components/Modal.vue'
import { formatAgo } from '@/lib/format'
import { useAuth } from '@/stores/auth'

// API keys: long-lived tokens for scripts and other services, each acting as one account.
const auth = useAuth()
const keys = ref<ApiKey[]>([])
const users = ref<AdminUser[]>([])
const loading = ref(true)
const error = ref<string | null>(null)
const busy = ref<string | null>(null)
const confirmDelete = ref<string | null>(null)

// The new-key dialog, and the key shown once after it's made.
const creating = ref(false)
const modal = ref<InstanceType<typeof Modal> | null>(null)
const form = ref({ name: '', userId: '', expires: '0', isActive: true })
const formError = ref<string | null>(null)
const made = ref<{ name: string; key: string } | null>(null)
const copied = ref(false)

const EXPIRY = [
  ['0', 'Never'],
  [String(30 * 86400), 'In 30 days'],
  [String(90 * 86400), 'In 90 days'],
  [String(365 * 86400), 'In a year']
] as const

// Only root can make or change a key that acts as root.
const usable = computed(() => users.value.filter((u) => u.isActive && (u.type !== 'root' || auth.user?.type === 'root')))

onMounted(async () => {
  try {
    ;[keys.value, users.value] = await Promise.all([admin.apiKeys(), admin.users()])
  } catch (e) {
    error.value = message(e)
  } finally {
    loading.value = false
  }
})

function message(e: unknown) {
  return e instanceof Error ? e.message : String(e)
}

function openNew() {
  form.value = { name: '', userId: auth.user?.id ?? usable.value[0]?.id ?? '', expires: '0', isActive: true }
  formError.value = null
  made.value = null
  copied.value = false
  creating.value = true
}

async function create() {
  const name = form.value.name.trim()
  if (!name || !form.value.userId) return
  busy.value = 'create'
  formError.value = null
  try {
    const expiresIn = Number(form.value.expires) || undefined
    const k = await admin.createApiKey({ name, userId: form.value.userId, expiresIn, isActive: form.value.isActive })
    const { apiKey, ...key } = k
    keys.value = [...keys.value, key]
    made.value = { name, key: apiKey }
  } catch (e) {
    formError.value = message(e)
  } finally {
    busy.value = null
  }
}

async function copy() {
  if (!made.value) return
  await copyText(made.value.key)
  copied.value = true
}

async function update(k: ApiKey, change: { userId?: string; isActive?: boolean }) {
  busy.value = k.id
  error.value = null
  try {
    const updated = await admin.updateApiKey(k.id, change)
    keys.value = keys.value.map((x) => (x.id === k.id ? updated : x))
  } catch (e) {
    error.value = message(e)
  } finally {
    busy.value = null
  }
}

async function remove(k: ApiKey) {
  busy.value = k.id
  error.value = null
  try {
    await admin.deleteApiKey(k.id)
    keys.value = keys.value.filter((x) => x.id !== k.id)
    confirmDelete.value = null
  } catch (e) {
    error.value = message(e)
  } finally {
    busy.value = null
  }
}

const expired = (k: ApiKey) => !!k.expiresAt && new Date(k.expiresAt).getTime() < Date.now()
const date = (iso: string) => new Date(iso).toLocaleDateString(undefined, { dateStyle: 'medium' })
const lockedForMe = (k: ApiKey) => k.user?.type === 'root' && auth.user?.type !== 'root'
</script>

<template>
  <section class="space-y-4" aria-labelledby="keys-h">
    <div class="flex items-center justify-between gap-3">
      <h2 id="keys-h" class="text-xl font-semibold">API keys</h2>
      <button class="btn-primary h-9 px-4 text-xs" @click="openNew"><Icon name="plus" class="h-4 w-4" />New key</button>
    </div>
    <p class="text-sm text-ink-500">A key lets a script or another service use the server as one account, with that account’s permissions. Send it as <code class="text-ink-300">Authorization: Bearer &lt;key&gt;</code>.</p>
    <p v-if="error" class="text-red-300" role="alert">{{ error }}</p>
    <p v-if="loading" class="text-ink-500">Loading…</p>
    <p v-else-if="!keys.length" class="text-ink-500">No API keys yet.</p>
    <ul v-else class="divide-y divide-ink-800 rounded-xl bg-ink-900" data-testid="api-key-list">
      <li v-for="k in keys" :key="k.id" class="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center sm:gap-3">
        <div class="min-w-0 sm:flex-1">
          <p class="flex items-center gap-2 text-sm font-medium">
            {{ k.name }}
            <span v-if="expired(k)" class="rounded-full bg-red-500/10 px-2 py-0.5 text-[11px] font-normal text-red-300">Expired</span>
            <span v-else-if="!k.isActive" class="rounded-full bg-ink-800 px-2 py-0.5 text-[11px] font-normal text-ink-300">Off</span>
          </p>
          <p class="text-xs text-ink-500 sm:truncate">
            Acts as {{ k.user?.username ?? 'a deleted account' }} · made {{ date(k.createdAt) }} ·
            {{ k.expiresAt ? `${expired(k) ? 'expired' : 'expires'} ${date(k.expiresAt)}` : 'never expires' }} ·
            {{ k.lastUsedAt ? `last used ${formatAgo(new Date(k.lastUsedAt).getTime())}` : 'never used' }}
          </p>
        </div>
        <div v-if="confirmDelete === k.id" class="flex items-center gap-2 text-xs">
          <span class="text-ink-300">Delete this key? Anything using it stops working.</span>
          <button class="btn-quiet border-red-500/40 text-red-300" :disabled="busy === k.id" @click="remove(k)">Delete</button>
          <button class="btn-quiet" @click="confirmDelete = null">Keep</button>
        </div>
        <div v-else class="flex shrink-0 items-center gap-3">
          <label class="flex items-center gap-2 text-xs text-ink-300">
            <input type="checkbox" class="h-4 w-4 accent-accent" :checked="k.isActive" :disabled="busy === k.id || lockedForMe(k)" @change="update(k, { isActive: ($event.target as HTMLInputElement).checked })" />
            On
          </label>
          <button class="icon-btn h-8 w-8" :disabled="busy === k.id || lockedForMe(k)" :aria-label="`Delete the key ${k.name}`" @click="confirmDelete = k.id"><Icon name="trash" class="h-4 w-4" /></button>
        </div>
      </li>
    </ul>

    <Modal v-if="creating" ref="modal" :title="made ? 'Key made' : 'New API key'" @close="creating = false">
      <div v-if="made" class="space-y-3 text-sm">
        <p class="text-ink-300">Copy the key for <strong class="text-ink-100">{{ made.name }}</strong> now. It isn’t shown again; if it’s lost, make a new one.</p>
        <p class="rounded-md bg-ink-800 p-3 font-mono text-xs break-all select-all" data-testid="new-api-key">{{ made.key }}</p>
      </div>
      <form v-else id="new-key" class="space-y-4 text-sm" @submit.prevent="create">
        <label class="block space-y-1.5">
          <span class="text-ink-300">Name</span>
          <input v-model="form.name" class="input-field" placeholder="What it's for, such as Home Assistant" required />
        </label>
        <label class="block space-y-1.5">
          <span class="text-ink-300">Acts as</span>
          <select v-model="form.userId" class="input-field" required>
            <option v-for="u in usable" :key="u.id" :value="u.id">{{ u.username }} ({{ u.type }})</option>
          </select>
        </label>
        <label class="block space-y-1.5">
          <span class="text-ink-300">Expires</span>
          <select v-model="form.expires" class="input-field">
            <option v-for="[v, l] in EXPIRY" :key="v" :value="v">{{ l }}</option>
          </select>
        </label>
        <label class="flex items-center gap-2 text-ink-300">
          <input v-model="form.isActive" type="checkbox" class="h-4 w-4 accent-accent" />
          On straight away
        </label>
        <p v-if="formError" class="text-red-300">{{ formError }}</p>
      </form>
      <template #footer>
        <template v-if="made">
          <button class="btn-primary h-9 px-4 text-xs" @click="copy"><Icon v-if="copied" name="check" class="h-4 w-4" />{{ copied ? 'Copied' : 'Copy key' }}</button>
          <button class="btn-quiet h-9 px-4" @click="modal?.close()">Done</button>
        </template>
        <template v-else>
          <button type="submit" form="new-key" class="btn-primary h-9 px-4 text-xs" :disabled="busy === 'create' || !form.name.trim()">
            <Icon v-if="busy === 'create'" name="spinner" class="h-4 w-4 animate-spin" />Make key
          </button>
          <button class="btn-quiet h-9 px-4" @click="modal?.close()">Cancel</button>
        </template>
      </template>
    </Modal>
  </section>
</template>
