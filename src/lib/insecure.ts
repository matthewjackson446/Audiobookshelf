// Browsers hold back some features on plain http:// pages (other than localhost), which is how a new server on a home
// network is usually opened. These work, or fail with a clear reason, either way.

/** A random ID. crypto.randomUUID() only exists on https pages; getRandomValues() is everywhere. */
export function uuid() {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID()
  const b = crypto.getRandomValues(new Uint8Array(16))
  b[6] = (b[6]! & 0x0f) | 0x40
  b[8] = (b[8]! & 0x3f) | 0x80
  const hex = [...b].map((x) => x.toString(16).padStart(2, '0')).join('')
  return hex.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5')
}

/** Copies text. The clipboard API only exists on https pages, so elsewhere copy from a hidden text box. */
export async function copyText(text: string) {
  if (navigator.clipboard) return navigator.clipboard.writeText(text)
  const focused = document.activeElement as HTMLElement | null
  const box = document.createElement('textarea')
  box.value = text
  box.readOnly = true
  box.style.cssText = 'position:fixed;opacity:0'
  // Inside an open dialog, only the dialog's own contents can be selected.
  ;(focused?.closest('dialog, [role="dialog"]') ?? document.body).append(box)
  box.select()
  const ok = document.execCommand('copy')
  box.remove()
  focused?.focus()
  if (!ok) throw new Error("Couldn't copy. Select the text and copy it yourself.")
}

/** Whether the browser can keep files for offline use. */
export const canStore = 'caches' in globalThis

const NO_CACHE = {
  match: async () => undefined,
  keys: async () => [],
  delete: async () => false,
  put: async () => {}
} as unknown as Cache

/** A cache, or one that is always empty where the browser has none. */
export const openCache = (name: string) => (canStore ? caches.open(name) : Promise.resolve(NO_CACHE))
