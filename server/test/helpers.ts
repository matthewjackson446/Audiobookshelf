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
  const { app, ctx } = await buildApp(loadConfig([], { CONFIG_PATH: '/cfg', METADATA_PATH: '/meta', ...env }), db, { logger: false })
  return {
    app,
    ctx,
    db,
    async close() {
      await app.close()
      db.close()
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
