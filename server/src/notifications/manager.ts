// TaleVault Server: an Audiobookshelf-compatible server.
// Ported from Audiobookshelf's NotificationManager, NotificationSettings and Notification
// (https://github.com/advplyr/audiobookshelf), GPL-3.0. Changes: plain objects in the settings table; fetch for axios.
import { randomUUID } from 'node:crypto'
import { createRequire } from 'node:module'
import type { Ctx } from '../context.js'
import { readSetting, writeSetting } from '../db/settings.js'

const require = createRequire(import.meta.url)
interface EventData {
  name: string
  testData: Record<string, unknown>
}
export const notificationData = (require('../vendor/abs/notifications/data.cjs') as { notificationData: { events: EventData[] } }).notificationData

export interface Notification {
  id: string | null
  libraryId: string | null
  eventName: string
  urls: string[]
  titleTemplate: string
  bodyTemplate: string
  enabled: boolean
  type: string | null
  lastFiredAt: number | null
  lastAttemptFailed: boolean
  numConsecutiveFailedAttempts: number
  numTimesFired: number
  createdAt: number | null
}

export interface NotificationSettings {
  id: 'notification-settings'
  appriseType: string | undefined
  appriseApiUrl: string | null
  notifications: Notification[]
  maxFailedAttempts: number
  maxNotificationQueue: number
  notificationDelay: number
}

const isNullOrNaN = (v: unknown) => v === null || isNaN(v as number)

function notificationFrom(n: any): Notification {
  return {
    id: n.id,
    libraryId: n.libraryId || null,
    eventName: n.eventName,
    urls: n.urls || [],
    titleTemplate: n.titleTemplate || '',
    bodyTemplate: n.bodyTemplate || '',
    enabled: !!n.enabled,
    type: n.type || 'info',
    lastFiredAt: n.lastFiredAt || null,
    lastAttemptFailed: !!n.lastAttemptFailed,
    numConsecutiveFailedAttempts: n.numConsecutiveFailedAttempts || 0,
    numTimesFired: n.numTimesFired || 0,
    createdAt: n.createdAt
  }
}

/** The stored settings read as upstream's NotificationSettings constructor reads them (defaults when there are none). */
export function readNotificationSettings(ctx: Ctx): NotificationSettings {
  const s = readSetting<any>(ctx.db, 'notification-settings')
  if (!s)
    return { id: 'notification-settings', appriseType: 'api', appriseApiUrl: null, notifications: [], maxFailedAttempts: 5, maxNotificationQueue: 20, notificationDelay: 1000 }
  return {
    id: 'notification-settings',
    appriseType: s.appriseType,
    appriseApiUrl: s.appriseApiUrl || null,
    notifications: (s.notifications || []).map(notificationFrom),
    maxFailedAttempts: s.maxFailedAttempts || 5,
    maxNotificationQueue: s.maxNotificationQueue || 20,
    notificationDelay: s.notificationDelay || 1000
  }
}

export function saveNotificationSettings(ctx: Ctx, s: NotificationSettings) {
  writeSetting(ctx.db, 'notification-settings', s)
}

/** NotificationSettings.update: the Apprise URL and the two limits. Returns whether anything changed. */
export function updateNotificationSettings(s: NotificationSettings, payload: any): boolean {
  if (!payload) return false
  let changed = false
  if (payload.appriseApiUrl !== s.appriseApiUrl) {
    s.appriseApiUrl = payload.appriseApiUrl || null
    changed = true
  }
  const maxFailedAttempts = isNullOrNaN(payload.maxFailedAttempts) ? 5 : Number(payload.maxFailedAttempts)
  if (maxFailedAttempts !== s.maxFailedAttempts) {
    s.maxFailedAttempts = maxFailedAttempts
    changed = true
  }
  const maxNotificationQueue = isNullOrNaN(payload.maxNotificationQueue) ? 20 : Number(payload.maxNotificationQueue)
  if (maxNotificationQueue !== s.maxNotificationQueue) {
    s.maxNotificationQueue = maxNotificationQueue
    changed = true
  }
  return changed
}

