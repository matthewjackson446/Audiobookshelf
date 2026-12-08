import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import bcrypt from 'bcryptjs'
import jwt from 'jsonwebtoken'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { openDatabase, type Db } from '../src/db/index.js'
import { importAbsDatabase } from '../src/db/importAbs.js'
import { toDbDate } from '../src/db/values.js'
import { startTestServer } from './helpers.js'

/** A stand-in for an official server's database: same schema, plus a column we don't know about. */
function makeUpstreamDb(file: string, secret: string) {
  const db = openDatabase(file)
  const now = toDbDate()
  db.exec('ALTER TABLE users ADD COLUMN futureColumn TEXT')
  db.exec("CREATE TABLE migrationsMeta (key TEXT, value TEXT); INSERT INTO migrationsMeta VALUES ('version', '2.38.0')")
  db.prepare("INSERT INTO settings VALUES ('server-settings', ?, ?, ?)").run(JSON.stringify({ id: 'server-settings', tokenSecret: secret, language: 'de' }), now, now)
  const legacy = jwt.sign({ userId: 'u1', username: 'alice' }, secret)
  db.prepare(
    `INSERT INTO users (id, username, pash, type, token, isActive, isLocked, permissions, bookmarks, extraData, createdAt, updatedAt, futureColumn)
     VALUES ('u1', 'alice', ?, 'root', ?, 1, 0, ?, ?, '{}', ?, ?, 'x')`
  ).run(
    bcrypt.hashSync('pw', 4),
    legacy,
    JSON.stringify({ download: true, update: true, delete: true, upload: true, accessAllLibraries: true, accessAllTags: true }),
    JSON.stringify([{ libraryItemId: 'li1', time: 12, title: 'Here', createdAt: 1 }]),
    now,
    now
  )
  db.prepare(
    `INSERT INTO mediaProgresses (id, mediaItemId, mediaItemType, duration, currentTime, isFinished, hideFromContinueListening, extraData, createdAt, updatedAt, userId)
     VALUES ('mp1', 'b1', 'book', 100, 40, 0, 0, '{"libraryItemId":"li1","progress":0.4}', ?, ?, 'u1')`
  ).run(now, now)
  db.close()
  return legacy
}

describe('import from an official database', () => {
  let dir: string
  let target: Db
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shelf-import-'))
    target = openDatabase(path.join(dir, 'shelf.sqlite'))
  })
  afterEach(() => {
    try {
      target.close()
    } catch {}
    fs.rmSync(dir, { recursive: true, force: true })
  })

  it('copies rows, keeps the token secret and reports unknown columns', async () => {
    const source = path.join(dir, 'absdatabase.sqlite')
    const legacy = makeUpstreamDb(source, 'upstream-secret')
    const result = importAbsDatabase(target, source)
    expect(result.sourceVersion).toBe('2.38.0')
    expect(result.counts).toMatchObject({ users: 1, mediaProgresses: 1, settings: 1 })
    expect(result.skippedColumns).toEqual({ users: ['futureColumn'] })

    // A token the official server issued works here, and the user's data comes across.
    const s = await startTestServer({}, target)
    const me = await s.app.inject({ url: '/api/me', headers: { authorization: `Bearer ${legacy}` } })
    expect(me.statusCode).toBe(200)
    expect(me.json()).toMatchObject({
      username: 'alice',
      bookmarks: [{ libraryItemId: 'li1', time: 12, title: 'Here' }],
      mediaProgress: [{ id: 'mp1', libraryItemId: 'li1', progress: 0.4, currentTime: 40, isFinished: false }]
    })
    const login = await s.app.inject({ method: 'POST', url: '/login', payload: { username: 'Alice', password: 'pw' } })
    expect(login.statusCode).toBe(200)
    expect(login.json().serverSettings.language).toBe('de')
    await s.close()
  })

  it('refuses to import over existing users unless forced', () => {
    const source = path.join(dir, 'absdatabase.sqlite')
    makeUpstreamDb(source, 's')
    importAbsDatabase(target, source)
    expect(() => importAbsDatabase(target, source)).toThrow(/--force/)
    expect(importAbsDatabase(target, source, { force: true }).counts.users).toBe(1)
  })
})
