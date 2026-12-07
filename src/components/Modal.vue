<script setup lang="ts">
import { onMounted, ref } from 'vue'
import Icon from './Icon.vue'

// A modal dialog: mount it to open it (v-if), and it emits close. The body scrolls; the footer slot stays put.
defineProps<{ title: string; subtitle?: string; wide?: boolean }>()
const emit = defineEmits<{ close: [] }>()
const dialog = ref<HTMLDialogElement | null>(null)
const id = `modal-${Math.random().toString(36).slice(2)}`

onMounted(() => dialog.value?.showModal())
defineExpose({ close: () => dialog.value?.close() })
</script>

<template>
  <dialog
    ref="dialog"
    class="m-auto max-h-[min(44rem,calc(100dvh-2rem))] rounded-xl border border-ink-700 bg-ink-900 p-0 text-ink-100 shadow-2xl backdrop:bg-black/60"
    :class="wide ? 'w-[min(40rem,calc(100vw-2rem))]' : 'w-[min(28rem,calc(100vw-2rem))]'"
    :aria-labelledby="id"
    @close="emit('close')"
  >
    <div class="flex max-h-[inherit] flex-col">
      <header class="flex items-start justify-between gap-3 px-5 pt-5 pb-3">
        <div class="min-w-0">
          <h2 :id="id" class="text-lg font-semibold">{{ title }}</h2>
          <p v-if="subtitle" class="truncate text-sm text-ink-500">{{ subtitle }}</p>
        </div>
        <button type="button" class="rounded-full p-1 text-ink-500 hover:bg-ink-800 hover:text-ink-100" aria-label="Close" @click="dialog?.close()">
          <Icon name="close" class="h-5 w-5" />
        </button>
      </header>
      <div class="min-h-0 flex-1 overflow-y-auto px-5 pb-4"><slot /></div>
      <footer v-if="$slots.footer" class="flex flex-wrap items-center gap-2 border-t border-ink-800 px-5 py-3"><slot name="footer" /></footer>
    </div>
  </dialog>
</template>
