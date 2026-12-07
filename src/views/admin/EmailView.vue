<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { admin, type AdminUser, type EmailSettings, type EreaderDevice } from '@/api/admin'
import Icon from '@/components/Icon.vue'
import Modal from '@/components/Modal.vue'

// Email: the server's outgoing mail, used to send ebooks to e-readers (Kindle and the like).
const settings = ref<EmailSettings | null>(null)
const form = ref({ host: '', port: 465, secure: true, rejectUnauthorized: true, user: '', pass: '', fromAddress: '', testAddress: '' })
const users = ref<AdminUser[]>([])
const loading = ref(true)
const error = ref<string | null>(null)
const busy = ref<string | null>(null)
const notice = ref<{ text: string; ok: boolean } | null>(null)
const showPass = ref(false)
const confirmDelete = ref<string | null>(null)

onMounted(async () => {
  try {
    const [s, u] = await Promise.all([admin.emailSettings(), admin.users()])
    setSettings(s)
    users.value = u
  } catch (e) {
    error.value = message(e)
  } finally {
    loading.value = false
  }
})

function setSettings(s: EmailSettings) {
  settings.value = s
  form.value = {
    host: s.host ?? '',
    port: s.port,
    secure: s.secure,
    rejectUnauthorized: s.rejectUnauthorized,
    user: s.user ?? '',
    pass: s.pass ?? '',
    fromAddress: s.fromAddress ?? '',
    testAddress: s.testAddress ?? ''
  }
}

function message(e: unknown) {
  return e instanceof Error ? e.message : String(e)
}

const dirty = computed(() => {
  const s = settings.value
  if (!s) return false
  const f = form.value
  return (
    f.host !== (s.host ?? '') ||
    Number(f.port) !== s.port ||
    f.secure !== s.secure ||
    f.rejectUnauthorized !== s.rejectUnauthorized ||
    f.user !== (s.user ?? '') ||
    f.pass !== (s.pass ?? '') ||
    f.fromAddress !== (s.fromAddress ?? '') ||
    f.testAddress !== (s.testAddress ?? '')
  )
})

async function save() {
  busy.value = 'save'
  error.value = null
  notice.value = null
  try {
    const f = form.value
    // Empty fields are stored as none.
    setSettings(await admin.updateEmailSettings({ ...f, port: Number(f.port) || 465 }))
    notice.value = { text: 'Saved.', ok: true }
  } catch (e) {
    error.value = message(e)
  } finally {
    busy.value = null
  }
}

async function sendTest() {
  busy.value = 'test'
  error.value = null
  notice.value = null
  try {
    await admin.testEmail()
    notice.value = { text: `Test email sent to ${settings.value?.testAddress || settings.value?.fromAddress}.`, ok: true }
  } catch (e) {
    notice.value = { text: `The test email wasn’t sent: ${message(e)}`, ok: false }
  } finally {
    busy.value = null
  }
}

// ---------- E-readers ----------

const WHO: [EreaderDevice['availabilityOption'], string][] = [
  ['adminOrUp', 'Admins'],
  ['userOrUp', 'Users and admins'],
  ['guestOrUp', 'Everyone, guests too'],
  ['specificUsers', 'Chosen accounts']
]
const devices = computed(() => settings.value?.ereaderDevices ?? [])
const editing = ref<{ original: string | null; device: EreaderDevice } | null>(null)
const deviceModal = ref<InstanceType<typeof Modal> | null>(null)
const deviceError = ref<string | null>(null)

function who(d: EreaderDevice) {
  if (d.availabilityOption === 'specificUsers') {
    const names = (d.users ?? []).map((id) => users.value.find((u) => u.id === id)?.username).filter(Boolean)
    return names.length ? names.join(', ') : 'Nobody yet'
  }
  return WHO.find(([v]) => v === (d.availabilityOption || 'adminOrUp'))?.[1] ?? ''
}

function openDevice(d?: EreaderDevice) {
  deviceError.value = null
  editing.value = {
    original: d?.name ?? null,
    device: d ? { ...d, availabilityOption: d.availabilityOption || 'adminOrUp', users: [...(d.users ?? [])] } : { name: '', email: '', availabilityOption: 'adminOrUp', users: [] }
  }
}

function toggleUser(id: string, on: boolean) {
  const d = editing.value!.device
  d.users = on ? [...(d.users ?? []), id] : (d.users ?? []).filter((u) => u !== id)
}

