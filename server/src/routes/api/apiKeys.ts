import { randomUUID } from 'node:crypto'
import type { FastifyInstance } from 'fastify'
import type { Ctx } from '../../context.js'
import { sendStatus } from '../../http.js'
import { apiKeyToJSON, apiKeys } from '../../models/apiKey.js'
import { isAdminOrUp, users } from '../../models/user.js'

/** /api/api-keys: admin-only. Ported from server/controllers/ApiKeyController.js (GPL-3.0). */
export async function apiKeyRoutes(app: FastifyInstance, ctx: Ctx) {
  const { db } = ctx

  app.addHook('preHandler', async (req, reply) => {
    if (req.routeOptions.url?.includes('/api-keys') && !isAdminOrUp(req.user)) return sendStatus(reply, 403)
  })

  app.get('/api-keys', async () => ({ apiKeys: apiKeys.all(db).map((k) => apiKeyToJSON(db, k)) }))

  app.post('/api-keys', async (req, reply) => {
    const body = (req.body ?? {}) as { name?: unknown; expiresIn?: unknown; userId?: unknown; isActive?: unknown }
    if (!body.name || typeof body.name !== 'string') return sendStatus(reply, 400)
    if (body.expiresIn && (typeof body.expiresIn !== 'number' || body.expiresIn <= 0)) return sendStatus(reply, 400)
    if (!body.userId || typeof body.userId !== 'string') return sendStatus(reply, 400)
    const user = users.byId(db, body.userId)
    if (!user) return sendStatus(reply, 400)
    if (user.type === 'root' && req.user.type !== 'root') return sendStatus(reply, 403)

    const id = randomUUID()
    const expiresIn = typeof body.expiresIn === 'number' ? body.expiresIn : undefined
    const apiKey = ctx.tokens.generateApiKey(id, body.name, expiresIn)
    const row = apiKeys.create(db, {
      id,
      name: body.name,
      expiresAt: expiresIn ? new Date(Date.now() + expiresIn * 1000) : null,
      userId: body.userId,
      isActive: !!body.isActive,
      createdByUserId: req.user.id
    })
    const { createdByUser: _c, ...json } = apiKeyToJSON(db, row)
    return { apiKey: { apiKey, ...json } }
  })

  app.patch<{ Params: { id: string } }>('/api-keys/:id', async (req, reply) => {
    const key = apiKeys.byId(db, req.params.id)
    if (!key) return sendStatus(reply, 404)
    const owner = key.userId ? users.byId(db, key.userId) : null
    if (owner?.type === 'root' && req.user.type !== 'root') return sendStatus(reply, 403)

    const body = (req.body ?? {}) as { userId?: unknown; isActive?: unknown }
    const changes: { userId?: string; isActive?: boolean } = {}
    if (body.userId !== undefined) {
      if (typeof body.userId !== 'string') return sendStatus(reply, 400)
      const user = users.byId(db, body.userId)
      if (!user) return sendStatus(reply, 400)
      if (user.type === 'root' && req.user.type !== 'root') return sendStatus(reply, 403)
      if (key.userId !== body.userId) changes.userId = body.userId
    }
    if (body.isActive !== undefined) {
      if (typeof body.isActive !== 'boolean') return sendStatus(reply, 400)
      if (!!key.isActive !== body.isActive) changes.isActive = body.isActive
    }
    apiKeys.update(db, key.id, changes)
    const { createdByUser: _c, ...json } = apiKeyToJSON(db, apiKeys.byId(db, key.id)!)
    return { apiKey: json }
  })

  app.delete<{ Params: { id: string } }>('/api-keys/:id', async (req, reply) => {
    if (!apiKeys.byId(db, req.params.id)) return sendStatus(reply, 404)
    apiKeys.delete(db, req.params.id)
    return sendStatus(reply, 200)
  })
}
