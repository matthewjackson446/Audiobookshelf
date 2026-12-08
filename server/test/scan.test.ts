import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { initAndLogin, startTestServer, type TestServer } from './helpers.js'

// Ebook-only books need no ffprobe, so these run anywhere. The scanner's metadata handling is compared with the
// official server in test/contract/scan.contract.test.ts.
describe('scanner, watcher and scan crons', () => {
  let s: TestServer
  let dir: string
  let root: string
  let token = ''
  let libraryId = ''
  const events: string[] = []

  const api = async (method: string, url: string, body?: unknown) => {
    const r = await s.app.inject({
      method: method as 'GET',
      url,
      headers: { authorization: `Bearer ${token}`, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
      ...(body !== undefined ? { payload: JSON.stringify(body) } : {})
    })
    return { status: r.statusCode, body: String(r.headers['content-type'] ?? '').includes('json') ? r.json() : r.body }
  }
  const addBook = (author: string, title: string) => {
    fs.mkdirSync(path.join(root, author, title), { recursive: true })
    fs.writeFileSync(path.join(root, author, title, `${title}.pdf`), '%PDF-1.1\n%%EOF\n')
  }
  const items = async () => (await api('GET', `/api/libraries/${libraryId}/items?minified=0&sort=media.metadata.title`)).body.results as any[]
  async function until<T>(fn: () => Promise<T | undefined | false>, what: string, ms = 20_000): Promise<T> {
    const end = Date.now() + ms
    for (;;) {
      const v = await fn()
      if (v) return v
      if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`)
      await new Promise((r) => setTimeout(r, 100))
    }
  }

  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shelf-scan-'))
    root = path.join(dir, 'books').replace(/\\/g, '/')
    addBook('Ann Author', 'First Book')
    addBook('Ann Author', 'Second Book')
    s = await startTestServer({ METADATA_PATH: path.join(dir, 'metadata'), CONFIG_PATH: dir })
    s.ctx.watcher.pendingDelay = 300
    s.ctx.watcher.fileSettleInterval = 100
    const emit = s.ctx.sockets.emitter.bind(s.ctx.sockets)
    s.ctx.sockets.emitter = (evt, data, filter) => {
      events.push(evt)
      emit(evt, data, filter)
    }
    const emitEach = s.ctx.sockets.emitterEach.bind(s.ctx.sockets)
    s.ctx.sockets.emitterEach = (evt, data) => {
      events.push(evt)
      emitEach(evt, data)
    }
    token = (await initAndLogin(s)).user.accessToken
    const lib = await api('POST', '/api/libraries', { name: 'Books', folders: [{ fullPath: root }], mediaType: 'book' })
    expect(lib.status).toBe(200)
    libraryId = lib.body.id
  })
  afterAll(async () => {
    await s.close()
    fs.rmSync(dir, { recursive: true, force: true })
  })

  it('watches a new library', () => {
    expect(s.ctx.watcher.isWatching(libraryId)).toBe(true)
    expect(s.ctx.libraryCrons.has(libraryId)).toBe(false)
  })

  it('scans a library: items, authors, the library scan time and the task events', async () => {
    expect((await api('POST', `/api/libraries/${libraryId}/scan`)).status).toBe(200)
    const list = await until(async () => {
      const l = await items()
      return l.length === 2 && l
    }, 'the scan')
    expect(list.map((i) => [i.media.metadata.title, i.media.metadata.authorName, i.media.ebookFormat])).toEqual([
      ['First Book', 'Ann Author', 'pdf'],
      ['Second Book', 'Ann Author', 'pdf']
    ])
    await until(async () => events.includes('task_finished'), 'the task to finish')
    expect(events).toEqual(expect.arrayContaining(['task_started', 'items_added', 'author_added', 'task_finished']))
    const lib = await api('GET', `/api/libraries/${libraryId}`)
    expect(lib.body.lastScan).toBeGreaterThan(Date.now() - 60_000)
    expect(lib.body.lastScanVersion).toBe('2.38.0')
    const authors = (await api('GET', `/api/libraries/${libraryId}/authors`)).body.authors
    expect(authors.map((a: any) => [a.name, a.numBooks])).toEqual([['Ann Author', 2]])
    expect((await api('GET', '/api/tasks')).body).toEqual({ tasks: [] })
  })

  it('rescans one item', async () => {
    const [first] = await items()
    expect((await api('POST', `/api/items/${first.id}/scan`)).body).toEqual({ result: 'UPTODATE' })
    fs.writeFileSync(path.join(root, 'Ann Author', 'First Book', 'desc.txt'), 'Now with a description.')
    expect((await api('POST', `/api/items/${first.id}/scan`)).body).toEqual({ result: 'UPDATED' })
    const item = await api('GET', `/api/items/${first.id}`)
    expect(item.body.media.metadata.description).toBe('Now with a description.')
    expect((await api('POST', '/api/items/batch/scan', { libraryItemIds: [] })).status).toBe(400)
    expect((await api('POST', '/api/items/batch/scan', { libraryItemIds: [first.id] })).status).toBe(200)
  })

  it('picks up a new folder, and a removed one, through the watcher', async () => {
    addBook('Bea Writer', 'Watched Book')
    await until(async () => (await items()).find((i) => i.media.metadata.title === 'Watched Book'), 'the watcher to add the book')
    expect(events).toContain('item_added')
    fs.rmSync(path.join(root, 'Bea Writer'), { recursive: true })
    await until(async () => (await items()).find((i) => i.media.metadata.title === 'Watched Book' && i.isMissing), 'the watcher to mark the book missing')
   }, 60_000)

  it('takes file changes reported through /watcher/update', async () => {
    expect((await api('POST', '/api/watcher/update', { libraryId, path: '/x' })).status).toBe(400)
    expect((await api('POST', '/api/watcher/update', { libraryId, path: '/x', type: 'rename' })).status).toBe(400)
    expect((await api('POST', '/api/watcher/update', { libraryId, path: '/x', type: 'nope' })).status).toBe(400)
    // Clear the book the last test marked missing: Linux reuses its folder's inode for the folder made below, and
    // the scanner (as upstream) takes a known inode as a moved item, so the new book would be the old one moved.
    expect((await api('DELETE', `/api/libraries/${libraryId}/issues`)).status).toBe(200)
    // Stop watching, so only the reported change can find the book.
    await api('PATCH', `/api/libraries/${libraryId}`, { settings: { disableWatcher: true } })
    expect(s.ctx.watcher.isWatching(libraryId)).toBe(false)
    s.ctx.watcher.updateLibrary(libraryId) // no-op while disabled in settings
    addBook('Cal Penman', 'Reported Book')
    // A watcher must be running to take reports, as upstream: turn it back on, then report.
    await api('PATCH', `/api/libraries/${libraryId}`, { settings: { disableWatcher: false } })
    expect(s.ctx.watcher.isWatching(libraryId)).toBe(true)
    const file = `${root}/Cal Penman/Reported Book/Reported Book.pdf`
    expect((await api('POST', '/api/watcher/update', { libraryId, path: file, type: 'add' })).status).toBe(200)
    await until(async () => (await items()).find((i) => i.media.metadata.title === 'Reported Book'), 'the reported book')
   }, 60_000)

  it('starts, changes and stops the scan cron with the library settings', async () => {
    await api('PATCH', `/api/libraries/${libraryId}`, { settings: { autoScanCronExpression: '0 3 * * *' } })
    expect(s.ctx.libraryCrons.has(libraryId)).toBe(true)
    await api('PATCH', `/api/libraries/${libraryId}`, { settings: { autoScanCronExpression: null } })
    expect(s.ctx.libraryCrons.has(libraryId)).toBe(false)
    await api('PATCH', `/api/libraries/${libraryId}`, { settings: { autoScanCronExpression: '0 3 * * *' } })
    expect((await api('DELETE', `/api/libraries/${libraryId}`)).status).toBe(200)
    expect(s.ctx.libraryCrons.has(libraryId)).toBe(false)
    expect(s.ctx.watcher.isWatching(libraryId)).toBe(false)
  })
})