async function saveDevices(list: EreaderDevice[]) {
  const updated = await admin.updateEreaders(list)
  settings.value = { ...settings.value!, ereaderDevices: updated }
}

async function saveDevice() {
  const e = editing.value
  if (!e) return
  const d = { ...e.device, name: e.device.name.trim(), email: e.device.email.trim() }
  if (d.availabilityOption !== 'specificUsers') delete d.users
  if (devices.value.some((x) => x.name === d.name && x.name !== e.original)) {
    deviceError.value = 'There’s already an e-reader with that name.'
    return
  }
  busy.value = 'device'
  deviceError.value = null
  try {
    const rest = devices.value.filter((x) => x.name !== e.original)
    await saveDevices(e.original ? devices.value.map((x) => (x.name === e.original ? d : x)) : [...rest, d])
    deviceModal.value?.close()
  } catch (err) {
    deviceError.value = message(err)
  } finally {
    busy.value = null
  }
}

async function removeDevice(name: string) {
  busy.value = `delete-${name}`
  error.value = null
  try {
    await saveDevices(devices.value.filter((x) => x.name !== name))
    confirmDelete.value = null
  } catch (e) {
    error.value = message(e)
  } finally {
    busy.value = null
  }
}
</script>

<template>
  <section class="space-y-6" aria-labelledby="email-h">
    <div class="space-y-2">
      <h2 id="email-h" class="text-xl font-semibold">Email</h2>
      <p class="text-sm text-ink-500">The server emails ebooks to e-readers, such as a Kindle’s Send to Kindle address. It needs an outgoing mail (SMTP) account to send from.</p>
    </div>
    <p v-if="error" class="text-red-300" role="alert">{{ error }}</p>
    <p v-if="loading" class="text-ink-500">Loading…</p>
    <template v-else-if="settings">
      <form class="space-y-2" @submit.prevent="save">
        <h3 class="text-sm font-medium text-ink-300">Outgoing mail</h3>
        <div class="space-y-4 rounded-xl bg-ink-900 p-4 text-sm">
          <div class="grid gap-4 sm:grid-cols-[1fr_7rem]">
            <label class="block space-y-1.5">
              <span class="text-ink-300">Mail server</span>
              <input v-model="form.host" class="input-field" placeholder="smtp.gmail.com" autocomplete="off" />
            </label>
            <label class="block space-y-1.5">
              <span class="text-ink-300">Port</span>
              <input v-model.number="form.port" type="number" min="1" max="65535" class="input-field" />
            </label>
          </div>
          <div class="grid gap-4 sm:grid-cols-2">
            <label class="block space-y-1.5">
              <span class="text-ink-300">Username</span>
              <input v-model="form.user" class="input-field" autocomplete="off" />
            </label>
            <label class="block space-y-1.5">
              <span class="text-ink-300">Password</span>
              <span class="flex gap-2">
                <input v-model="form.pass" :type="showPass ? 'text' : 'password'" class="input-field min-w-0 flex-1" autocomplete="new-password" />
                <button type="button" class="btn-quiet" :aria-pressed="showPass" @click="showPass = !showPass">{{ showPass ? 'Hide' : 'Show' }}</button>
              </span>
            </label>
          </div>
          <div class="grid gap-4 sm:grid-cols-2">
            <label class="block space-y-1.5">
              <span class="text-ink-300">Send from</span>
              <input v-model="form.fromAddress" type="email" class="input-field" placeholder="shelf@example.com" />
            </label>
            <label class="block space-y-1.5">
              <span class="text-ink-300">Send tests to</span>
              <input v-model="form.testAddress" type="email" class="input-field" :placeholder="form.fromAddress || 'The send-from address'" />
            </label>
          </div>
          <div class="flex flex-wrap gap-x-6 gap-y-2">
            <label class="flex items-center gap-2 text-ink-300">
              <input v-model="form.secure" type="checkbox" class="h-4 w-4 accent-accent" />
              Encrypted from the start (SSL/TLS, usually port 465)
            </label>
            <label class="flex items-center gap-2 text-ink-300">
              <input v-model="form.rejectUnauthorized" type="checkbox" class="h-4 w-4 accent-accent" />
              Refuse servers with an untrusted certificate
            </label>
          </div>
          <p class="text-xs text-ink-500">With the first off, the connection switches to encryption (STARTTLS) where the mail server offers it, usually on port 587.</p>
          <div class="flex flex-wrap items-center gap-2 border-t border-ink-800 pt-4">
            <button class="btn-primary h-9 px-4 text-xs" :disabled="!!busy || !dirty">
              <Icon v-if="busy === 'save'" name="spinner" class="h-4 w-4 animate-spin" />Save
            </button>
            <button type="button" class="btn-quiet h-9 px-4" :disabled="!!busy || dirty || !settings.host" :title="dirty ? 'Save first' : ''" @click="sendTest">
              <Icon v-if="busy === 'test'" name="spinner" class="h-3.5 w-3.5 animate-spin" />Send a test email
            </button>
            <span v-if="notice" class="text-xs" :class="notice.ok ? 'text-emerald-400' : 'text-red-300'" role="status">{{ notice.text }}</span>
          </div>
        </div>
      </form>

      <div class="space-y-2">
        <div class="flex items-center justify-between gap-3">
          <h3 class="text-sm font-medium text-ink-300">E-readers</h3>
          <button class="btn-quiet" @click="openDevice()"><Icon name="plus" class="h-3.5 w-3.5" />Add e-reader</button>
        </div>
        <p v-if="!devices.length" class="text-sm text-ink-500">No e-readers yet. Add one, and ebooks get a Send to e-reader option for the accounts it allows.</p>
        <ul v-else class="divide-y divide-ink-800 rounded-xl bg-ink-900" data-testid="ereader-list">
          <li v-for="d in devices" :key="d.name" class="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center sm:gap-3">
            <div class="min-w-0 sm:flex-1">
              <p class="text-sm font-medium">{{ d.name }}</p>
              <p class="truncate text-xs text-ink-500">{{ d.email }} · {{ who(d) }}</p>
            </div>
            <div v-if="confirmDelete === d.name" class="flex items-center gap-2 text-xs">
              <span class="text-ink-300">Remove this e-reader?</span>
              <button class="btn-quiet border-red-500/40 text-red-300" :disabled="!!busy" @click="removeDevice(d.name)">Remove</button>
              <button class="btn-quiet" @click="confirmDelete = null">Keep</button>
            </div>
            <div v-else class="flex shrink-0 gap-2">
              <button class="btn-quiet" @click="openDevice(d)"><Icon name="edit" class="h-3.5 w-3.5" />Edit</button>
              <button class="icon-btn h-8 w-8" :aria-label="`Remove ${d.name}`" @click="confirmDelete = d.name"><Icon name="trash" class="h-4 w-4" /></button>
            </div>
          </li>
        </ul>
      </div>
    </template>

    <Modal v-if="editing" ref="deviceModal" :title="editing.original ? `Edit ${editing.original}` : 'Add e-reader'" @close="editing = null">
      <form id="ereader-form" class="space-y-4 text-sm" @submit.prevent="saveDevice">
        <label class="block space-y-1.5">
          <span class="text-ink-300">Name</span>
          <input v-model="editing.device.name" class="input-field" placeholder="Matt’s Kindle" required />
        </label>
        <label class="block space-y-1.5">
          <span class="text-ink-300">Its email address</span>
          <input v-model="editing.device.email" type="email" class="input-field" placeholder="name_abc123@kindle.com" required />
          <small class="block text-ink-500">For a Kindle, add the send-from address to its approved senders on Amazon.</small>
        </label>
        <label class="block space-y-1.5">
          <span class="text-ink-300">Who can send to it</span>
          <select v-model="editing.device.availabilityOption" class="input-field">
            <option v-for="[v, l] in WHO" :key="v" :value="v">{{ l }}</option>
          </select>
        </label>
        <fieldset v-if="editing.device.availabilityOption === 'specificUsers'" class="space-y-1.5">
          <legend class="sr-only">Accounts</legend>
          <label v-for="u in users" :key="u.id" class="flex items-center gap-2 text-ink-300">
            <input type="checkbox" class="h-4 w-4 accent-accent" :checked="editing.device.users?.includes(u.id)" @change="toggleUser(u.id, ($event.target as HTMLInputElement).checked)" />
            {{ u.username }}
          </label>
        </fieldset>
        <p v-if="deviceError" class="text-red-300">{{ deviceError }}</p>
      </form>
      <template #footer>
        <button type="submit" form="ereader-form" class="btn-primary h-9 px-4 text-xs" :disabled="busy === 'device'">
          <Icon v-if="busy === 'device'" name="spinner" class="h-4 w-4 animate-spin" />{{ editing.original ? 'Save' : 'Add e-reader' }}
        </button>
        <button class="btn-quiet h-9 px-4" @click="deviceModal?.close()">Cancel</button>
      </template>
    </Modal>
  </section>
</template>
