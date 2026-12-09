import { reactive } from 'vue'

// The Android app's own audio player and downloader (native/…/ShelfPlayer.kt, Downloader.kt). On Android the page
// drives them instead of playing in an <audio> element, so playback, the sleep timer and progress sync carry on with
// the page in the background or closed. Kept apart from native.ts so the stores can use it without importing it.

type Invoke = (cmd: string, args?: Record<string, unknown>) => Promise<unknown>
const tauri = (window as unknown as { __TAURI__?: { core?: { invoke?: Invoke } } }).__TAURI__

/** From the app's app_info: this app plays audio natively. False in a browser, on Windows and in older apps. */
export const nativeAudio = reactive({ available: false })

/** Resolves once it's known whether this app plays audio natively (the app answers app_info at once). */
export const nativeReady: Promise<boolean> = tauri?.core?.invoke
  ? tauri.core
      .invoke('app_info')
      .then((info) => (nativeAudio.available = !!(info as { nativePlayer?: boolean } | null)?.nativePlayer))
      .catch(() => false)
  : Promise.resolve(false)

/** What the native player reports (ShelfPlayer.state()). */
export interface NativeState {
  loaded: boolean
  sessionId?: string
  itemId?: string
  episodeId?: string | null
  time?: number
  duration?: number
  playing?: boolean
  buffering?: boolean
  ended?: boolean
  rate?: number
  boost?: number
  /** Seconds left on the sleep timer, or null when it's off. */
  sleep?: number | null
  sleepChapter?: boolean
  error?: string | null
  /** Android stopped the player while the book sat paused in the background: play starts it again. */
  released?: boolean
}

/** A download's progress, from Downloader.kt. */
export interface NativeDownloadEvent {
  key: string
  received: number
  done?: boolean
  cancelled?: boolean
  error?: string
}

function call<T>(cmd: string, action: string, args?: Record<string, unknown>) {
  const invoke = tauri?.core?.invoke
  if (!invoke) return Promise.reject(new Error('Not in the app'))
  return invoke(cmd, { action, args: args ?? null }) as Promise<T>
}

/** A command for the native player: load, play, pause, seek, skip, rate, boost, settings, sleep, stop, state, … */
export const playerCommand = <T = Record<string, unknown>>(action: string, args?: Record<string, unknown>) => call<T>('native_player', action, args)

/** A command for native downloads: start, cancel, delete, list. */
export const downloadCommand = <T = Record<string, unknown>>(action: string, args?: Record<string, unknown>) => call<T>('native_download', action, args)
