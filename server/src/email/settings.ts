// Talevault Server: an Audiobookshelf-compatible server.
// Ported from Audiobookshelf's EmailSettings (https://github.com/advplyr/audiobookshelf), GPL-3.0.
import type { Ctx } from '../context.js'
import { readSetting, writeSetting, type EreaderDevice } from '../db/settings.js'
import { areEquivalent } from '../scanner/abs.js'
import type { TransportOptions } from './smtp.js'

export interface EmailSettings {
  id: 'email-settings'
  host: string | null
  port: number
  secure: boolean
  rejectUnauthorized: boolean
  user: string | null
  pass: string | null
  testAddress: string | null
  fromAddress: string | null
  ereaderDevices: EreaderDevice[]
}

export function readEmailSettings(ctx: Ctx): EmailSettings {
  const s = readSetting<any>(ctx.db, 'email-settings')
  if (!s)
    return {
      id: 'email-settings',
      host: null,
      port: 465,
      secure: true,
      rejectUnauthorized: true,
      user: null,
      pass: null,
      testAddress: null,
      fromAddress: null,
      ereaderDevices: []
    }
  return {
    id: 'email-settings',
    host: s.host,
    port: s.port,
    secure: !!s.secure,
    // Added after v2.10.1: true when missing.
    rejectUnauthorized: s.rejectUnauthorized === undefined ? true : !!s.rejectUnauthorized,
    user: s.user,
    pass: s.pass,
    testAddress: s.testAddress,
    fromAddress: s.fromAddress,
    ereaderDevices: s.ereaderDevices?.map((d: EreaderDevice) => ({ ...d })) || []
  }
}

export function saveEmailSettings(ctx: Ctx, s: EmailSettings) {
  writeSetting(ctx.db, 'email-settings', s)
}

/** upstream's copyValue: '' and undefined become null; objects and arrays are copied. */
function copyValue(val: any): any {
  if (val === undefined || val === '') return null
  if (!val) return val
  if (typeof val !== 'object') return val
  if (Array.isArray(val)) return val.map(copyValue)
  const out: any = {}
  for (const key in val) out[key] = copyValue(val[key])
  return out
}

const isNullOrNaN = (v: unknown) => v === null || isNaN(v as number)

/** EmailSettings.update. Returns whether anything changed. */
export function updateEmailSettings(ctx: Ctx, s: EmailSettings, payload: any): boolean {
  if (!payload) return false
  if (payload.port !== undefined) payload.port = isNullOrNaN(payload.port) ? 465 : Number(payload.port)
  if (payload.secure !== undefined) payload.secure = !!payload.secure
  if (payload.rejectUnauthorized !== undefined) payload.rejectUnauthorized = !!payload.rejectUnauthorized
  if (payload.ereaderDevices !== undefined && !Array.isArray(payload.ereaderDevices)) payload.ereaderDevices = undefined
  if (payload.ereaderDevices?.length) {
    payload.ereaderDevices = payload.ereaderDevices
      .map((device: any) => {
        if (!device.name || !device.email) {
          ctx.log.error('[EmailSettings] Update ereader device is invalid')
          return null
        }
        if (!device.availabilityOption || !['adminOrUp', 'userOrUp', 'guestOrUp', 'specificUsers'].includes(device.availabilityOption)) device.availabilityOption = 'adminOrUp'
        if (device.availabilityOption === 'specificUsers' && !device.users?.length) device.availabilityOption = 'adminOrUp'
        if (device.availabilityOption !== 'specificUsers' && device.users?.length) device.users = []
        return device
      })
      .filter((d: unknown) => d)
  }
  let changed = false
  const json = s as unknown as Record<string, unknown>
  for (const key of Object.keys(json)) {
    if (key === 'id') continue
    if (payload[key] !== undefined && !areEquivalent(payload[key], json[key])) {
      json[key] = copyValue(payload[key])
      changed = true
    }
  }
  return changed
}

/** EmailSettings.getTransportObject. */
export function transportOptions(s: EmailSettings): TransportOptions {
  const o: TransportOptions = { host: s.host, secure: s.secure }
  // Only implicit TLS on port 465.
  if (s.port !== 465) o.secure = false
  if (s.port) o.port = s.port
  if (s.user && s.pass !== undefined) o.auth = { user: s.user, pass: s.pass ?? '' }
  if (!s.rejectUnauthorized) o.tls = { rejectUnauthorized: false }
  return o
}
