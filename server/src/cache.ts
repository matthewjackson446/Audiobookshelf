// TaleVault Server: an Audiobookshelf-compatible server.
// Ported from Audiobookshelf's CacheManager purge methods (https://github.com/advplyr/audiobookshelf), GPL-3.0.
import fs from 'node:fs'
import path from 'node:path'
import type { Ctx } from './context.js'

const SUBDIRS = ['covers', 'images', 'items']

function ensureCachePaths(ctx: Ctx) {
  const root = path.join(ctx.config.metadataPath, 'cache')
  for (const d of SUBDIRS) fs.mkdirSync(path.join(root, d), { recursive: true })
}

/** Removes metadata/cache and recreates its folders. */
export async function purgeAllCache(ctx: Ctx) {
  const root = path.join(ctx.config.metadataPath, 'cache')
  ctx.log.info(`[CacheManager] Purging all cache at "${root}"`)
  await fs.promises.rm(root, { recursive: true, force: true }).catch((err) => ctx.log.error({ err }, `[CacheManager] Failed to remove cache dir "${root}"`))
  ensureCachePaths(ctx)
}

/** Removes metadata/cache/items and recreates the cache folders. */
export async function purgeItemsCache(ctx: Ctx) {
  const dir = path.join(ctx.config.metadataPath, 'cache', 'items')
  ctx.log.info(`[CacheManager] Purging items cache at "${dir}"`)
  await fs.promises.rm(dir, { recursive: true, force: true }).catch((err) => ctx.log.error({ err }, `[CacheManager] Failed to remove items cache dir "${dir}"`))
  ensureCachePaths(ctx)
}
