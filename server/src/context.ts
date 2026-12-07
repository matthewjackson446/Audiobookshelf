import type { FastifyBaseLogger } from 'fastify'
import type { TokenManager } from './auth/tokens.js'
import type { Config } from './config.js'
import type { Db } from './db/index.js'
import type { BackupManager } from './backups/manager.js'
import type { NotificationManager } from './notifications/manager.js'
import type { AbMergeManager, AudioMetadataManager } from './tools/manager.js'
import type { LogManager } from './logs.js'
import type { RssFeedManager } from './feeds/manager.js'
import type { ShareManager } from './shares/manager.js'
import type { CoverSearchManager } from './metadata/coverSearch.js'
import type { ReviewQueues } from './review/review.js'
import type { QuickMatcher } from './metadata/quickMatch.js'
import { getServerSettings, type ServerSettings } from './db/settings.js'
import type { User } from './models/user.js'
import type { PlaybackManager } from './playback/manager.js'
import type { PodcastManager } from './podcasts/manager.js'
import type { Scanner } from './scanner/libraryScanner.js'
import type { TaskManager } from './scanner/tasks.js'
import type { FolderWatcher, LibraryScanCrons } from './scanner/watcher.js'
import type { SocketHub } from './socket.js'

/** What every route needs: passed to each Fastify plugin as its options. */
export interface Ctx {
  db: Db
  config: Config
  tokens: TokenManager
  sockets: SocketHub
  playback: PlaybackManager
  log: FastifyBaseLogger
  tasks: TaskManager
  scanner: Scanner
  watcher: FolderWatcher
  libraryCrons: LibraryScanCrons
  podcasts: PodcastManager
  matcher: QuickMatcher
  review: ReviewQueues
  coverSearch: CoverSearchManager
  feeds: RssFeedManager
  shares: ShareManager
  backups: BackupManager
  notifications: NotificationManager
  abMerge: AbMergeManager
  logs: LogManager
  audioMetadata: AudioMetadataManager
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
