import type { FastifyInstance } from 'fastify'
import { loginPayload } from '../../auth/login.js'
import type { Ctx } from '../../context.js'
import { userToJSONForBrowser } from '../../models/user.js'

export async function meRoutes(app: FastifyInstance, ctx: Ctx) {
  app.post('/authorize', async (req) => loginPayload(ctx, req.user))
  app.get('/me', async (req) => userToJSONForBrowser(ctx.db, req.user))
}
