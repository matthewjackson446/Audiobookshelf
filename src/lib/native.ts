import { reactive, ref, watch } from 'vue'
import { abs } from '@/api/abs'
import { useAuth } from '@/stores/auth'
import { useDownloads } from '@/stores/downloads'
import { usePendingProgress } from '@/stores/pendingProgress'
import { usePlayer } from '@/stores/player'
import { useSettings } from '@/stores/settings'
import { nativeAudio, nativeReady, playerCommand, type NativeDownloadEvent, type NativeState } from './nativeBridge'

// Hooks for the Windows and Android apps (native/, a Tauri shell around this site). In a browser nothing here does
// anything. The app drives the page through window.shelfDesktop (tray menu, mini player, Android's media
// notification and lock screen) and the page tells the app what's playing.

type Invoke = (cmd: string, args?: Record<string, unknown>) => Promise<unknown>
const tauri = (window as unknown as { __TAURI__?: { core?: { invoke?: Invoke } } }).__TAURI__

/** Running inside the Windows or Android app. */
export const isNative = !!tauri?.core?.invoke
/** Running inside the Windows app (tray, mini player). */
export const isDesktop = isNative && !/Android/i.test(navigator.userAgent)
/** Running inside the Android app. */
export const isAndroid = isNative && !isDesktop
/**
 * Download links for the apps, from the latest GitHub release of the repository the web app was built for
 * (VITE_RELEASES_REPO; see the Dockerfile). Null when it wasn't set, or inside the apps themselves.
 */
const releasesRepo = (import.meta.env.VITE_RELEASES_REPO as string | undefined)?.trim()
export const appDownloads =
  releasesRepo && !isNative
    ? {
        android: `https://github.com/${releasesRepo}/releases/latest/download/Talevault-android.apk`,
        windows: `https://github.com/${releasesRepo}/releases/latest/download/Talevault-windows-installer.exe`,
        releases: `https://github.com/${releasesRepo}/releases/latest`,
        /** The app for the device this page is open on comes first. */
        thisDevice: /Android/i.test(navigator.userAgent) ? 'android' : /Windows/i.test(navigator.userAgent) ? 'windows' : null
      }
    : null

/** The window is the small always-on-top mini player. */
export const mini = ref(false)

/** Calls an app command; resolves to undefined in a browser, or when an older app doesn't have the command. */
const invoke = <T = unknown>(cmd: string, args?: Record<string, unknown>) =>
  (tauri?.core?.invoke?.(cmd, args).catch(() => undefined) ?? Promise.resolve(undefined)) as Promise<T | undefined>

/** Ask the app to switch the window into or out of the mini player. */
export function setMini(on: boolean) {
  return invoke('set_mini', { on })
}

/** Start moving the (borderless) mini player window with the mouse. */
export function dragWindow() {
  return invoke('drag_window')
}

/** Hide the window to the tray; playback carries on. */
export function hideWindow() {
  return invoke('hide_window')
}

export interface AppInfo {
  platform: string
  version: string
  /** This build can update itself from the project's releases. */
  updates: boolean
  /** Installed from Google Play, which updates it. Missing in older apps. */
  googlePlay?: boolean
  server: string | null
}

/** The app's version and update state, for the You page and the update banner. */
export const app = reactive({
  info: null as AppInfo | null,
  update: null as { version: string; notes?: string | null } | null,
  checking: false,
  installing: false,
  error: null as string | null,
  /** The user closed the banner for this version. */
  dismissed: localStorage.getItem('shelf.updateDismissed')
})

export async function checkForUpdate() {
  if (!app.info?.updates) return
  app.checking = true
  app.error = null
  try {
    app.update = (await tauri!.core!.invoke!('check_update')) as typeof app.update
  } catch (e) {
    app.error = String(e)
  } finally {
    app.checking = false
  }
}

/** Windows restarts into the new version; Android shows the system's install screen. */
export async function installUpdate() {
  app.installing = true
  app.error = null
  try {
    await tauri!.core!.invoke!('install_update')
  } catch (e) {
    app.error = String(e)
  } finally {
    app.installing = false
  }
}

export function dismissUpdate() {
  if (!app.update) return
  app.dismissed = app.update.version
  localStorage.setItem('shelf.updateDismissed', app.update.version)
}

/** Forget this server and go back to the app's setup page. */
export function changeServer() {
  return invoke('reset_server')
}

export const PRIVACY_POLICY = 'https://mattjackson.me/talevault-privacy'

/** The apps' privacy policy, in the browser. Apps from before they had the command open it in their own window. */
export async function openPrivacyPolicy() {
  try {
    await tauri!.core!.invoke!('open_privacy_policy')
  } catch {
    location.href = PRIVACY_POLICY
  }
}

/**
 * The Android app plays audio itself: pick up what it's playing, keep it told of the settings and the token, upload
 * progress it couldn't send, and move older downloads into its storage.
 */
