<script setup lang="ts">
import { computed, nextTick, onMounted, ref } from 'vue'

// Tags or genres across every library: filter, rename (or merge into another), delete.
const props = defineProps<{
  noun: string
  load: () => Promise<string[]>
  rename: (from: string, to: string) => Promise<{ merged: boolean; numItemsUpdated: number }>
  remove: (value: string) => Promise<{ numItemsUpdated: number }>
}>()

const values = ref<string[]>([])
const loading = ref(true)
const error = ref<string | null>(null)
const notice = ref<string | null>(null)
const filter = ref('')
const editing = ref<string | null>(null)
const newName = ref('')
const confirmDelete = ref<string | null>(null)
const busy = ref(false)

const shown = computed(() => {
  const q = filter.value.trim().toLowerCase()
  return q ? values.value.filter((v) => v.toLowerCase().includes(q)) : values.value
})
const merging = computed(() => {
  const n = newName.value.trim()
  return !!n && n !== editing.value && values.value.includes(n)
})
const items = (n: number) => `${n} ${n === 1 ? 'item' : 'items'}`

onMounted(load)

async function load() {
  try {
    values.value = await props.load()
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e)
  } finally {
    loading.value = false
  }
}

async function startEdit(v: string) {
  editing.value = v
  newName.value = v
  confirmDelete.value = null
  await nextTick()
  document.getElementById(`rename-${props.noun}`)?.focus()
}

async function save() {
  const from = editing.value
  const to = newName.value.trim()
  if (!from || !to || to === from) return (editing.value = null)
  busy.value = true
  error.value = null
  try {
    const r = await props.rename(from, to)
    notice.value = `${r.merged ? `Merged “${from}” into “${to}”` : `Renamed “${from}” to “${to}”`} on ${items(r.numItemsUpdated)}.`
    editing.value = null
    values.value = await props.load()
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e)
  } finally {
    busy.value = false
  }
}

async function remove(v: string) {
  busy.value = true
  error.value = null
  try {
    const r = await props.remove(v)
    notice.value = `Removed “${v}” from ${items(r.numItemsUpdated)}.`
    confirmDelete.value = null
    values.value = values.value.filter((x) => x !== v)
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e)
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <div class="space-y-3">
    <div class="flex items-center gap-3">
      <input v-if="values.length" v-model="filter" type="search" class="input-field max-w-xs" :placeholder="`Filter ${values.length} ${noun}s`" :aria-label="`Filter ${noun}s`" />
      <p v-if="notice" class="text-sm text-emerald-300" role="status">{{ notice }}</p>
    </div>
    <p v-if="error" class="text-red-300" role="alert">{{ error }}</p>
    <p v-if="loading" class="text-ink-500">Loading…</p>
    <p v-else-if="!values.length" class="text-ink-500">No item has a {{ noun }} yet.</p>
    <p v-else-if="!shown.length" class="text-ink-500">No {{ noun }} matches.</p>
    <ul v-else class="max-h-96 divide-y divide-ink-800 overflow-y-auto rounded-xl bg-ink-900" :data-testid="`${noun}-list`">
      <li v-for="v in shown" :key="v" class="flex min-h-12 flex-wrap items-center gap-2 px-4 py-2">
        <form v-if="editing === v" class="flex flex-1 flex-wrap items-center gap-2" @submit.prevent="save">
          <input :id="`rename-${noun}`" v-model="newName" class="input-field min-w-0 flex-1 py-1.5!" :aria-label="`New name for ${v}`" @keydown.esc="editing = null" />
          <button class="btn-primary" :disabled="busy || !newName.trim()">{{ merging ? 'Merge' : 'Rename' }}</button>
          <button type="button" class="btn-quiet" @click="editing = null">Cancel</button>
          <p v-if="merging" class="w-full text-xs text-amber-300">“{{ newName.trim() }}” already exists: items with “{{ v }}” get it instead.</p>
        </form>
        <template v-else>
          <span class="min-w-0 flex-1 truncate text-sm">{{ v }}</span>
          <template v-if="confirmDelete === v">
            <span class="text-xs text-ink-300">Remove from every item?</span>
            <button class="btn-quiet border-red-500/40 text-red-300" :disabled="busy" @click="remove(v)">Remove</button>
            <button class="btn-quiet" @click="confirmDelete = null">Keep</button>
          </template>
          <template v-else>
            <button class="btn-quiet" @click="startEdit(v)">Rename</button>
            <button class="btn-quiet" @click="(confirmDelete = v), (editing = null)">Delete</button>
          </template>
        </template>
      </li>
    </ul>
  </div>
</template>
