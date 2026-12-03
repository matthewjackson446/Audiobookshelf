<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, shallowRef } from 'vue'
import ePub, { type Book, type Location, type NavItem, type Rendition } from 'epubjs'
import Icon from '@/components/Icon.vue'

// EPUB via epub.js: paginated, dark theme, adjustable text size and a contents list.
// Emits relocate(cfi, fraction) on every page turn.
const props = defineProps<{ data: ArrayBuffer; start: string | null }>()
const emit = defineEmits<{ relocate: [location: string, fraction: number] }>()

const FONT_KEY = 'shelf.readerFontSize'
const el = ref<HTMLDivElement | null>(null)
const book = shallowRef<Book | null>(null)
const rendition = shallowRef<Rendition | null>(null)
const toc = ref<NavItem[]>([])
const showToc = ref(false)
const fontSize = ref(Number(localStorage.getItem(FONT_KEY)) || 100)
const atStart = ref(true)
const atEnd = ref(false)
// Percentages need the locations list, which epub.js builds after opening.
let locationsReady = false
let lastCfi: string | null = null
let lastSection = 0

// Until then epub.js reports 0%, so a rough position is used instead: how far through the book's sections this
// one starts. The spot the book opened at is not re-saved, so a rough value never replaces an exact saved one.
function report(cfi: string, atEnd: boolean, section: number) {
  let f: number
  if (atEnd) f = 1
  else if (locationsReady) f = book.value!.locations.percentageFromCfi(cfi)
  else if (cfi === props.start) return
  else f = section / Math.max(1, (book.value!.spine as unknown as { length: number }).length)
  emit('relocate', cfi, Math.min(1, Math.max(0, f)))
}

onMounted(async () => {
  const b = ePub(props.data)
  book.value = b
  const r = b.renderTo(el.value!, { width: '100%', height: '100%', flow: 'paginated', spread: 'auto', allowScriptedContent: false })
  rendition.value = r
  r.themes.register('shelf', {
    body: { background: '#0e0e10 !important', color: '#e8e6e3 !important', 'line-height': '1.6' },
    'a, a:link, a:visited': { color: '#f5b041 !important' },
    'p, span, div, li, h1, h2, h3, h4, h5, h6, blockquote': { color: 'inherit !important', background: 'transparent !important' }
  })
  r.themes.select('shelf')
  r.themes.fontSize(`${fontSize.value}%`)
  r.on('relocated', (loc: Location) => {
    lastCfi = loc.start.cfi
    lastSection = loc.start.index
    atStart.value = !!loc.atStart
    atEnd.value = !!loc.atEnd
    report(loc.start.cfi, !!loc.atEnd, loc.start.index)
  })
  r.on('keyup', onKey) // keys pressed while the book's iframe has focus
  await r.display(props.start || undefined).catch(() => r.display())
  b.loaded.navigation.then((nav) => (toc.value = nav.toc))
  await b.locations.generate(1600)
  locationsReady = true
  if (lastCfi) report(lastCfi, atEnd.value, lastSection)
})

onBeforeUnmount(() => book.value?.destroy())

function onKey(e: KeyboardEvent) {
  if (e.key === 'ArrowLeft') rendition.value?.prev()
  if (e.key === 'ArrowRight') rendition.value?.next()
}
window.addEventListener('keyup', onKey)
onBeforeUnmount(() => window.removeEventListener('keyup', onKey))

function setFont(delta: number) {
  fontSize.value = Math.min(200, Math.max(70, fontSize.value + delta))
  localStorage.setItem(FONT_KEY, String(fontSize.value))
  rendition.value?.themes.fontSize(`${fontSize.value}%`)
}

function go(href: string) {
  showToc.value = false
  rendition.value?.display(href)
}
</script>

<template>
  <div class="relative flex min-h-0 flex-1 flex-col">
    <div class="flex items-center justify-between gap-2 border-b border-ink-800 px-3 py-1.5 text-sm">
      <button class="flex items-center gap-2 rounded-md px-2 py-1 text-ink-300 hover:bg-ink-800 hover:text-ink-100" :aria-expanded="showToc" @click="showToc = !showToc">
        <Icon name="list" class="h-4 w-4" /> Contents
      </button>
      <div class="flex items-center gap-1">
        <button class="rounded-md px-2 py-1 text-ink-300 hover:bg-ink-800" aria-label="Smaller text" @click="setFont(-10)">A−</button>
        <span class="w-12 text-center text-xs text-ink-500 tabular-nums">{{ fontSize }}%</span>
        <button class="rounded-md px-2 py-1 text-ink-300 hover:bg-ink-800" aria-label="Larger text" @click="setFont(10)">A+</button>
      </div>
    </div>

    <div class="relative flex min-h-0 flex-1 items-stretch">
      <button class="z-10 hidden w-14 shrink-0 items-center justify-center text-ink-500 hover:text-ink-100 disabled:opacity-20 sm:flex" :disabled="atStart" aria-label="Previous page" @click="rendition?.prev()">
        <Icon name="prev" class="h-6 w-6" />
      </button>
      <div ref="el" class="min-w-0 flex-1 px-4 py-6 sm:px-2" data-testid="epub-view" />
      <button class="z-10 hidden w-14 shrink-0 items-center justify-center text-ink-500 hover:text-ink-100 disabled:opacity-20 sm:flex" :disabled="atEnd" aria-label="Next page" @click="rendition?.next()">
        <Icon name="next" class="h-6 w-6" />
      </button>

      <nav v-if="showToc" class="absolute inset-y-0 left-0 z-20 w-80 max-w-full overflow-y-auto border-r border-ink-800 bg-ink-900 p-2 shadow-2xl" aria-label="Contents">
        <p v-if="!toc.length" class="p-3 text-sm text-ink-500">This book has no contents list.</p>
        <template v-for="t in toc" :key="t.id">
          <button class="block w-full truncate rounded-md px-3 py-2 text-left text-sm hover:bg-ink-800" @click="go(t.href)">{{ t.label.trim() }}</button>
          <button v-for="s in t.subitems ?? []" :key="s.id" class="block w-full truncate rounded-md py-1.5 pr-3 pl-7 text-left text-xs text-ink-300 hover:bg-ink-800" @click="go(s.href)">{{ s.label.trim() }}</button>
        </template>
      </nav>
    </div>

    <!-- Phones: tap the left or right edge to turn pages. -->
    <div class="flex border-t border-ink-800 sm:hidden">
      <button class="flex-1 py-3 text-sm text-ink-300 disabled:opacity-30" :disabled="atStart" aria-label="Previous page" @click="rendition?.prev()">‹ Previous</button>
      <button class="flex-1 py-3 text-sm text-ink-300 disabled:opacity-30" :disabled="atEnd" aria-label="Next page" @click="rendition?.next()">Next ›</button>
    </div>
  </div>
</template>
