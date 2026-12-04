import path from 'node:path'
import { buildApp } from './app.js'
import { loadConfig } from './config.js'
import { openDatabase } from './db/index.js'
import { COMPAT_SERVER_VERSION, SHELF_SERVER_VERSION } from './version.js'

const config = loadConfig()
// Our own file name, so it never collides with the official server's absdatabase.sqlite in the same config folder.
const db = openDatabase(path.join(config.configPath, 'shelf.sqlite'))
const app = await buildApp(config, db)

app.log.info(
  { configPath: config.configPath, metadataPath: config.metadataPath, basePath: config.routerBasePath || '/' },
  `Shelf Server ${SHELF_SERVER_VERSION} (Audiobookshelf API ${COMPAT_SERVER_VERSION})`
)

async function shutdown(signal: string) {
  app.log.info(`${signal} received, shutting down`)
  await app.close()
  db.close()
  process.exit(0)
}
process.on('SIGINT', () => void shutdown('SIGINT'))
process.on('SIGTERM', () => void shutdown('SIGTERM'))

await app.listen({ port: config.port, host: config.host ?? '0.0.0.0' })
