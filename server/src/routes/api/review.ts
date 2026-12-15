// Talevault Server: the review queues' routes, a Talevault addition under /api/shelf (the official server has none).
import type { FastifyInstance } from 'fastify'
import type { Ctx } from '../../context.js'
import { sendStatus, sendText } from '../../http.js'
import { isAdminOrUp } from '../../models/user.js'

type Body = Record<string, unknown>

export async function reviewRoutes(app: FastifyInstance, ctx: Ctx) {
  app.addHook('preHandler', async (req, reply) => {
    if (!isAdminOrUp(req.user)) return sendStatus(reply, 403)
  })

  const bookLibrary = (id: unknown) =>
    typeof id === 'string' ? (ctx.db.prepare("SELECT id FROM libraries WHERE id = ? AND mediaType = 'book'").get(id) as { id: string } | undefined) : undefined

  app.get('/shelf/review/duplicates', async (req, reply) => {
    const lib = bookLibrary((req.query as { libraryId?: string }).libraryId)
    if (!lib) return sendText(reply, 400, 'A book library is needed')
    return { groups: ctx.review.duplicates(lib.id) }
  })

  app.post('/shelf/review/duplicates/dismiss', async (req, reply) => {
    const key = (req.body as Body | undefined)?.key
    if (typeof key !== 'string' || !ctx.review.dismissGroup(key)) return sendStatus(reply, 400)
    return sendStatus(reply, 200)
  })

  app.get('/shelf/review/matches', async (req, reply) => {
    const lib = bookLibrary((req.query as { libraryId?: string }).libraryId)
    if (!lib) return sendText(reply, 400, 'A book library is needed')
    return { matches: ctx.review.matches(lib.id), progress: ctx.review.matchProgress(lib.id) }
  })

  app.post('/shelf/review/matches/find', async (req, reply) => {
    const body = (req.body ?? {}) as Body
    const lib = bookLibrary(body.libraryId)
    if (!lib) return sendText(reply, 400, 'A book library is needed')
    const provider = typeof body.provider === 'string' && body.provider ? body.provider : 'google'
    return { progress: ctx.review.startFindingMatches(lib.id, provider) }
  })

  app.post('/shelf/review/matches/:itemId/resolve', async (req, reply) => {
    if (!ctx.review.resolveMatch((req.params as { itemId: string }).itemId)) return sendStatus(reply, 404)
    return sendStatus(reply, 200)
  })
}
