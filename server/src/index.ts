import path from 'node:path'
import { buildApp } from './app.js'
import { loadConfig } from './config.js'
import { openDatabase } from './db/index.js'
import { importAbsDatabase } from './db/importAbs.js'
import { COMPAT_SERVER_VERSION, SHELF_SERVER_VERSION } from './version.js'

const argv = process.argv.slice(2)
const config = loadConfig(argv)
// Our own file name, so it never collides with the official server's absdatabase.sqlite in the same config folder.
const db = openDatabase(path.join(config.configPath, 'shelf.sqlite'))

if (argv[0] === 'import') {
  // talevault-server import <path to absdatabase.sqlite> [--force] [-c config] [-m metadata]
  const source = argv[1] && !argv[1].startsWith('-') ? path.resolve(argv[1]) : undefined
  if (!source) {
    console.error('Usage: talevault-server import <absdatabase.sqlite> [--force]')
    process.exit(2)
  }
  try {
    const result = importAbsDatabase(db, source, { force: argv.includes('--force') })
    console.log(`Imported from ${source} (Audiobookshelf ${result.sourceVersion ?? 'unknown version'}):`)
    for (const [table, n] of Object.entries(result.counts)) if (n) console.log(`  ${table.padEnd(24)} ${n}`)
    for (const [table, cols] of Object.entries(result.skippedColumns)) console.log(`  skipped ${table}: ${cols.join(', ')}`)
    for (const w of result.warnings) console.warn(`  warning: ${w}`)
    console.log('Covers and author images are read from the metadata folder: point METADATA_PATH at the same one.')
    db.close()
    process.exit(0)
  } catch (err) {
    console.error(`Import failed: ${(err as Error).message}`)
    db.close()
    process.exit(1)
  }
}

const { app } = await buildApp(config, db)

app.log.info(
  { configPath: config.configPath, metadataPath: config.metadataPath, basePath: config.routerBasePath || '/' },
  `TaleVault Server ${SHELF_SERVER_VERSION} (Audiobookshelf API ${COMPAT_SERVER_VERSION})`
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