/** NotificationSettings.createNotification (throws, as upstream, when urls is missing). */
export function createNotification(s: NotificationSettings, payload: any): boolean {
  if (!payload) return false
  if (!payload.eventName || !payload.urls.length) return false
  s.notifications.push({
    id: randomUUID(),
    libraryId: payload.libraryId || null,
    eventName: payload.eventName,
    urls: payload.urls,
    titleTemplate: payload.titleTemplate,
    bodyTemplate: payload.bodyTemplate,
    enabled: !!payload.enabled,
    type: payload.type || null,
    lastFiredAt: null,
    lastAttemptFailed: false,
    numConsecutiveFailedAttempts: 0,
    numTimesFired: 0,
    createdAt: Date.now()
  })
  return true
}

/** Notification.update via NotificationSettings.updateNotification. */
export function updateNotification(ctx: Ctx, s: NotificationSettings, payload: any): boolean {
  if (!payload) return false
  const n = s.notifications.find((x) => x.id === payload.id) as any
  if (!n) {
    ctx.log.error(`[NotificationSettings] updateNotification: Notification not found ${payload.id}`)
    return false
  }
  if (!n.enabled && payload.enabled) {
    n.lastFiredAt = null
    n.lastAttemptFailed = false
    n.numConsecutiveFailedAttempts = 0
  }
  let changed = false
  for (const key of ['libraryId', 'eventName', 'urls', 'titleTemplate', 'bodyTemplate', 'enabled', 'type']) {
    if (payload[key] === undefined) continue
    if (key === 'urls') {
      if (payload.urls.join(',') !== n.urls.join(',')) {
        n.urls = [...payload.urls]
        changed = true
      }
    } else if (payload[key] !== n[key]) {
      n[key] = payload[key]
      changed = true
    }
  }
  return changed
}

/** Notification.replaceVariablesInTemplate: each {{name}} with a truthy value is replaced (first occurrence each match). */
function fillTemplate(template: string, data: Record<string, unknown>) {
  const pattern = /{{ ?([a-zA-Z]+) ?}}/gm
  let out = template
  let match: RegExpExecArray | null
  while ((match = pattern.exec(template)) != null) {
    if (data[match[1]!]) out = out.replace(match[0], String(data[match[1]!]))
  }
  return out
}

export class NotificationManager {
  private sending = false
  private queue: { eventName: string; eventData: Record<string, unknown> }[] = []
  private timer: NodeJS.Timeout | null = null
  /** Read at startup and kept, as upstream's Database.notificationSettings (so a new notification's type stays as given until a restart). */
  settings: NotificationSettings

  constructor(private readonly ctx: Ctx) {
    this.settings = readNotificationSettings(ctx)
  }

  /** Re-reads the stored settings (after a backup is restored). */
  reload() {
    this.settings = readNotificationSettings(this.ctx)
  }

  save() {
    saveNotificationSettings(this.ctx, this.settings)
  }

  close() {
    if (this.timer) clearTimeout(this.timer)
  }

  private hasActive(s: NotificationSettings, eventName: string) {
    if (!s.appriseApiUrl) return false
    if (!s.notifications.some((n) => n.eventName === eventName && n.enabled)) {
      this.ctx.log.debug(`[NotificationManager] ${eventName}: No active notifications`)
      return false
    }
    return true
  }

  onPodcastEpisodeDownloaded(item: { id: string; libraryId: string }, podcast: any, episode: any) {
    if (!this.hasActive(this.settings, 'onPodcastEpisodeDownloaded')) return
    const library = this.ctx.db.prepare('SELECT name FROM libraries WHERE id = ?').get(item.libraryId) as { name: string } | undefined
    const list = (v: unknown) => (Array.isArray(v) ? v : []).join(', ')
    void this.triggerNotification('onPodcastEpisodeDownloaded', {
      libraryItemId: item.id,
      libraryId: item.libraryId,
      libraryName: library?.name || 'Unknown',
      mediaTags: list(podcast.tags),
      podcastTitle: podcast.title,
      podcastAuthor: podcast.author || '',
      podcastDescription: podcast.description || '',
      podcastGenres: list(podcast.genres),
      episodeId: episode.id,
      episodeTitle: episode.title,
      episodeSubtitle: episode.subtitle || '',
      episodeDescription: episode.description || ''
    })
  }

