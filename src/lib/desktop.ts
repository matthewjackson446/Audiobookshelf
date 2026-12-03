import { ref, watch } from 'vue'
import { usePlayer } from '@/stores/player'

// Hooks for the Windows app (desktop/, a Tauri window around this site). In a browser nothing here does anything.
// The app drives the page through window.shelfDesktop (tray menu: play/pause, skips, mini player) and the page
// tells the app what's playing (tray tooltip) and when to leave the mini player.

type Invoke = (cmd: string, args?: Record<string, unknown>) => Promise<unknown>
const tauri = (window as unknown as { __TAURI__?: { core?: { invoke?: Invoke } } }).__TAURI__

/** Running inside the Windows app. */
export const isDesktop = !!tauri?.core?.invoke
/** The window is the small always-on-top mini player. */
export const mini = ref(false)

const invoke = (cmd: string, args?: Record<string, unknown>) => tauri?.core?.invoke?.(cmd, args).catch(() => {})

/** Ask the app to switch the window into or out of the mini player. */
export function setMini(on: boolean) {
  return invoke('set_mini', { on })
}

export function installDesktopHooks() {
  if (!isDesktop) return
  const player = usePlayer()
  ;(window as unknown as { shelfDesktop: unknown }).shelfDesktop = {
    toggle: () => player.session && player.toggle(),
    skip: (direction: number) => player.session && (direction < 0 ? player.skipBack() : player.skipForward()),
    setMini: (on: boolean) => (mini.value = on)
  }
  watch(
    () => (player.session ? `${player.session.displayTitle} · ${player.session.displayAuthor}` : null),
    (title) => invoke('now_playing', { title }),
    { immediate: true }
  )
}
