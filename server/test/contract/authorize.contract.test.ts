import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { openDatabase } from '../../src/db/index.js'
import { importAbsDatabase } from '../../src/db/importAbs.js'
import { startTestServer, type TestServer } from '../helpers.js'

/**
 * Contract test against a live official server. Run with `npm run test:contract`, which copies the database out of
 * the e2e container (e2e/start-abs.sh) and sets ABS_DB. Skipped otherwise.
 */
const absDb = process.env.ABS_DB
const details = absDb ? (JSON.parse(fs.readFileSync(path.resolve('../e2e/.abs.json'), 'utf8')) as { url: string; username: string; password: string }) : null

/** Drops values that differ by nature between two servers or two sign-ins. */
function normalise(body: any) {
  const b = structuredClone(body)
  for (const k of ['accessToken', 'refreshToken', 'lastSeen']) delete b.user[k]
  delete b.serverSettings.version
  delete b.serverSettings.buildNumber
  delete b.serverSettings.timeZone
  // Ours keeps its backups in the test folder (see startTestServer).
  delete b.serverSettings.backupPath
  b.user.mediaProgress.sort((x: any, y: any) => x.id.localeCompare(y.id))
  return b
}

describe.skipIf(!absDb)('contract: sign-in against the official server', () => {
  let ours: TestServer
  let upstreamLogin: any
  let dir: string

  beforeAll(async () => {
    const login = async () =>
      (await fetch(`${details!.url}/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-return-tokens': 'true' },
        body: JSON.stringify({ username: details!.username, password: details!.password })
      })).json()
    // The official server flags a user whose last request used a token with no expiry (isOldToken) until one with
    // an expiring token comes in, so its /login body depends on what ran before. Start from a known state.
    const first = await login()
    await fetch(`${details!.url}/api/me`, { headers: { authorization: `Bearer ${first.user.accessToken}` } })
    upstreamLogin = await login()
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shelf-contract-'))
    const db = openDatabase(path.join(dir, 'shelf.sqlite'))
    importAbsDatabase(db, absDb!)
    ours = await startTestServer({}, db)
  })
  afterAll(async () => {
    await ours?.close()
    fs.rmSync(dir, { recursive: true, force: true })
  })

  it('accepts an access token the official server issued', async () => {
    const res = await ours.app.inject({ url: '/api/me', headers: { authorization: `Bearer ${upstreamLogin.user.accessToken}` } })
    expect(res.statusCode).toBe(200)
    expect(res.json().id).toBe(upstreamLogin.user.id)
  })

  it('gives the same /login body', async () => {
    const res = await ours.app.inject({
      method: 'POST',
      url: '/login',
      payload: { username: details!.username, password: details!.password },
      headers: { 'x-return-tokens': 'true' }
    })
    expect(res.statusCode).toBe(200)
    const theirs = normalise(upstreamLogin)
    const mine = normalise(res.json())
    // Progress may have moved on upstream since the copy; compare the set of entries, not their latest values.
    expect(mine.user.mediaProgress.map((p: any) => p.id)).toEqual(theirs.user.mediaProgress.map((p: any) => p.id))
    delete mine.user.mediaProgress
    delete theirs.user.mediaProgress
    expect(mine).toEqual(theirs)
  })

  it('gives the same /api/authorize body', async () => {
    const theirsRes = await fetch(`${details!.url}/api/authorize`, {
      method: 'POST',
      headers: { authorization: `Bearer ${upstreamLogin.user.accessToken}` }
    })
    const mineRes = await ours.app.inject({ method: 'POST', url: '/api/authorize', headers: { authorization: `Bearer ${upstreamLogin.user.accessToken}` } })
    const theirs = normalise(await theirsRes.json())
    const mine = normalise(mineRes.json())
    delete mine.user.mediaProgress
    delete theirs.user.mediaProgress
    expect(mine).toEqual(theirs)
  })

  it('gives the same /status body, apart from our additions', async () => {
    const theirs = await (await fetch(`${details!.url}/status`)).json()
    const { shelfServerVersion, ...mine } = (await ours.app.inject('/status')).json()
    expect(shelfServerVersion).toBeTruthy()
    expect(mine).toEqual(theirs)
  })
})
