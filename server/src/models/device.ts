// Ported from Audiobookshelf (server/objects/DeviceInfo.js, server/models/Device.js), GPL-3.0.
import { randomUUID } from 'node:crypto'
import type { Db } from '../db/index.js'
import { parseJson, toDbDate } from '../db/values.js'
import { stripAllTags, type UAResult } from '../vendor/abs.js'

const FIELDS = [
  'id',
  'userId',
  'deviceId',
  'ipAddress',
  'browserName',
  'browserVersion',
  'osName',
  'osVersion',
  'deviceType',
  'clientVersion',
  'manufacturer',
  'model',
  'sdkVersion',
  'clientName',
  'deviceName'
] as const
type Field = (typeof FIELDS)[number]
const STRING_FIELDS: Field[] = ['deviceId', 'clientVersion', 'manufacturer', 'model', 'sdkVersion', 'clientName', 'deviceName']

/** What a client says about itself when it starts or syncs a session. */
export interface ClientDeviceInfo {
  deviceId?: string
  clientVersion?: string
  manufacturer?: string
  model?: string
  sdkVersion?: string | number
  clientName?: string
}

/** The device a playback session ran on, as upstream's DeviceInfo object. */
export class DeviceInfo {
  id: string | null = null
  userId: string | null = null
  deviceId: string | null = null
  ipAddress: string | null = null
  browserName: string | null = null
  browserVersion: string | null = null
  osName: string | null = null
  osVersion: string | null = null
  deviceType: string | null = null
  clientVersion: string | null = null
  manufacturer: string | null = null
  model: string | null = null
  sdkVersion: string | null = null
  clientName: string | null = null
  deviceName: string | null = null

  constructor(json?: Record<string, unknown> | null) {
    if (!json) return
    for (const key of FIELDS) {
      const v = json[key]
      if (v === undefined) continue
      ;(this as Record<Field, unknown>)[key] = STRING_FIELDS.includes(key) ? stripAllTags(v) : v
    }
  }

  /** Nulls are left out, as upstream. */
  toJSON(): Record<string, unknown> {
    const out: Record<string, unknown> = {}
    for (const key of FIELDS) {
      const v = this[key]
      if (v !== null && v !== undefined) out[key] = v
    }
    return out
  }

  get deviceDescription(): string {
    if (this.model) {
      if (this.sdkVersion) return `${this.model} SDK ${this.sdkVersion} / v${this.clientVersion}`
      return `${this.model} / v${this.clientVersion}`
    }
    return `${this.osName} ${this.osVersion} / ${this.browserName}`
  }

  static fromRequest(ip: string | null, ua: UAResult | null, client: ClientDeviceInfo | null | undefined, serverVersion: string, userId: string | null): DeviceInfo {
    const d = new DeviceInfo()
    d.id = randomUUID()
    d.userId = userId
    d.deviceId = client?.deviceId || d.id
    d.ipAddress = ip || null
    d.browserName = ua?.browser.name || null
    d.browserVersion = ua?.browser.version || null
    d.osName = ua?.os.name || null
    d.osVersion = ua?.os.version || null
    d.deviceType = ua?.device.type || null
    d.clientVersion = stripAllTags(client?.clientVersion) || serverVersion
    d.manufacturer = stripAllTags(client?.manufacturer) || null
    d.model = stripAllTags(client?.model) || null
    d.sdkVersion = typeof client?.sdkVersion === 'number' ? String(client.sdkVersion) : stripAllTags(client?.sdkVersion) || null
    d.clientName = stripAllTags(client?.clientName) || null
    if (d.sdkVersion) {
      if (!d.clientName) d.clientName = 'Abs Android'
      d.deviceName = `${d.manufacturer || 'Unknown'} ${d.model || ''}`
    } else if (d.model) {
      if (!d.clientName) d.clientName = 'Abs iOS'
      d.deviceName = `${d.manufacturer || 'Unknown'} ${d.model || ''}`
    } else if (d.osName && d.browserName) {
      if (!d.clientName) d.clientName = 'Abs Web'
      d.deviceName = `${d.osName} ${d.osVersion || 'N/A'} ${d.browserName}`
    } else if (!d.clientName) {
      d.clientName = 'Unknown'
    }
    return d
  }

