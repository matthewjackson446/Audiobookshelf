// Talevault Server: an Audiobookshelf-compatible server.
// Serves the Talevault web client from the same port as the API, as the official server serves its own web client.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import fastifyStatic from '@fastify/static'
import type { FastifyInstance } from 'fastify'

/** Paths that belong to the server: they never fall back to the web client's page. */
const SERVER_PATHS = /^\/(api|login|logout|auth|public|hls|socket\.io|status|ping|healthcheck|init|feed)(\/|$)/

/** Where the built client is: SHELF_CLIENT_PATH, or client/ next to dist/ (as the Docker image lays it out). */
export function webClientDir(env = process.env) {
  return path.resolve(env.SHELF_CLIENT_PATH || fileURLToPath(new URL('../client', import.meta.url)))
}

/**
 * Serves the built Talevault web client at / when there is one: its files, and its page for any other GET that isn't a
 * server path (the client routes in the browser). Hashed assets are cached for good; the page, service worker and
 * manifest are revalidated so updates reach installed apps. Returns whether a client was found.
 */
export async function registerWebClient(app: FastifyInstance, dir: string, basePath: string) {
  const index = path.join(dir, 'index.html')
  if (!fs.existsSync(index)) return false
  if (basePath) {
    // The client is built for /, calling /api and the rest at the root.
    app.log.warn(`[WebClient] Not served: the Talevault web client needs the server at / (ROUTER_BASE_PATH is "${basePath}")`)
    return false
  }
  await app.register(fastifyStatic, {
    root: dir,
    prefix: '/',
    decorateReply: false,
    index: false,
    wildcard: false,
    setHeaders(res, filePath: string) {
      const rel = path.relative(dir, filePath).split(path.sep).join('/')
      res.header('cache-control', rel.startsWith('assets/') ? 'public, max-age=31536000, immutable' : 'no-cache')
      // The pdf.js worker is a module: browsers refuse one not served as JavaScript.
      if (rel.endsWith('.mjs')) res.header('content-type', 'text/javascript; charset=utf-8')
      if (rel === 'manifest.webmanifest') res.header('content-type', 'application/manifest+json')
    }
  })
  const page = fs.readFileSync(index)
  app.setNotFoundHandler((req, reply) => {
    const url = req.url.split('?')[0]!
    if ((req.method === 'GET' || req.method === 'HEAD') && !SERVER_PATHS.test(url) && !path.extname(url)) {
      return reply.code(200).header('cache-control', 'no-cache').type('text/html; charset=utf-8').send(page)
    }
    // Fastify's own answer, as without the client.
    return reply.code(404).send({ message: `Route ${req.method}:${url} not found`, error: 'Not Found', statusCode: 404 })
  })
  app.log.info(`[WebClient] Serving the Talevault web client from ${dir}`)
  return true
}
