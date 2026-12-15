<script setup lang="ts">
import { computed } from 'vue'
import { app, dismissUpdate, installUpdate } from '@/lib/native'

// "A new version of the app is available" — Windows and Android apps only.
const shown = computed(() => app.update && app.dismissed !== app.update.version)
</script>

<template>
  <div v-if="shown" role="status" class="sticky top-0 z-20 flex flex-wrap items-center gap-x-3 gap-y-1 bg-accent/15 px-5 py-2 text-sm text-ink-100 backdrop-blur" data-testid="update-banner">
    <span>Talevault app {{ app.update!.version }} is available.</span>
    <span v-if="app.error" class="text-red-300">{{ app.error }}</span>
    <span class="ml-auto flex gap-2">
      <button class="rounded-full bg-accent px-3 py-1 text-xs font-medium text-ink-950 hover:bg-accent-strong disabled:opacity-50" :disabled="app.installing" @click="installUpdate">
        {{ app.installing ? 'Downloading…' : 'Update' }}
      </button>
      <button class="rounded-full px-3 py-1 text-xs text-ink-300 hover:bg-ink-800 hover:text-ink-100" @click="dismissUpdate">Later</button>
    </span>
  </div>
</template>
