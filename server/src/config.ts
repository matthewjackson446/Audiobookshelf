import path from 'node:path'
import { parseArgs } from 'node:util'

/** Server configuration. Same environment variables and flags as the official server, so its Docker setups carry over. */
export interface Config {
  port: number
  host: string | undefined
  configPath: string
  metadataPath: string
  /** Prefix the whole server is served under, e.g. "/audiobookshelf". Empty for none. */
  routerBasePath: string
  ffmpegPath: string
  ffprobePath: string
  isDev: boolean
}

export function loadConfig(argv = process.argv.slice(2), env = process.env): Config {
  const { values } = parseArgs({
    args: argv,
    strict: false,
    options: {
      config: { type: 'string', short: 'c' },
      metadata: { type: 'string', short: 'm' },
      port: { type: 'string', short: 'p' },
      host: { type: 'string', short: 'h' },
      dev: { type: 'boolean', short: 'd' }
    }
  })
  const str = (v: unknown) => (typeof v === 'string' && v !== '' ? v : undefined)
  const basePath = (env.ROUTER_BASE_PATH ?? '').replace(/\/+$/, '')
  return {
    port: Number(str(values.port) ?? env.PORT ?? 3333),
    host: str(values.host) ?? str(env.HOST),
    configPath: path.resolve(str(values.config) ?? env.CONFIG_PATH ?? 'config'),
    metadataPath: path.resolve(str(values.metadata) ?? env.METADATA_PATH ?? 'metadata'),
    routerBasePath: basePath && !basePath.startsWith('/') ? `/${basePath}` : basePath,
    ffmpegPath: env.FFMPEG_PATH ?? 'ffmpeg',
    ffprobePath: env.FFPROBE_PATH ?? 'ffprobe',
    isDev: values.dev === true || env.NODE_ENV === 'development'
  }
}
