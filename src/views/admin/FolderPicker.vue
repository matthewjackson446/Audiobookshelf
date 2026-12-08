<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { admin } from '@/api/admin'
import Icon from '@/components/Icon.vue'

// Browse the server's folders and pick one. The path can also be typed.
const emit = defineEmits<{ pick: [string]; cancel: [] }>()
const path = ref('')
const dirs = ref<{ path: string; dirname: string }[]>([])
const loading = ref(false)
const error = ref<string | null>(null)

onMounted(() => open(''))

async function open(p: string) {
  loading.value = true
  error.value = null
  try {
    const r = await admin.directories(p || undefined)
    dirs.value = r.directories.sort((a, b) => a.dirname.localeCompare(b.dirname))
    path.value = p
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e)
  } finally {
    loading.value = false
  }
}

/** The folder above; '' is the top. */
function parent(p: string) {
  const trimmed = p.replace(/\/+$/, '')
  const i = trimmed.lastIndexOf('/')
  if (i <= 0) return ''
  // A Windows server's drive root keeps its slash (C:/).
  return /^[A-Za-z]:$/.test(trimmed.slice(0, i)) ? `${trimmed.slice(0, i)}/` : trimmed.slice(0, i)
}
</script>

<template>
  <div class="space-y-2 rounded-lg border border-ink-700 p-3" data-testid="folder-picker">
    <form class="flex gap-2" @submit.prevent="open(path.trim())">
      <input v-model="path" class="input-field font-mono text-xs" placeholder="/" aria-label="Folder path" />
      <button type="submit" class="btn-quiet">Go</button>
    </form>
    <p v-if="error" class="text-xs text-red-300">{{ error }}</p>
    <ul class="max-h-56 overflow-y-auto rounded-md bg-ink-950/60 text-sm">
      <li v-if="path">
        <button type="button" class="flex w-full items-center gap-2 px-3 py-1.5 text-ink-300 hover:bg-ink-800" @click="open(parent(path))">
          <Icon name="chevronLeft" class="h-4 w-4" />Up
        </button>
      </li>
      <li v-if="loading" class="px-3 py-1.5 text-ink-500">Loading…</li>
      <li v-else-if="!dirs.length" class="px-3 py-1.5 text-ink-500">No folders here.</li>
      <li v-for="d in dirs" v-else :key="d.path">
        <button type="button" class="flex w-full items-center gap-2 px-3 py-1.5 text-left hover:bg-ink-800" @click="open(d.path)">
          <Icon name="folderPlus" class="h-4 w-4 shrink-0 text-ink-500" /><span class="truncate">{{ d.dirname }}</span>
        </button>
      </li>
    </ul>
    <div class="flex items-center gap-2">
      <span class="min-w-0 flex-1 truncate font-mono text-xs text-ink-500">{{ path || 'Pick a folder' }}</span>
      <button type="button" class="btn-quiet" @click="emit('cancel')">Cancel</button>
      <button type="button" class="btn-primary h-8 px-4 text-xs" :disabled="!path" @click="emit('pick', path.replace(/\/+$/, '') || '/')">Use this folder</button>
    </div>
  </div>
</template>
