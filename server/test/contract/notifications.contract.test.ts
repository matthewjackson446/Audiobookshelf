import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import type http from 'node:http'
import type net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { absDb, dualHarness } from './dual.js'

/**
 * Notifications (Apprise) and email to e-readers (SMTP) against the official server. mailServer.cjs runs a fake
 * Apprise API and SMTP server on the same ports inside the official server's container and here, so both servers keep
 * identical settings; what each one sends is compared. The official server's settings are put back afterwards.
 */
const enabled = !!absDb && process.env.CONTRACT_NOTIFICATIONS === '1'
const container = process.env.ABS_CONTAINER || 'shelf-e2e-abs'
const dockerEnv = { ...process.env, MSYS_NO_PATHCONV: '1' }
const docker = (...args: string[]) => execFileSync('docker', args, { env: dockerEnv, encoding: 'utf8' })
const HTTP_PORT = 38097
const SMTP_PORT = 32526
const APPRISE = `http://127.0.0.1:${HTTP_PORT}/notify`
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

interface Parsed {
  headers: Record<string, string>
  body: string
  attachments: { filename: string; data: Buffer }[]
  text: string
}

/** Enough MIME parsing to compare two messages: headers, the text or html part, and attachments. */
function parseMessage(raw: string): Parsed {
  const split = (part: string) => {
    const at = part.indexOf('\r\n\r\n')
    const head = part.slice(0, at).replace(/\r\n[ \t]+/g, ' ')
    const headers: Record<string, string> = {}
    for (const line of head.split('\r\n')) {
      const i = line.indexOf(':')
      if (i > 0) headers[line.slice(0, i).toLowerCase()] = line.slice(i + 1).trim()
    }
    return { headers, body: part.slice(at + 4) }
  }
  const decode = (headers: Record<string, string>, body: string) =>
    /base64/i.test(headers['content-transfer-encoding'] ?? '')
      ? Buffer.from(body.replace(/\s+/g, ''), 'base64')
      : /quoted-printable/i.test(headers['content-transfer-encoding'] ?? '')
        ? Buffer.from(body.replace(/=\r\n/g, '').replace(/=([0-9A-F]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16))), 'binary')
        : Buffer.from(body)
  const top = split(raw)
  const out: Parsed = { headers: top.headers, body: top.body, attachments: [], text: '' }
  const boundary = /boundary="?([^";]+)"?/.exec(top.headers['content-type'] ?? '')?.[1]
  const parts = boundary
    ? top.body
        .split(`--${boundary}`)
        .slice(1, -1)
        .map((p) => split(p.replace(/^\r\n/, '').replace(/\r\n$/, '')))
    : [top]
  for (const p of parts) {
    const disposition = p.headers['content-disposition'] ?? ''
    if (/attachment/i.test(disposition)) {
      const filename = /filename="([^"]*)"/.exec(disposition)?.[1] ?? decodeURIComponent(/filename\*=utf-8''([^;]*)/i.exec(disposition)?.[1] ?? '')
      out.attachments.push({ filename, data: decode(p.headers, p.body) })
    } else out.text = decode(p.headers, p.body).toString('utf8').trim()
  }
  return out
}

