<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref, shallowRef } from 'vue'
import { getDocument, GlobalWorkerOptions, type PDFDocumentLoadingTask, type PDFDocumentProxy, type RenderTask } from 'pdfjs-dist'
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import Icon from '@/components/Icon.vue'

// PDF via pdf.js: one page at a time, fitted to the window, with zoom.
// The saved location is the page number, as the official client stores it. Emits relocate(page, fraction).
const props = defineProps<{ data: ArrayBuffer; start: string | null }>()
const emit = defineEmits<{ relocate: [location: string, fraction: number] }>()

GlobalWorkerOptions.workerSrc = workerUrl

const box = ref<HTMLDivElement | null>(null)
const canvas = ref<HTMLCanvasElement | null>(null)
const doc = shallowRef<PDFDocumentProxy | null>(null)
const page = ref(1)
const pages = ref(0)
const zoom = ref(1)
let task: RenderTask | null = null
let loading: PDFDocumentLoadingTask | null = null

async function render() {
  const d = doc.value
  if (!d || !canvas.value || !box.value) return
  task?.cancel()
  const p = await d.getPage(page.value)
  const base = p.getViewport({ scale: 1 })
  // Fit the whole page in the area, then apply zoom; render at device pixel ratio for sharp text.
  const fit = Math.min((box.value.clientWidth - 16) / base.width, (box.value.clientHeight - 16) / base.height)
  const viewport = p.getViewport({ scale: fit * zoom.value * devicePixelRatio })
  const c = canvas.value
  c.width = Math.floor(viewport.width)
  c.height = Math.floor(viewport.height)
  c.style.width = `${Math.floor(viewport.width / devicePixelRatio)}px`
  c.style.height = `${Math.floor(viewport.height / devicePixelRatio)}px`
  task = p.render({ canvas: c, viewport })
  await task.promise.catch(() => {}) // cancelled by a newer render
}

function show(n: number) {
  if (!pages.value) return
  page.value = Math.min(pages.value, Math.max(1, n))
  emit('relocate', String(page.value), pages.value > 1 ? (page.value - 1) / (pages.value - 1) : 1)
  render()
}

function setZoom(z: number) {
  zoom.value = Math.min(3, Math.max(0.5, z))
  render()
}

function onKey(e: KeyboardEvent) {
  if (e.key === 'ArrowLeft') show(page.value - 1)
  if (e.key === 'ArrowRight') show(page.value + 1)
}

const resize = new ResizeObserver(() => render())

onMounted(async () => {
  // pdf.js takes ownership of the buffer it is given; pass a copy so the original can be reopened.
  loading = getDocument({ data: new Uint8Array(props.data.slice(0)) })
  doc.value = await loading.promise
  pages.value = doc.value.numPages
  await nextTick()
  resize.observe(box.value!)
  show(Number(props.start) || 1)
  window.addEventListener('keyup', onKey)
})

onBeforeUnmount(() => {
  window.removeEventListener('keyup', onKey)
  resize.disconnect()
  task?.cancel()
  loading?.destroy() // also ends the worker
})
</script>

<template>
  <div class="flex min-h-0 flex-1 flex-col">
    <div class="flex items-center justify-between gap-2 border-b border-ink-800 px-3 py-1.5 text-sm">
      <div class="flex items-center gap-2">
        <button class="rounded-md p-1 text-ink-300 hover:bg-ink-800 disabled:opacity-30" :disabled="page <= 1" aria-label="Previous page" @click="show(page - 1)"><Icon name="prev" class="h-5 w-5" /></button>
        <span class="text-xs text-ink-300 tabular-nums" data-testid="pdf-page">Page {{ page }} of {{ pages || '…' }}</span>
        <button class="rounded-md p-1 text-ink-300 hover:bg-ink-800 disabled:opacity-30" :disabled="page >= pages" aria-label="Next page" @click="show(page + 1)"><Icon name="next" class="h-5 w-5" /></button>
      </div>
      <div class="flex items-center gap-1">
        <button class="rounded-md px-2 py-1 text-ink-300 hover:bg-ink-800" aria-label="Zoom out" @click="setZoom(zoom - 0.25)">−</button>
        <span class="w-12 text-center text-xs text-ink-500 tabular-nums">{{ Math.round(zoom * 100) }}%</span>
        <button class="rounded-md px-2 py-1 text-ink-300 hover:bg-ink-800" aria-label="Zoom in" @click="setZoom(zoom + 0.25)">+</button>
      </div>
    </div>
    <div ref="box" class="min-h-0 flex-1 overflow-auto">
      <canvas ref="canvas" class="mx-auto my-2 bg-white shadow-xl" />
    </div>
  </div>
</template>