  /** Copies changed fields from `other` (except the ids). True if anything changed. */
  update(other: DeviceInfo): boolean {
    const next = other.toJSON()
    const prev = this.toJSON()
    let changed = false
    for (const key in next) {
      if (key === 'id' || key === 'deviceId') continue
      if (next[key] !== prev[key]) {
        ;(this as Record<string, unknown>)[key] = next[key]
        changed = true
      }
    }
    for (const key in prev) {
      if (key === 'id' || key === 'deviceId') continue
      if (prev[key] && !next[key]) {
        ;(this as Record<string, unknown>)[key] = null
        changed = true
      }
    }
    return changed
  }
}

interface DeviceRow {
  id: string
  deviceId: string | null
  clientName: string | null
  clientVersion: string | null
  ipAddress: string | null
  deviceName: string | null
  deviceVersion: string | null
  extraData: string | null
  userId: string | null
}

export function deviceFromRow(row: DeviceRow): DeviceInfo {
  const extra = parseJson<Record<string, string>>(row.extraData, {})
  const android = row.clientName === 'Abs Android'
  return new DeviceInfo({
    id: row.id,
    deviceId: row.deviceId,
    userId: row.userId,
    ipAddress: row.ipAddress,
    browserName: extra.browserName || null,
    browserVersion: android ? null : row.deviceVersion || null,
    osName: extra.osName || null,
    osVersion: extra.osVersion || null,
    clientVersion: row.clientVersion || null,
    manufacturer: extra.manufacturer || null,
    model: extra.model || null,
    sdkVersion: android ? row.deviceVersion || null : null,
    clientName: row.clientName || null,
    deviceName: row.deviceName
  })
}

function toRowValues(d: DeviceInfo) {
  const extra: Record<string, string> = {}
  for (const k of ['manufacturer', 'model', 'osName', 'osVersion', 'browserName'] as const) if (d[k]) extra[k] = d[k]!
  return {
    id: d.id,
    deviceId: d.deviceId,
    clientName: d.clientName || null,
    clientVersion: d.clientVersion || null,
    ipAddress: d.ipAddress,
    deviceName: d.deviceName || null,
    deviceVersion: d.sdkVersion || d.browserVersion || null,
    userId: d.userId,
    extraData: JSON.stringify(extra)
  }
}

export const devices = {
  byId(db: Db, id: string | null): DeviceInfo | null {
    if (!id) return null
    const row = db.prepare('SELECT * FROM devices WHERE id = ?').get(id) as DeviceRow | undefined
    return row ? deviceFromRow(row) : null
  },
  byDeviceId(db: Db, deviceId: string): DeviceInfo | null {
    const row = db.prepare('SELECT * FROM devices WHERE deviceId = ? LIMIT 1').get(deviceId) as DeviceRow | undefined
    return row ? deviceFromRow(row) : null
  },
  create(db: Db, d: DeviceInfo): void {
    const v = toRowValues(d)
    const now = toDbDate()
    db.prepare(
      `INSERT INTO devices (id, deviceId, clientName, clientVersion, ipAddress, deviceName, deviceVersion, extraData, createdAt, updatedAt, userId)
       VALUES (@id, @deviceId, @clientName, @clientVersion, @ipAddress, @deviceName, @deviceVersion, @extraData, @now, @now, @userId)`
    ).run({ ...v, now })
  },
  update(db: Db, d: DeviceInfo): void {
    const v = toRowValues(d)
    db.prepare(
      `UPDATE devices SET deviceId = @deviceId, clientName = @clientName, clientVersion = @clientVersion, ipAddress = @ipAddress,
       deviceName = @deviceName, deviceVersion = @deviceVersion, extraData = @extraData, userId = @userId, updatedAt = @now WHERE id = @id`
    ).run({ ...v, now: toDbDate() })
  }
}