function attachNativePlayer() {
  const player = usePlayer()
  const auth = useAuth()
  const downloads = useDownloads()
  const pending = usePendingProgress()
  void player.adoptNative()
  watch(() => JSON.stringify(player.nativeSettings()), () => void playerCommand('settings', player.nativeSettings()).catch(() => {}), { immediate: true })
  watch(
    () => auth.token,
    // Signed out (or never signed in here): the app forgets its copy of the token too.
    (token) => void (token ? playerCommand('token', { token, server: location.origin }) : playerCommand('signOut')).catch(() => {}),
    { immediate: true }
  )
  const takePending = async () => {
    const r = await playerCommand<{ pending: Record<string, { itemId: string; episodeId: string | null; currentTime: number; duration: number; isFinished: boolean; lastUpdate: number }> }>('takePending').catch(() => null)
    const all = Object.values(r?.pending ?? {})
    for (const p of all) pending.save({ ...p, episodeId: p.episodeId ?? null })
    if (all.length) void pending.flush()
  }
  void takePending()
  setInterval(takePending, 60 * 1000)
  document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && void takePending())
  void downloads.migrateToNative()
}

const UPDATE_CHECK_EVERY = 6 * 60 * 60 * 1000

export function installNativeHooks() {
  if (!isNative) return
  const player = usePlayer()
  const auth = useAuth()
  const { settings } = useSettings()
  ;(window as unknown as { shelfDesktop: unknown }).shelfDesktop = {
    toggle: () => player.session && player.toggle(),
    play: () => player.session && !player.playing && player.toggle(),
    pause: () => player.session && player.playing && player.toggle(),
    unplugged: () => player.session && player.unplugged(),
    extendSleep: () => player.extendSleep(),
    skip: (direction: number) => player.session && (direction < 0 ? player.skipBack() : player.skipForward()),
    seek: (time: number) => player.session && player.seek(time),
    setMini: (on: boolean) => (mini.value = on),
    cancelDownloads: () => Object.values(downloads.active).forEach((d) => d.controller.abort()),
    // From the Android app's own player and downloader (ShelfPlayer.kt, ServerApi.kt, Downloader.kt).
    nativeState: (st: NativeState) => player.applyNativeState(st),
    nativeToken: (token: string) => auth.setToken(token),
    nativeDownload: (e: NativeDownloadEvent) => downloads.nativeProgress(e)
  }

  // Downloads in progress: Android shows a notification with a progress bar (and keeps the app running in the
  // background until they finish); Windows shows progress on the taskbar button.
  const downloads = useDownloads()
  const items = () =>
    Object.entries(downloads.active).map(([key, d]) => ({ key, title: d.title || null, received: d.received, total: d.total }))
  let lastProgress = 0
  // Titles of downloads in progress, for the "Download failed" notification after they leave `active`.
  const endedTitles: Record<string, string> = {}
  watch(
    () => Object.keys(downloads.active),
    (now, before) => {
      // A download started or ended: report it straight away, with how the one that ended went.
      const ended = before.find((k) => !now.includes(k))
      const title = ended ? (downloads.index[ended]?.title ?? endedTitles[ended] ?? null) : null
      const finished = !ended
        ? undefined
        : downloads.index[ended]
          ? { title, ok: true, error: null }
          : downloads.errors[ended]
            ? { title, ok: false, error: downloads.errors[ended] }
            : undefined // cancelled
      lastProgress = Date.now()
      void invoke('download_state', { state: { items: items(), finished } })
    }
  )
  watch(
    () => Object.values(downloads.active).reduce((t, d) => t + d.received, 0),
    () => {
      for (const [key, d] of Object.entries(downloads.active)) if (d.title) endedTitles[key] = d.title
      if (Date.now() - lastProgress < 1000) return
      lastProgress = Date.now()
      void invoke('download_state', { state: { items: items() } })
    }
  )

  if (isDesktop) {
    // The window may already be the mini player when the page (re)loads, e.g. after a deploy updates it.
    void invoke('get_mini').then((on) => {
      if (on === true) mini.value = true
    })
    watch(
      () => (player.session ? `${player.session.displayTitle} · ${player.session.displayAuthor}` : null),
      (title) => invoke('now_playing', { title }),
      { immediate: true }
    )
  }

  if (isAndroid) void nativeReady.then((on) => on && attachNativePlayer())

  if (isAndroid) {
    // Mirror the player into Android's media notification and lock screen. Ordinary progress isn't sent:
    // Android moves the position along itself while playing. Seeks and any other change are.
    const state = (position: number) => {
      const s = player.session
      const cover = s ? abs.coverUrl(s.libraryItem, 512) : null
      return {
        title: s?.displayTitle ?? null,
        author: s?.displayAuthor ?? null,
        cover: cover ? new URL(cover, location.href).href : null,
        playing: player.playing,
        interrupted: player.interrupted,
        position,
        duration: player.duration,
        rate: player.rate,
        chapter: player.currentChapter?.title || null,
        chapterStart: player.currentChapter?.start ?? 0,
        chapterEnd: player.currentChapter?.end ?? 0,
        shake: settings.shakeToExtend && player.sleepEnding && player.playing
      }
    }
    let sent = { at: 0, time: 0 }
    const send = () => {
      sent = { at: Date.now(), time: player.currentTime }
      void invoke('media_state', { state: state(player.currentTime) })
    }
    watch(() => JSON.stringify(state(0)), () => !nativeAudio.available && send(), { immediate: true })
    watch(
      () => player.currentTime,
      (t) => {
        if (nativeAudio.available) return // the app's own player is the media session
        const expected = sent.time + (player.playing ? ((Date.now() - sent.at) / 1000) * player.rate : 0)
        if (player.session && Math.abs(t - expected) > 3) send()
      }
    )
  }

  void invoke<AppInfo>('app_info').then((info) => {
    if (!info) return
    app.info = info
    void checkForUpdate()
    setInterval(checkForUpdate, UPDATE_CHECK_EVERY)
  })
}
