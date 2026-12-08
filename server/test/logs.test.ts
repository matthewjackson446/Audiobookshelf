import fs from 'node:fs'
import path from 'node:path'
import { io, type Socket } from 'socket.io-client'
import { afterEach, describe, expect, it } from 'vitest'
import { LogLevel } from '../src/logs.js'
import { initAndLogin, startTestServer, type TestServer } from './helpers.js'

/** A line as pino writes it. */
const pinoLine = (level: number, msg: string, extra: Record<string, unknown> = {}) => JSON.stringify({ level, time: Date.now(), pid: 1, hostname: 'h', msg, ...extra }) + '\n'

describe('server logs', () => {
  let s: TestServer
  let client: Socket | null = null
  afterEach(async () => {
    client?.disconnect()
    client = null
    await s.close()
  })

  it('writes the daily log at the server log level and serves it to admins', async () => {
    s = await startTestServer()
    const { user } = await initAndLogin(s)
    const out = process.stdout.write
    process.stdout.write = (() => true) as typeof process.stdout.write
    try {
      s.ctx.logs.setLogLevel(LogLevel.INFO)
      s.ctx.logs.stream.write(pinoLine(20, 'hidden debug'))
      s.ctx.logs.stream.write(pinoLine(30, '[Test] Hello'))
      s.ctx.logs.stream.write(pinoLine(50, '[Test] Broke', { err: { message: 'boom', stack: 'Error: boom\n    at x' } }))
    } finally {
      process.stdout.write = out
    }
    const res = await s.app.inject({ url: '/api/logger-data', headers: { authorization: `Bearer ${user.accessToken}` } })
    expect(res.statusCode).toBe(200)
    const logs = res.json().currentDailyLogs as any[]
    expect(logs.map((l) => [l.levelName, l.level, l.message])).toEqual([
      ['INFO', 2, '[Test] Hello'],
      ['ERROR', 4, '[Test] Broke Error: boom\n    at x']
    ])
    expect(logs[0].timestamp).toMatch(/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d\.\d{3}$/)
    const dir = path.join(s.ctx.config.metadataPath, 'logs', 'daily')
    const [file] = fs.readdirSync(dir)
    expect(file).toMatch(/^\d{4}-\d\d-\d\d\.txt$/)
    expect(fs.readFileSync(path.join(dir, file!), 'utf8').trim().split('\n').map((l) => JSON.parse(l).message)).toEqual(['[Test] Hello', '[Test] Broke Error: boom\n    at x'])
  })

  it('streams log lines to admin sockets that listen', async () => {
    s = await startTestServer()
    const { user } = await initAndLogin(s)
    await s.app.listen({ port: 0, host: '127.0.0.1' })
    const { port } = s.app.server.address() as { port: number }
    client = io(`http://127.0.0.1:${port}`, { transports: ['websocket'], forceNew: true })
    const init = new Promise((r) => client!.once('init', r))
    client.emit('auth', user.accessToken)
    await init
    const received: any[] = []
    client.on('log', (l) => received.push(l))
    client.emit('set_log_listener', LogLevel.WARN)
    // An invalid level is ignored.
    client.emit('set_log_listener', 99)
    await new Promise((r) => setTimeout(r, 100))
    const out = process.stdout.write
    process.stdout.write = (() => true) as typeof process.stdout.write
    try {
      s.ctx.logs.stream.write(pinoLine(30, 'info line'))
      s.ctx.logs.stream.write(pinoLine(40, 'warn line'))
    } finally {
      process.stdout.write = out
    }
    await new Promise((r) => setTimeout(r, 100))
    expect(received.map((l) => l.message)).toEqual(['warn line'])
    client.emit('remove_log_listener')
    await new Promise((r) => setTimeout(r, 100))
    process.stdout.write = (() => true) as typeof process.stdout.write
    try {
      s.ctx.logs.stream.write(pinoLine(50, 'after removal'))
    } finally {
      process.stdout.write = out
    }
    await new Promise((r) => setTimeout(r, 100))
    expect(received).toHaveLength(1)
  })
})
