import type { Server as HttpServer } from 'node:http'
import type { FastifyBaseLogger } from 'fastify'
import { Server, type Socket } from 'socket.io'
import type { TokenManager } from './auth/tokens.js'
import type { Db } from './db/index.js'
import { isAdminOrUp, userToJSONForPublic, users, type User } from './models/user.js'

interface Client {
  id: string
  socket: Socket
  connectedAt: number
  user?: User
}

/**
 * socket.io, as the official server runs it: clients connect, send `auth` with a token, and get `init`.
 * Events go to all signed-in clients, one user's clients, or admins. Ported from server/SocketAuthority.js (GPL-3.0).
 */
export class SocketHub {
  private readonly clients = new Map<string, Client>()
  private servers: Server[] = []
  /** The user JSON in user_online/offline, with their open playback session. Set once playback exists. */
  publicUser: (u: User) => unknown = (u) => userToJSONForPublic(u)
  /** An admin's cancel_scan. Set once the scanner exists. */
  cancelScan: (libraryId: string) => void = () => {}
  /** search_covers and cancel_cover_search. Set once the metadata finders exist. */
  coverSearch: {
    start(socket: Socket, user: User | undefined, payload: unknown): void
    cancel(socket: Socket, user: User | undefined, requestId: unknown): void
  } = { start() {}, cancel() {} }
  /** set_log_listener and remove_log_listener. Set once the log manager exists. */
  logListeners: { add(socket: Socket, level: number): void; remove(socketId: string): void; isValidLevel(level: unknown): boolean } = {
    add() {},
    remove() {},
    isValidLevel: () => false
  }

  constructor(
    private readonly db: Db,
    private readonly tokens: TokenManager,
    private readonly log: FastifyBaseLogger
  ) {}

  attach(http: HttpServer, routerBasePath: string): void {
    const options = { cors: { origin: '*', methods: ['GET', 'POST'] } }
    this.servers.push(new Server(http, options))
    // A second server under the base path; the root one stays for older clients, as upstream.
    if (routerBasePath) this.servers.push(new Server(http, { ...options, path: `${routerBasePath}/socket.io` }))
    for (const io of this.servers) io.on('connection', (socket) => this.onConnection(socket))
  }

  async close(): Promise<void> {
    await Promise.all(this.servers.map((io) => new Promise<void>((resolve) => io.close(() => resolve()))))
    this.servers = []
  }

  private onConnection(socket: Socket) {
    const client: Client = { id: socket.id, socket, connectedAt: Date.now() }
    this.clients.set(socket.id, client)

    socket.on('auth', (token: unknown) => this.authenticate(client, token))
    socket.on('ping', () => socket.emit('pong'))
    socket.on('cancel_scan', (libraryId: unknown) => {
      if (!client.user || !isAdminOrUp(client.user)) return void this.log.warn(`[SocketAuthority] Unauthorized cancel_scan socket event from socket ${socket.id}`)
      this.log.debug(`[SocketAuthority] Cancel scan ${libraryId}`)
      this.cancelScan(String(libraryId))
    })
    socket.on('search_covers', (payload: unknown) => this.coverSearch.start(socket, client.user, payload))
    socket.on('cancel_cover_search', (requestId: unknown) => this.coverSearch.cancel(socket, client.user, requestId))
    socket.on('message_all_users', (payload: { message?: string } | undefined) => {
      if (client.user && isAdminOrUp(client.user)) this.emitter('admin_message', payload?.message || '')
    })
    socket.on('set_log_listener', (level: unknown) => {
      if (!client.user || !isAdminOrUp(client.user)) return void this.log.warn(`[SocketAuthority] Unauthorized set_log_listener socket event from socket ${socket.id}`)
      if (!this.logListeners.isValidLevel(level)) return void this.log.warn(`[SocketAuthority] Invalid set_log_listener level from socket ${socket.id}`)
      this.logListeners.add(socket, level as number)
    })
    socket.on('remove_log_listener', () => this.logListeners.remove(socket.id))
    socket.on('disconnect', (reason) => {
      this.clients.delete(socket.id)
      this.logListeners.remove(socket.id)
      if (client.user) {
        this.adminEmitter('user_offline', this.publicUser(client.user))
        this.log.info(`Socket ${socket.id} of "${client.user.username}" disconnected after ${Date.now() - client.connectedAt}ms (${reason})`)
      }
    })
  }

  private authenticate(client: Client, token: unknown) {
    const result = this.tokens.authenticate(typeof token === 'string' ? token : undefined)
    if ('error' in result) {
      this.log.warn(`Socket auth failed: ${result.error}`)
      client.socket.emit('auth_failed', { message: result.error })
      return
    }
    if (!this.clients.has(client.id)) return
    client.user = result.user
    this.adminEmitter('user_online', this.publicUser(result.user))
    users.touchLastSeen(this.db, result.user)

    const init: Record<string, unknown> = { userId: result.user.id, username: result.user.username }
    if (isAdminOrUp(result.user)) init.usersOnline = this.usersOnline()
    client.socket.emit('init', init)
  }

  usersOnline() {
    const online = new Map<string, ReturnType<typeof userToJSONForPublic> & { connections: number }>()
    for (const c of this.clients.values()) {
      if (!c.user) continue
      const entry = online.get(c.user.id)
      if (entry) entry.connections++
      else online.set(c.user.id, { ...(this.publicUser(c.user) as object), connections: 1 } as ReturnType<typeof userToJSONForPublic> & { connections: number })
    }
    return [...online.values()]
  }

  /** To every signed-in client, optionally only those whose user passes `filter`. */
  emitter(event: string, data?: unknown, filter?: (user: User) => boolean): void {
    for (const c of this.clients.values()) if (c.user && (!filter || filter(c.user))) c.socket.emit(event, data)
  }

  /** Per-user data: `data(user)` for each signed-in client; nothing is sent where it returns undefined. */
  emitterEach(event: string, data: (user: User) => unknown): void {
    for (const c of this.clients.values()) {
      if (!c.user) continue
      const d = data(c.user)
      if (d !== undefined) c.socket.emit(event, d)
    }
  }

  /** To every client of one user. */
  clientEmitter(userId: string, event: string, data?: unknown): void {
    this.emitter(event, data, (u) => u.id === userId)
  }

  adminEmitter(event: string, data?: unknown): void {
    this.emitter(event, data, isAdminOrUp)
  }
}
