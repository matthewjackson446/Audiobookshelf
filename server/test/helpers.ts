import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { FastifyInstance } from 'fastify'
import { buildApp } from '../src/app.js'
import { loadConfig } from '../src/config.js'
import { openDatabase, type Db } from '../src/db/index.js'
import type { Ctx } from '../src/context.js'

export interface TestServer {
  app: FastifyInstance
  ctx: Ctx
  db: Db
  close(): Promise<void>
}

export async function startTestServer(env: Record<string, string> = {}, db: Db = openDatabase(':memory:')): Promise<TestServer> {
  // A folder of its own for whatever the server writes (logs, backups, streams), unless the test gives paths.
  const scratch = env.METADATA_PATH && env.CONFIG_PATH ? null : fs.mkdtempSync(path.join(os.tmpdir(), 'shelf-test-'))
  const dirs = scratch ? { CONFIG_PATH: path.join(scratch, 'config'), METADATA_PATH: path.join(scratch, 'metadata') } : {}
  const { app, ctx } = await buildApp(loadConfig([], { ...dirs, ...env }), db, { logger: false })
  return {
    app,
    ctx,
    db,
    async close() {
      await app.close()
      db.close()
      if (scratch) fs.rmSync(scratch, { recursive: true, force: true })
    }
  }
}

/** Creates the root user through /init, then signs in. */
export async function initAndLogin(s: TestServer, username = 'root', password = 'secret') {
  const init = await s.app.inject({ method: 'POST', url: '/init', payload: { newRoot: { username, password } } })
  if (init.statusCode !== 200) throw new Error(`init failed: ${init.statusCode}`)
  const res = await s.app.inject({ method: 'POST', url: '/login', payload: { username, password }, headers: { 'x-return-tokens': 'true' } })
  return res.json() as { user: { id: string; accessToken: string; refreshToken: string; token: string } }
}
