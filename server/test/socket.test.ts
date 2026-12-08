import { io, type Socket } from 'socket.io-client'
import { afterEach, describe, expect, it } from 'vitest'
import { initAndLogin, startTestServer, type TestServer } from './helpers.js'

describe('socket.io', () => {
  let s: TestServer
  let sockets: Socket[] = []
  afterEach(async () => {
    sockets.forEach((c) => c.disconnect())
    sockets = []
    await s.close()
  })

  const connect = async (s: TestServer) => {
    await s.app.listen({ port: 0, host: '127.0.0.1' })
    const { port } = s.app.server.address() as { port: number }
    const client = io(`http://127.0.0.1:${port}`, { transports: ['websocket'], forceNew: true })
    sockets.push(client)
    return client
  }
  const next = <T>(c: Socket, event: string) => new Promise<T>((resolve) => c.once(event, resolve))

  it('authenticates with a token and sends init with users online to admins', async () => {
    s = await startTestServer()
    const { user } = await initAndLogin(s)
    const client = await connect(s)
    const init = next<{ userId: string; username: string; usersOnline: unknown[] }>(client, 'init')
    client.emit('auth', user.accessToken)
    expect(await init).toMatchObject({ userId: user.id, username: 'root', usersOnline: [{ id: user.id, connections: 1 }] })
    expect(s.db.prepare('SELECT lastSeen FROM users').pluck().get()).toMatch(/ \+00:00$/)

    const pong = next(client, 'pong')
    client.emit('ping')
    await pong
  })

  it('rejects bad tokens with auth_failed', async () => {
    s = await startTestServer()
    await initAndLogin(s)
    const client = await connect(s)
    const failed = next<{ message: string }>(client, 'auth_failed')
    client.emit('auth', 'nope')
    expect(await failed).toEqual({ message: 'Invalid token' })
  })
})
