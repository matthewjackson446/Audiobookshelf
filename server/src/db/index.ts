import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import Database from 'better-sqlite3'
import { registerSqlFunctions } from './sqlFunctions.js'

export type Db = Database.Database

const migrationsDir = path.join(path.dirname(fileURLToPath(import.meta.url)), 'migrations')

/** Opens (or creates) the database and applies any migrations it has not had yet. */
export function openDatabase(file: string, dir = migrationsDir): Db {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true })
  const db = new Database(file)
  db.pragma('journal_mode = WAL')
  db.pragma('foreign_keys = ON')
  db.pragma('busy_timeout = 5000')
  registerSqlFunctions(db)
  migrate(db, dir)
  return db
}

/** Applies the numbered .sql files in `dir` in order, each in its own transaction, recording them in _migrations. */
export function migrate(db: Db, dir = migrationsDir): string[] {
  db.exec('CREATE TABLE IF NOT EXISTS _migrations (name TEXT PRIMARY KEY, appliedAt TEXT NOT NULL)')
  const done = new Set(db.prepare('SELECT name FROM _migrations').pluck().all() as string[])
  const applied: string[] = []
  for (const name of fs.readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()) {
    if (done.has(name)) continue
    const sql = fs.readFileSync(path.join(dir, name), 'utf8')
    db.transaction(() => {
      db.exec(sql)
      db.prepare('INSERT INTO _migrations (name, appliedAt) VALUES (?, ?)').run(name, new Date().toISOString())
    })()
    applied.push(name)
  }
  return applied
}