describe.skipIf(!enabled)('contract: notifications and email against the official server', () => {
  const h = dualHarness()
  const { theirs, mine, both, json, alias } = h
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'shelf-contract-notify-'))
  const myLog = path.join(tmp, 'log.jsonl')
  let servers: { apprise: http.Server; smtp: net.Server }
  let original: { notifications: any; email: any }

  const logOf = (side: 'theirs' | 'mine'): any[] => {
    const text = side === 'theirs' ? docker('exec', container, 'sh', '-c', 'cat /mailfix/log.jsonl 2>/dev/null || true') : fs.existsSync(myLog) ? fs.readFileSync(myLog, 'utf8') : ''
    return text
      .split('\n')
      .filter(Boolean)
      .map((l) => JSON.parse(l))
  }
  /** Runs fn, then returns what each fake server received meanwhile. */
  async function received<T>(fn: () => Promise<T>, settle = 300) {
    const before = { theirs: logOf('theirs').length, mine: logOf('mine').length }
    const result = await fn()
    await sleep(settle)
    return { result, t: logOf('theirs').slice(before.theirs), m: logOf('mine').slice(before.mine) }
  }

  beforeAll(async () => {
    docker('exec', container, 'sh', '-c', 'rm -rf /mailfix && mkdir -p /mailfix')
    docker('cp', path.resolve('test/contract/mailServer.cjs'), `${container}:/mailfix/mailServer.cjs`)
    docker('exec', '-d', container, 'sh', '-c', `node /mailfix/mailServer.cjs ${HTTP_PORT} ${SMTP_PORT} /mailfix/log.jsonl & echo $! > /mailfix/server.pid; wait`)
    const { createMailServers } = createRequire(import.meta.url)('./mailServer.cjs') as { createMailServers(log: string): { apprise: http.Server; smtp: net.Server } }
    servers = createMailServers(myLog)
    await new Promise<void>((r) => servers.apprise.listen(HTTP_PORT, '127.0.0.1', r))
    await new Promise<void>((r) => servers.smtp.listen(SMTP_PORT, '127.0.0.1', r))
    await sleep(500)
    original = {
      notifications: json(await theirs('GET', '/api/notifications')).settings,
      email: json(await theirs('GET', '/api/emails/settings')).settings
    }
    // Ours took the official server's settings, backupPath included: keep its backups in the test folder.
    expect((await mine('PATCH', '/api/backups/path', { path: path.join(tmp, 'backups') })).status).toBe(200)
  }, 60_000)

  afterAll(async () => {
    if (original) {
      const now = json(await theirs('GET', '/api/notifications')).settings
      for (const n of now.notifications) if (!original.notifications.notifications.some((o: any) => o.id === n.id)) await theirs('DELETE', `/api/notifications/${n.id}`)
      await theirs('PATCH', '/api/notifications', original.notifications)
      await theirs('PATCH', '/api/emails/settings', { ...original.email, ereaderDevices: undefined })
      await theirs('POST', '/api/emails/ereader-devices', { ereaderDevices: original.email.ereaderDevices })
    }
    try {
      docker('exec', container, 'sh', '-c', 'kill $(cat /mailfix/server.pid) 2>/dev/null; rm -rf /mailfix')
    } catch {
      /* already gone */
    }
    await new Promise((r) => (servers ? servers.apprise.close(r) : r(null)))
    await new Promise((r) => (servers ? servers.smtp.close(r) : r(null)))
    fs.rmSync(tmp, { recursive: true, force: true })
  })

  const settingsShape = (b: any) => ({ ...b, notifications: b.notifications.map((n: any) => ({ ...n, lastFiredAt: n.lastFiredAt ? 'time' : null, createdAt: 'time' })) })

  it('reads the event data and settings', async () => {
    await both('GET', '/api/notificationdata')
    await both('GET', '/api/notifications')
    await both('GET', '/api/notifications/nope/test')
    await both('DELETE', '/api/notifications/nope')
    await both('PATCH', '/api/notifications/nope', {})
  })

  it('creates notifications and sends them through Apprise', async () => {
    await both('PATCH', '/api/notifications', { appriseApiUrl: APPRISE, maxFailedAttempts: '2', maxNotificationQueue: null })
    await both('GET', '/api/notifications/test')
    // Each event holds the next back for notificationDelay (a second).
    await sleep(1100)
    // Without urls, or without an event: nothing is added.
    await both('POST', '/api/notifications', { eventName: '', urls: ['x://'] }, { shape: settingsShape })
    await both('POST', '/api/notifications', { eventName: 'onTest', urls: [] }, { shape: settingsShape })

    const created = await both(
      'POST',
      '/api/notifications',
      { eventName: 'onTest', urls: ['json://one', 'json://two'], titleTemplate: 'Hello from {{version}}', bodyTemplate: '{{ version }} body {{missing}}', enabled: true },
      { shape: (b) => ({ ...settingsShape(b), notifications: b.notifications.map((n: any) => ({ ...n, id: 'id', createdAt: 'time' })) }) }
    )
    const tTest = created.t.notifications.at(-1)
    const mTest = created.m.notifications.at(-1)
    alias(tTest.id, mTest.id, 'NOTIFICATION_TEST')
    expect(mTest.type).toBe(tTest.type)

    const fired = await received(() => both('GET', '/api/notifications/test'))
    expect(fired.t).toHaveLength(1)
    expect(fired.m).toEqual(fired.t)
    await sleep(1100)
    await both('GET', '/api/notifications', undefined, { shape: (b) => ({ ...b, settings: settingsShape(b.settings) }) })

    // A forced failure counts; reaching maxFailedAttempts disables the notification.
    const failed = await received(() => both('GET', '/api/notifications/test?fail=1'))
    expect([failed.t, failed.m]).toEqual([[], []])
    await sleep(1100)
    await both('GET', '/api/notifications/test?fail=1')
    await sleep(1100)
    const after = await both('GET', '/api/notifications', undefined, { shape: (b) => ({ ...b, settings: settingsShape(b.settings) }) })
    expect(after.m.settings.notifications.at(-1)).toMatchObject({ enabled: false, numConsecutiveFailedAttempts: 2, lastAttemptFailed: true, numTimesFired: 3 })

    // Re-enabling resets the failure counts; the single test uses the event's test data.
    const tPatched = await theirs('PATCH', `/api/notifications/${tTest.id}`, { id: tTest.id, enabled: true, urls: ['json://three'], titleTemplate: 'FAIL {{version}}' })
    const mPatched = await mine('PATCH', `/api/notifications/${mTest.id}`, { id: mTest.id, enabled: true, urls: ['json://three'], titleTemplate: 'FAIL {{version}}' })
    expect(h.normalise(settingsShape(json(mPatched)))).toEqual(h.normalise(settingsShape(json(tPatched))))
    const single = await received(() => both('GET', ['/api/notifications/' + tTest.id + '/test', '/api/notifications/' + mTest.id + '/test']))
    expect(single.result.tr.status).toBe(500)
    expect(single.m).toEqual(single.t)
  }, 30_000)

  it('notifies when a backup completes', async () => {
    const created = await both(
      'POST',
      '/api/notifications',
      { eventName: 'onBackupCompleted', urls: ['json://backup'], titleTemplate: 'Backup {{backupCount}}', bodyTemplate: 'Removed oldest: {{removedOldest}}', enabled: true },
      { shape: (b) => ({ ...settingsShape(b), notifications: b.notifications.map((n: any) => ({ ...n, id: 'id', lastFiredAt: n.lastFiredAt ? 'time' : null })) }) }
    )
    alias(created.t.notifications.at(-1).id, created.m.notifications.at(-1).id, 'NOTIFICATION_BACKUP')
    await sleep(1100)
    const r = await received(async () => {
      const t = json(await theirs('POST', '/api/backups'))
      const m = json(await mine('POST', '/api/backups'))
      return { t, m }
    }, 800)
    try {
      expect(r.m).toEqual(r.t)
      expect(r.t).toHaveLength(1)
    } finally {
      for (const b of r.result.t.backups) await theirs('DELETE', `/api/backups/${b.id}`)
      for (const b of r.result.m.backups) await mine('DELETE', `/api/backups/${b.id}`)
    }
  })

  it('manages email settings and sends a test email', async () => {
    await both('GET', '/api/emails/settings')
    await both('PATCH', '/api/emails/settings', {
      host: '127.0.0.1',
      port: String(SMTP_PORT),
      secure: 0,
      rejectUnauthorized: false,
      user: 'shelf',
      pass: 'secret',
      fromAddress: 'TaleVault Server <shelf@example.com>',
      testAddress: '',
      unknown: 'ignored'
    })
    const sent = await received(() => both('POST', '/api/emails/test'))
    expect(sent.t).toHaveLength(1)
    const [t, m] = [sent.t[0], sent.m[0]]
    expect({ ...m, data: undefined }).toEqual({ ...t, data: undefined })
    const tm = parseMessage(t.data)
    const mm = parseMessage(m.data)
    for (const header of ['from', 'to', 'subject', 'mime-version']) expect(mm.headers[header], header).toBe(tm.headers[header])
    expect(mm.text).toBe(tm.text)

    // A refused login fails the SMTP check.
    await both('PATCH', '/api/emails/settings', { user: 'wrong' })
    await both('POST', '/api/emails/test')
    await both('PATCH', '/api/emails/settings', { user: 'shelf', testAddress: 'reader@example.com' })
    const toTest = await received(() => both('POST', '/api/emails/test'))
    expect(toTest.m.map((x) => x.to)).toEqual(toTest.t.map((x) => x.to))
  })

  it('sends an ebook to an e-reader', async () => {
    await both('POST', '/api/emails/ereader-devices', {})
    await both('POST', '/api/emails/ereader-devices', { ereaderDevices: [{ name: 'Kindle' }] })
    await both('POST', '/api/emails/ereader-devices', {
      ereaderDevices: [
        { name: 'Kindle', email: 'kindle@example.com' },
        { name: 'Kobo', email: 'kobo@example.com', availabilityOption: 'specificUsers', users: [] },
        { name: 'Shared', email: 'shared@example.com', availabilityOption: 'userOrUp', users: ['x'] }
      ]
    })
    const ebook = h.items.ebook
    const audio = h.items.tale
    await both('POST', '/api/emails/send-ebook-to-device', { libraryItemId: ebook.id, deviceName: 'Nope' })
    await both('POST', '/api/emails/send-ebook-to-device', { libraryItemId: 'nope', deviceName: 'Kindle' })
    await both('POST', '/api/emails/send-ebook-to-device', { libraryItemId: audio.id, deviceName: 'Kindle' })
    const sent = await received(() => both('POST', '/api/emails/send-ebook-to-device', { libraryItemId: ebook.id, deviceName: 'Kindle' }), 800)
    expect(sent.t).toHaveLength(1)
    expect({ ...sent.m[0], data: undefined }).toEqual({ ...sent.t[0], data: undefined })
    const tm = parseMessage(sent.t[0].data)
    const mm = parseMessage(sent.m[0].data)
    for (const header of ['from', 'to', 'subject']) expect(mm.headers[header], header).toBe(tm.headers[header])
    expect(mm.text).toBe(tm.text)
    expect(mm.attachments.map((a) => a.filename)).toEqual(tm.attachments.map((a) => a.filename))
    expect(mm.attachments[0]!.data.equals(tm.attachments[0]!.data)).toBe(true)
  })

  it("updates a user's own e-readers", async () => {
    const me = h.rootId
    await both('POST', '/api/me/ereader-devices', { ereaderDevices: 'x' })
    await both('POST', '/api/me/ereader-devices', { ereaderDevices: [{ name: 'Mine', email: 'me@example.com' }] })
    await both('POST', '/api/me/ereader-devices', { ereaderDevices: [{ name: 'Kindle', email: 'me@example.com', availabilityOption: 'specificUsers', users: [me] }] })
    await both('POST', '/api/me/ereader-devices', { ereaderDevices: [{ name: 'Mine', email: 'me@example.com', availabilityOption: 'specificUsers', users: [me] }] })
    await both('GET', '/api/emails/settings')
    await both('POST', '/api/me/ereader-devices', { ereaderDevices: [] })
    await both('GET', '/api/emails/settings')
  })
})
