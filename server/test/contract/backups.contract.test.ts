import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { absDb, dualHarness } from './dual.js'

const require = createRequire(import.meta.url)
const StreamZip = require('../../src/vendor/abs/scan/nodeStreamZip.cjs') as {
  async: new (o: { file: string }) => { entries(): Promise<Record<string, { size: number }>>; entryData(n: string): Promise<Buffer>; close(): Promise<void> }
}

/**
 * Backups and cache purges against the official server: listing, creating, downloading (the zip's layout and details),
 * uploading good and bad files, the backup path, deleting, and restoring the official server's backup on ours.
 * Everything created on the official server is removed again.
 */
const enabled = !!absDb && process.env.CONTRACT_BACKUPS === '1'

describe.skipIf(!enabled)('contract: backups against the official server', () => {
  const h = dualHarness()
  const { theirs, mine, both, json } = h
  const created: string[] = []
  let ourBackup: any
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'shelf-contract-backups-'))

  beforeAll(async () => {
    // Ours took the official server's settings, backupPath (/metadata/backups) included: keep its backups in the
    // test folder instead.
    const r = await mine('PATCH', '/api/backups/path', { path: path.join(tmp, 'backups') })
    expect(r.status).toBe(200)
  })

  afterAll(async () => {
    for (const id of created) await theirs('DELETE', `/api/backups/${id}`)
    // An upload with a listed backup's id replaces it in the list but leaves its file: remove those too.
    for (const id of created)
      execFileSync('docker', ['exec', process.env.ABS_CONTAINER || 'shelf-e2e-abs', 'rm', '-f', `/metadata/backups/${id}.audiobookshelf`], {
        env: { ...process.env, MSYS_NO_PATHCONV: '1' }
      })
    fs.rmSync(tmp, { recursive: true, force: true })
  })

  /** A multipart body with one file field, as a browser sends it. */
  function multipart(name: string, data: Buffer, field = 'file') {
    const boundary = '----shelfcontract' + Math.random().toString(16).slice(2)
    const body = Buffer.concat([
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${field}"; filename="${name}"\r\nContent-Type: application/octet-stream\r\n\r\n`),
      data,
      Buffer.from(`\r\n--${boundary}--\r\n`)
    ])
    return { body, headers: { 'content-type': `multipart/form-data; boundary=${boundary}` } }
  }
  async function upload(name: string, data: Buffer, field = 'file') {
    const { body, headers } = multipart(name, data, field)
    const t = await theirs('POST', '/api/backups/upload', body, headers)
    const m = await mine('POST', '/api/backups/upload', body, headers)
    return { t, m }
  }
  /** A backup entry with what differs between servers (its folder and size) taken out. */
  const shape = (b: any) => ({ ...b, backupDirPath: 'dir', fullPath: path.basename(b.fullPath), fileSize: typeof b.fileSize, createdAt: typeof b.createdAt })
  const shapeList = (body: any) => ({ ...body, backups: body.backups.map(shape).sort((a: any, b: any) => a.id.localeCompare(b.id)) })
  async function zipOf(buf: Buffer, name: string) {
    const file = path.join(tmp, name)
    fs.writeFileSync(file, buf)
    const zip = new StreamZip.async({ file })
    const entries = Object.keys(await zip.entries())
    const details = (await zip.entryData('details')).toString('utf8').split('\n')
    await zip.close()
    return { entries, details }
  }

  it('admins only, unknown ids and an empty list', async () => {
    const t = json(await theirs('GET', '/api/backups'))
    const m = json(await mine('GET', '/api/backups'))
    expect(Object.keys(m)).toEqual(Object.keys(t))
    expect(m.backups).toEqual(t.backups)
    expect(m.backupPathEnvSet).toBe(t.backupPathEnvSet)
    expect(path.basename(m.backupLocation)).toBe(path.basename(t.backupLocation))
    await both('GET', '/api/backups/nope/download')
    await both('DELETE', '/api/backups/nope')
    await both('GET', '/api/backups/nope/apply')
  })

  it('creates, lists and downloads a backup', async () => {
    const t = await theirs('POST', '/api/backups')
    const m = await mine('POST', '/api/backups')
    expect(m.status).toBe(t.status)
    const tl = json(t)
    const ml = json(m)
    for (const b of tl.backups) created.push(b.id)
    expect(shapeList(ml)).toEqual(shapeList(tl))
    const tb = tl.backups[0]
    const mb = ml.backups[0]
    ourBackup = mb
    expect(mb.id).toMatch(/^\d{4}-\d\d-\d\dT\d{4}$/)
    expect(mb.filename).toBe(`${mb.id}.audiobookshelf`)

    const listed = await both('GET', '/api/backups', undefined, { shape: (b) => ({ ...shapeList(b), backupLocation: path.basename(b.backupLocation) }) })
    expect(listed.m.backups).toHaveLength(1)

    const td = await theirs('GET', `/api/backups/${tb.id}/download`)
    const md = await mine('GET', `/api/backups/${mb.id}/download`)
    expect(md.status).toBe(td.status)
    for (const header of ['content-disposition', 'content-type', 'accept-ranges']) expect(md.headers[header], header).toBe(td.headers[header])
    expect(Number(md.headers['content-length'])).toBe(mb.fileSize)
    const tz = await zipOf(td.body, 'theirs.zip')
    const mz = await zipOf(md.body, 'mine.zip')
    const top = (entries: string[]) => [...new Set(entries.map((e) => e.split('/')[0] + (e.includes('/') ? '/' : '')))].sort()
    // The metadata folders differ (ours has no author images, say); the database and details are always there.
    expect(top(mz.entries).filter((e) => !e.startsWith('metadata-'))).toEqual(['absdatabase.sqlite', 'details'])
    expect(top(tz.entries).filter((e) => !e.startsWith('metadata-'))).toEqual(['absdatabase.sqlite', 'details'])
    expect(mz.details.length).toBe(tz.details.length)
    expect(mz.details[0]).toBe(mb.id)
    expect([mz.details[1], mz.details[3]]).toEqual([tz.details[1], tz.details[3]])
    fs.writeFileSync(path.join(tmp, 'theirs.audiobookshelf'), td.body)
    fs.writeFileSync(path.join(tmp, 'mine.audiobookshelf'), md.body)
  })

  it('rejects bad uploads', async () => {
    for (const [name, data, field] of [
      ['notes.txt', Buffer.from('hello'), 'file'],
      ['broken.audiobookshelf', Buffer.from('not a zip'), 'file'],
      ['other.audiobookshelf', Buffer.from('x'), 'other']
    ] as const) {
      const { t, m } = await upload(name, data, field)
      expect(m.status, name).toBe(t.status)
      expect(m.body.toString('utf8'), name).toBe(t.body.toString('utf8'))
    }
    // A zip with no database in it.
    const bad = await upload('nodb.audiobookshelf', emptyZip())
    expect(bad.m.status).toBe(bad.t.status)
    expect(bad.m.body.toString('utf8')).toBe(bad.t.body.toString('utf8'))
    // Rejected files are not left behind.
    await both('GET', '/api/backups', undefined, { shape: (b) => ({ ...shapeList(b), backupLocation: path.basename(b.backupLocation) }) })
  })

  it("uploads each other's backups", async () => {
    // Ours takes the official server's backup; the official server takes ours (an id a minute apart at most, so
    // rename it to a fixed one first).
    const theirsFile = fs.readFileSync(path.join(tmp, 'theirs.audiobookshelf'))
    const m = await mine('POST', '/api/backups/upload', ...uploadArgs('upload-theirs.audiobookshelf', theirsFile))
    expect(m.status).toBe(200)
    const mineFile = fs.readFileSync(path.join(tmp, 'mine.audiobookshelf'))
    const t = await theirs('POST', '/api/backups/upload', ...uploadArgs('upload-mine.audiobookshelf', mineFile))
    expect(t.status, t.body.toString()).toBe(200)
    const tl = json(t)
    for (const b of tl.backups) if (!created.includes(b.id)) created.push(b.id)
    // The official server read our details: same id, date and version as ours wrote. (An upload with a listed
    // backup's id replaces that entry, on both servers.)
    const fromMine = tl.backups.find((b: any) => b.filename === 'upload-mine.audiobookshelf')
    expect(fromMine).toBeTruthy()
    const strip = (b: any) => ({ ...shape(b), filename: '', path: '', fullPath: '', fileSize: 0 })
    expect(strip(fromMine)).toEqual(strip(ourBackup))
    expect(fromMine.createdAt).toBe(ourBackup.createdAt)
  })

  it('restores the official server’s backup on ours', async () => {
    const list = json(await mine('GET', '/api/backups')).backups as any[]
    const uploaded = list.find((b) => b.filename === 'upload-theirs.audiobookshelf')
    expect(uploaded).toBeTruthy()
    const r = await mine('GET', `/api/backups/${uploaded.id}/apply`)
    expect(r.status).toBe(200)
    expect(r.body.toString('utf8')).toBe('OK')
    // Ours now holds the official server's rows: libraries, items and users read the same.
    await both('GET', '/api/libraries')
    const t = json(await theirs('GET', `/api/libraries/${h.details.bookLibraryId}/items?minified=1&sort=media.metadata.title`))
    const m = json(await mine('GET', `/api/libraries/${h.details.bookLibraryId}/items?minified=1&sort=media.metadata.title`))
    expect(m.results.map((i: any) => i.id)).toEqual(t.results.map((i: any) => i.id))
    await both('GET', '/api/users', undefined, { shape: (b) => ({ users: b.users.map((u: any) => ({ id: u.id, username: u.username, type: u.type })) }) })
  })

  it('changes the backup path', async () => {
    await both('PATCH', '/api/backups/path', {})
    await both('PATCH', '/api/backups/path', { path: '   ' })
    // The restore brought back the official server's backupPath: point ours at the test folder again.
    expect((await mine('PATCH', '/api/backups/path', { path: path.join(tmp, 'backups') })).status).toBe(200)
    const t = json(await theirs('GET', '/api/backups'))
    const m = json(await mine('GET', '/api/backups'))
    await both('PATCH', ['/api/backups/path', '/api/backups/path'], undefined)
    const tr = await theirs('PATCH', '/api/backups/path', { path: t.backupLocation })
    const mr = await mine('PATCH', '/api/backups/path', { path: m.backupLocation })
    expect([mr.status, mr.body.toString()]).toEqual([tr.status, tr.body.toString()])
    // A new folder on ours: created, listed empty, then back.
    const other = path.join(tmp, 'elsewhere').replace(/\\/g, '/')
    const moved = await mine('PATCH', '/api/backups/path', { path: other })
    expect([moved.status, moved.body.toString()]).toEqual([200, 'OK'])
    const after = json(await mine('GET', '/api/backups'))
    expect(after.backupLocation).toBe(path.resolve(other).replace(/\\/g, '/'))
    expect(after.backups).toEqual([])
    expect((await mine('PATCH', '/api/backups/path', { path: m.backupLocation })).status).toBe(200)
    expect(json(await mine('GET', '/api/backups')).backups.length).toBe(m.backups.length)
  })

  it('deletes backups and purges the cache', async () => {
    const t = json(await theirs('GET', '/api/backups')).backups as any[]
    const m = json(await mine('GET', '/api/backups')).backups as any[]
    for (const b of t) {
      const r = json(await theirs('DELETE', `/api/backups/${b.id}`))
      expect(r.backups.some((x: any) => x.id === b.id)).toBe(false)
    }
    for (const b of m) {
      const r = json(await mine('DELETE', `/api/backups/${b.id}`))
      expect(r.backups.some((x: any) => x.id === b.id)).toBe(false)
    }
    await both('GET', '/api/backups', undefined, { shape: (b) => ({ ...b, backupLocation: path.basename(b.backupLocation) }) })
    await both('POST', '/api/cache/purge')
    await both('POST', '/api/cache/items/purge')
  })

  function uploadArgs(name: string, data: Buffer): [Buffer, Record<string, string>] {
    const { body, headers } = multipart(name, data)
    return [body, headers]
  }
})

/** An empty zip archive (just the end of central directory record). */
function emptyZip() {
  const b = Buffer.alloc(22)
  b.writeUInt32LE(0x06054b50, 0)
  return b
}
