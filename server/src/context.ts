import type { TokenManager } from './auth/tokens.js'
import type { Config } from './config.js'
import type { Db } from './db/index.js'
import { getServerSettings, type ServerSettings } from './db/settings.js'
import type { User } from './models/user.js'
import type { PlaybackManager } from './playback/manager.js'
import type { SocketHub } from './socket.js'

/** What every route needs: passed to each Fastify plugin as its options. */
export interface Ctx {
  db: Db
  config: Config
  tokens: TokenManager
  sockets: SocketHub
  playback: PlaybackManager
  settings(): ServerSettings
}

export function createSettingsReader(db: Db, config: Config): () => ServerSettings {
  return () => getServerSettings(db, config.metadataPath)
}

declare module 'fastify' {
  interface FastifyRequest {
    /** Set by the /api auth hook. */
    user: User
  }
}
