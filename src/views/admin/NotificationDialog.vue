<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { admin, type AdminLibrary, type AppNotification, type NotificationDraft, type NotificationEvent, type NotificationSettings } from '@/api/admin'
import Icon from '@/components/Icon.vue'
import Modal from '@/components/Modal.vue'

// Makes or edits a notification: the event, where it goes, and what it says.
const props = defineProps<{ notification: AppNotification | null; events: NotificationEvent[]; libraries: AdminLibrary[]; label: (name: string) => string }>()
const emit = defineEmits<{ close: []; saved: [settings: NotificationSettings] }>()
const modal = ref<InstanceType<typeof Modal> | null>(null)
const busy = ref(false)
const error = ref<string | null>(null)

// Test is only offered on the list page, where the Apprise address is known; it isn't an event to subscribe to.
const choices = computed(() => props.events.filter((e) => e.name !== 'onTest'))
const n = props.notification
const first = choices.value[0]
const form = ref<NotificationDraft & { urlText: string }>({
  eventName: n?.eventName ?? first?.name ?? '',
  libraryId: n?.libraryId ?? null,
  urls: n?.urls ?? [],
  urlText: (n?.urls ?? []).join('\n'),
  titleTemplate: n?.titleTemplate ?? first?.defaults.title ?? '',
  bodyTemplate: n?.bodyTemplate ?? first?.defaults.body ?? '',
  enabled: n?.enabled ?? true,
  type: n?.type ?? 'info'
})

const event = computed(() => props.events.find((e) => e.name === form.value.eventName))
const libraryChoices = computed(() => props.libraries.filter((l) => !event.value?.libraryMediaType || l.mediaType === event.value.libraryMediaType))
const urls = computed(() =>
  form.value.urlText
    .split('\n')
    .map((u) => u.trim())
    .filter(Boolean)
)

// A new event brings its own wording, unless the old wording was changed by hand.
watch(
  () => form.value.eventName,
  (name, old) => {
    const before = props.events.find((e) => e.name === old)
    const now = props.events.find((e) => e.name === name)
    if (!now) return
    if (!before || form.value.titleTemplate === before.defaults.title) form.value.titleTemplate = now.defaults.title
    if (!before || form.value.bodyTemplate === before.defaults.body) form.value.bodyTemplate = now.defaults.body
    if (!now.requiresLibrary) form.value.libraryId = null
    else if (form.value.libraryId && !libraryChoices.value.some((l) => l.id === form.value.libraryId)) form.value.libraryId = null
  }
)

const lastField = ref<'title' | 'body'>('body')
const titleInput = ref<HTMLInputElement | null>(null)
const bodyInput = ref<HTMLTextAreaElement | null>(null)

/** Puts {{variable}} where the cursor was in the title or body. */
function insert(v: string) {
  const el = lastField.value === 'title' ? titleInput.value : bodyInput.value
  const key = lastField.value === 'title' ? 'titleTemplate' : 'bodyTemplate'
  const text = form.value[key]
  const at = el?.selectionStart ?? text.length
  const end = el?.selectionEnd ?? at
  const token = `{{${v}}}`
  form.value[key] = text.slice(0, at) + token + text.slice(end)
  requestAnimationFrame(() => {
    el?.focus()
    el?.setSelectionRange(at + token.length, at + token.length)
  })
}

async function save() {
  if (!urls.value.length || !form.value.eventName) return
  busy.value = true
  error.value = null
  const { urlText: _, ...draft } = form.value
  const body: NotificationDraft = { ...draft, urls: urls.value }
  try {
    const settings = n ? await admin.updateNotification(n.id, body) : await admin.createNotification(body)
    emit('saved', settings)
    modal.value?.close()
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e)
  } finally {
    busy.value = false
  }
}

const TYPES = [
  ['info', 'Information'],
  ['success', 'Success'],
  ['warning', 'Warning'],
  ['failure', 'Failure']
] as const
</script>

<template>
  <Modal ref="modal" :title="n ? `Edit ${label(n.eventName)}` : 'New notification'" wide @close="emit('close')">
    <form id="notification-form" class="space-y-4 text-sm" @submit.prevent="save">
      <label class="block space-y-1.5">
        <span class="text-ink-300">When</span>
        <select v-model="form.eventName" class="input-field">
          <option v-for="e in choices" :key="e.name" :value="e.name">{{ label(e.name) }}</option>
        </select>
        <small v-if="event" class="block text-ink-500">{{ event.description }}.</small>
      </label>
      <label v-if="event?.requiresLibrary" class="block space-y-1.5">
        <span class="text-ink-300">Library</span>
        <select v-model="form.libraryId" class="input-field">
          <option :value="null">Any {{ event.libraryMediaType === 'podcast' ? 'podcast ' : '' }}library</option>
          <option v-for="l in libraryChoices" :key="l.id" :value="l.id">{{ l.name }}</option>
        </select>
      </label>
      <label class="block space-y-1.5">
        <span class="text-ink-300">Send to</span>
        <textarea v-model="form.urlText" rows="3" class="input-field font-mono text-xs" placeholder="discord://webhook_id/webhook_token" required />
        <small class="block text-ink-500">
          Apprise URLs, one per line.
          <a href="https://github.com/caronc/apprise#supported-notifications" target="_blank" rel="noopener" class="text-accent hover:underline">Which services and how to write them</a>.
        </small>
      </label>
      <label class="block space-y-1.5">
        <span class="text-ink-300">Title</span>
        <input ref="titleInput" v-model="form.titleTemplate" class="input-field" @focus="lastField = 'title'" />
      </label>
      <label class="block space-y-1.5">
        <span class="text-ink-300">Message</span>
        <textarea ref="bodyInput" v-model="form.bodyTemplate" rows="4" class="input-field" @focus="lastField = 'body'" />
      </label>
      <div v-if="event?.variables.length" class="space-y-1.5">
        <p class="text-xs text-ink-500">Click to add a detail to the {{ lastField === 'title' ? 'title' : 'message' }}:</p>
        <div class="flex flex-wrap gap-1.5">
          <button v-for="v in event.variables" :key="v" type="button" class="rounded-full bg-ink-800 px-2.5 py-1 font-mono text-[11px] text-ink-300 hover:bg-ink-700 hover:text-ink-100" @mousedown.prevent @click="insert(v)">
            {{ v }}
          </button>
        </div>
      </div>
      <div class="flex flex-wrap items-center gap-4">
        <label class="flex items-center gap-2 text-ink-300">
          <span>Kind</span>
          <select v-model="form.type" class="input-field w-auto!">
            <option v-for="[v, l] in TYPES" :key="v" :value="v">{{ l }}</option>
          </select>
        </label>
        <label class="flex items-center gap-2 text-ink-300">
          <input v-model="form.enabled" type="checkbox" class="h-4 w-4 accent-accent" />
          On
        </label>
      </div>
      <p v-if="error" class="text-red-300">{{ error }}</p>
    </form>
    <template #footer>
      <button type="submit" form="notification-form" class="btn-primary h-9 px-4 text-xs" :disabled="busy || !urls.length">
        <Icon v-if="busy" name="spinner" class="h-4 w-4 animate-spin" />{{ n ? 'Save' : 'Add notification' }}
      </button>
      <button class="btn-quiet h-9 px-4" @click="modal?.close()">Cancel</button>
    </template>
  </Modal>
</template>