  onBackupCompleted(backup: { createdAt: number | null; fullPath: string | null; fileSize: number | null }, totalBackupCount: number, removedOldest: boolean) {
    if (!this.hasActive(this.settings, 'onBackupCompleted')) return
    void this.triggerNotification('onBackupCompleted', {
      completionTime: backup.createdAt,
      backupPath: backup.fullPath,
      backupSize: backup.fileSize,
      backupCount: totalBackupCount || 'Invalid',
      removedOldest: removedOldest || 'false'
    })
  }

  onBackupFailed(errorMsg: string) {
    if (!this.hasActive(this.settings, 'onBackupFailed')) return
    void this.triggerNotification('onBackupFailed', { errorMsg: errorMsg || 'Backup failed' })
  }

  onRSSFeedFailed(feedUrl: string | null, numFailed: number, title: string | null) {
    if (!this.hasActive(this.settings, 'onRSSFeedFailed')) return
    void this.triggerNotification('onRSSFeedFailed', { feedUrl, numFailed: numFailed || 0, title: title || 'Unknown Title' })
  }

  onRSSFeedDisabled(feedUrl: string | null, numFailed: number, title: string | null) {
    if (!this.hasActive(this.settings, 'onRSSFeedDisabled')) return
    void this.triggerNotification('onRSSFeedDisabled', { feedUrl, numFailed: numFailed || 0, title: title || 'Unknown Title' })
  }

  /** Sends an event to every enabled notification for it, one event at a time (the rest queue). */
  async triggerNotification(eventName: string, eventData: Record<string, unknown> = {}, intentionallyFail = false) {
    const settings = this.settings
    if (!settings.appriseApiUrl) return
    if (this.sending) {
      if (this.queue.length >= settings.maxNotificationQueue) this.ctx.log.warn(`[NotificationManager] Notification queue is full - ignoring event ${eventName}`)
      else this.queue.push({ eventName, eventData })
      return
    }
    this.sending = true
    for (const n of settings.notifications.filter((x) => x.eventName === eventName && x.enabled)) {
      this.ctx.log.debug(`[NotificationManager] triggerNotification: Sending ${eventName} notification ${n.id}`)
      const success = intentionallyFail ? false : await this.sendNotification(n, eventData)
      n.lastFiredAt = Date.now()
      n.lastAttemptFailed = !success
      n.numConsecutiveFailedAttempts = success ? 0 : n.numConsecutiveFailedAttempts + 1
      n.numTimesFired++
      if (!success) {
        if (n.numConsecutiveFailedAttempts >= settings.maxFailedAttempts) {
          this.ctx.log.error(`[NotificationManager] triggerNotification: ${n.eventName}/${n.id} reached max failed attempts`)
          n.enabled = false
        } else {
          this.ctx.log.error(`[NotificationManager] triggerNotification: ${n.eventName}/${n.id} ${n.numConsecutiveFailedAttempts} failed attempts`)
        }
      }
    }
    this.save()
    this.ctx.sockets.adminEmitter('notifications_updated', this.settings)
    // A pause between events, then the next queued one.
    this.timer = setTimeout(() => {
      this.sending = false
      const next = this.queue.shift()
      if (next) void this.triggerNotification(next.eventName, next.eventData)
    }, settings.notificationDelay)
    this.timer.unref()
  }

  sendTestNotification(n: Notification): Promise<boolean> | false {
    const event = notificationData.events.find((e) => e.name === n.eventName)
    if (!event) {
      this.ctx.log.error(`[NotificationManager] sendTestNotification: Event not found ${n.eventName}`)
      return false
    }
    return this.sendNotification(n, event.testData)
  }

  private async sendNotification(n: Notification, data: Record<string, unknown>): Promise<boolean> {
    const payload = { urls: n.urls, title: fillTemplate(n.titleTemplate, data), body: fillTemplate(n.bodyTemplate, data) }
    try {
      const res = await fetch(this.settings.appriseApiUrl!, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(6000)
      })
      if (!res.ok) throw new Error(`Request failed with status code ${res.status}`)
      this.ctx.log.debug(`[NotificationManager] sendNotification: ${n.eventName}/${n.id} response=${await res.text()}`)
      return true
    } catch (err) {
      this.ctx.log.error({ err }, `[NotificationManager] sendNotification: ${n.eventName}/${n.id} error`)
      return false
    }
  }
}
