import { defineStore } from 'pinia'
import { reactive, watch } from 'vue'

const KEY = 'shelf.settings'

export interface Settings {
  /** Seconds for the back / forward skip buttons, arrow keys and media keys. */
  skipBack: number
  skipForward: number
  /** Start the next queued item automatically when one finishes. */
  autoplayQueue: boolean
  /** When a book in a series finishes with nothing queued: offer the next book, play it, or do nothing. */
  seriesNext: 'ask' | 'play' | 'off'
  /** Start a few seconds back after a pause, more the longer it was (see resumeRewind). */
  rewindOnResume: boolean
  /** On the Android app: shaking the phone near the end of the sleep timer starts it again. */
  shakeToExtend: boolean
  /** On the Android app: quiet stretches are skipped. */
  skipSilence: boolean
}

const DEFAULTS: Settings = { skipBack: 10, skipForward: 30, autoplayQueue: true, seriesNext: 'ask', rewindOnResume: true, shakeToExtend: true, skipSilence: false }

/** Preferences for this device, kept in localStorage. */
export const useSettings = defineStore('settings', () => {
  let saved: Partial<Settings> = {}
  try {
    saved = JSON.parse(localStorage.getItem(KEY) ?? '{}')
  } catch {
    /* ignore a corrupt value */
  }
  const settings = reactive<Settings>({ ...DEFAULTS, ...saved })
  watch(settings, (v) => localStorage.setItem(KEY, JSON.stringify(v)), { deep: true })

  function reset() {
    Object.assign(settings, DEFAULTS)
  }

  return { settings, reset }
})
