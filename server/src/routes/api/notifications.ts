// TaleVault Server: an Audiobookshelf-compatible server.
// Ported from Audiobookshelf's NotificationController and EmailController, and MeController's ereader devices
// (https://github.com/advplyr/audiobookshelf), GPL-3.0. Changes: Fastify routes in place of Express.
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { canAccessEreaderDevice } from '../../auth/login.js'
import type { Ctx } from '../../context.js'
import { readEmailSettings, saveEmailSettings, transportOptions, updateEmailSettings } from '../../email/settings.js'
import { SmtpTransport } from '../../email/smtp.js'
import { sendStatus, sendText } from '../../http.js'
import { canAccessItem, loadItem } from '../../models/media.js'
import { isAdminOrUp } from '../../models/user.js'
import {
  createNotification,
  notificationData,
  updateNotification,
  updateNotificationSettings,
  type Notification
} from '../../notifications/manager.js'
import { COMPAT_SERVER_VERSION } from '../../version.js'

export async function notificationRoutes(app: FastifyInstance, ctx: Ctx) {
  /** Upstream's middleware: admins only, and :id must name a notification. */
  function guard(req: FastifyRequest, reply: FastifyReply): Notification | true | null {
    if (!isAdminOrUp(req.user)) {
      sendStatus(reply, 403)
      return null
    }
    const id = (req.params as { id?: string }).id
    if (id) {
      const n = ctx.notifications.settings.notifications.find((x) => x.id === id)
      if (!n) {
        sendStatus(reply, 404)
        return null
      }
      return n
    }
    return true
  }

  app.get('/notifications', async (req, reply) => {
    if (!guard(req, reply)) return reply
    return { data: notificationData, settings: ctx.notifications.settings }
  })

  app.patch('/notifications', async (req, reply) => {
    if (!guard(req, reply)) return reply
    const s = ctx.notifications.settings
    if (updateNotificationSettings(s, req.body)) ctx.notifications.save()
    return sendStatus(reply, 200)
  })

  app.get('/notificationdata', async (req, reply) => {
    if (!guard(req, reply)) return reply
    return notificationData
  })

  app.get<{ Querystring: { fail?: string } }>('/notifications/test', async (req, reply) => {
    if (!guard(req, reply)) return reply
    await ctx.notifications.triggerNotification('onTest', { version: `v${COMPAT_SERVER_VERSION}` }, req.query.fail === '1')
    return sendStatus(reply, 200)
  })

  app.post('/notifications', async (req, reply) => {
    if (!guard(req, reply)) return reply
    const s = ctx.notifications.settings
    if (createNotification(s, req.body)) ctx.notifications.save()
    return s
  })

  app.delete<{ Params: { id: string } }>('/notifications/:id', async (req, reply) => {
    const n = guard(req, reply)
    if (!n) return reply
    const s = ctx.notifications.settings
    const before = s.notifications.length
    s.notifications = s.notifications.filter((x) => x.id !== (n as Notification).id)
    if (s.notifications.length !== before) ctx.notifications.save()
    return s
  })

  app.patch<{ Params: { id: string } }>('/notifications/:id', async (req, reply) => {
    if (!guard(req, reply)) return reply
    const s = ctx.notifications.settings
    if (updateNotification(ctx, s, req.body)) ctx.notifications.save()
    return s
  })

  app.get<{ Params: { id: string } }>('/notifications/:id/test', async (req, reply) => {
    const n = guard(req, reply)
    if (!n) return reply
    if (!ctx.notifications.settings.appriseApiUrl) return sendText(reply, 400, 'Apprise is not configured')
    const success = await ctx.notifications.sendTestNotification(n as Notification)
    return sendStatus(reply, success ? 200 : 500)
  })

  // ---------- Email (send to e-reader) ----------

  const admin = (req: FastifyRequest, reply: FastifyReply) => {
    if (isAdminOrUp(req.user)) return true
    sendStatus(reply, 404)
    return false
  }

  app.get('/emails/settings', async (req, reply) => {
    if (!admin(req, reply)) return reply
    return { settings: readEmailSettings(ctx) }
  })

  app.patch('/emails/settings', async (req, reply) => {
    if (!admin(req, reply)) return reply
    const s = readEmailSettings(ctx)
    if (updateEmailSettings(ctx, s, req.body)) saveEmailSettings(ctx, s)
    return { settings: s }
  })

  /** Verifies the SMTP settings, then sends: 200, or 400 with why. */
  async function sendMail(reply: FastifyReply, mail: Parameters<SmtpTransport['sendMail']>[0], what: string) {
    const s = readEmailSettings(ctx)
    const transport = new SmtpTransport(transportOptions(s))
    try {
      await transport.verify()
    } catch (err) {
      app.log.error({ err }, '[EmailManager] Failed to verify SMTP connection config')
      return sendText(reply, 400, 'Failed to verify SMTP connection configuration')
    }
    try {
      const result = await transport.sendMail({ ...mail, from: s.fromAddress })
      app.log.info(`[EmailManager] ${what} sent successfully ${result.response}`)
      return sendStatus(reply, 200)
    } catch (err) {
      app.log.error({ err }, `[EmailManager] Failed to send ${what}`)
      return sendText(reply, 400, (err as Error).message || `Failed to send ${what}`)
    }
  }

  app.post('/emails/test', async (req, reply) => {
    if (!admin(req, reply)) return reply
    app.log.info('[EmailManager] Sending test email')
    const s = readEmailSettings(ctx)
    return sendMail(reply, { from: s.fromAddress, to: s.testAddress || s.fromAddress, subject: 'Test email from Audiobookshelf', text: 'Success!' }, 'test email')
  })

  const validDevices = (reply: FastifyReply, devices: unknown): devices is any[] => {
    if (!devices || !Array.isArray(devices)) {
      sendText(reply, 400, 'Invalid payload. ereaderDevices array required')
      return false
    }
    return true
  }

  app.post('/emails/ereader-devices', async (req, reply) => {
    if (!admin(req, reply)) return reply
    const devices = ((req.body ?? {}) as { ereaderDevices?: unknown }).ereaderDevices
    if (!validDevices(reply, devices)) return reply
    for (const d of devices) if (!d.name || !d.email) return sendText(reply, 400, 'Invalid payload. ereaderDevices array items must have name and email')
    const s = readEmailSettings(ctx)
    if (updateEmailSettings(ctx, s, { ereaderDevices: devices })) {
      saveEmailSettings(ctx, s)
      ctx.sockets.adminEmitter('ereader-devices-updated', { ereaderDevices: s.ereaderDevices })
    }
    return { ereaderDevices: s.ereaderDevices }
  })

  app.post('/emails/send-ebook-to-device', async (req, reply) => {
    const body = (req.body ?? {}) as { libraryItemId?: string; deviceName?: string }
    const s = readEmailSettings(ctx)
    const device = s.ereaderDevices.find((d) => d.name === body.deviceName)
    if (!device) return sendText(reply, 404, 'Ereader device not found')
    if (!canAccessEreaderDevice(device, req.user)) return sendStatus(reply, 403)
    const item = typeof body.libraryItemId === 'string' ? loadItem(ctx.db, body.libraryItemId) : null
    if (!item) return sendText(reply, 404, 'Library item not found')
    if (!canAccessItem(req.user, item)) return sendStatus(reply, 403)
    const ebookFile = item.media.kind === 'book' ? item.media.ebookFile : null
    if (!ebookFile) return sendText(reply, 404, 'Ebook file not found')
    const meta = ebookFile.metadata as unknown as { filename: string; path: string }
    app.log.info(`[EmailManager] Sending ebook "${meta.filename}" to device "${device.name}"/"${device.email}"`)
    return sendMail(
      reply,
      { from: s.fromAddress, to: device.email, subject: 'Here is your Ebook!', html: '<div dir="auto"></div>', attachments: [{ filename: meta.filename, path: meta.path }] },
      'ebook to device'
    )
  })

  app.post('/me/ereader-devices', async (req, reply) => {
    const devices = ((req.body ?? {}) as { ereaderDevices?: unknown }).ereaderDevices
    if (!validDevices(reply, devices)) return reply
    const user = req.user
    for (const d of devices) {
      if (!d.name || !d.email) return sendText(reply, 400, 'Invalid payload. ereaderDevices array items must have name and email')
      if (d.availabilityOption !== 'specificUsers' || d.users?.length !== 1 || d.users[0] !== user.id)
        return sendText(reply, 400, 'Invalid payload. ereaderDevices array items must have availabilityOption "specificUsers" and only the current user')
    }
    const s = readEmailSettings(ctx)
    const others = s.ereaderDevices.filter((d) => !canAccessEreaderDevice(d, user) || d.users?.length !== 1)
    const all = others.concat(devices)
    const names = new Set<string>()
    if (all.some((d) => (names.has(d.name) ? true : (names.add(d.name), false)))) return sendText(reply, 400, 'Invalid payload. Duplicate "name" field found.')
    if (updateEmailSettings(ctx, s, { ereaderDevices: all })) {
      saveEmailSettings(ctx, s)
      ctx.sockets.clientEmitter(user.id, 'ereader-devices-updated', { ereaderDevices: s.ereaderDevices.filter((d) => canAccessEreaderDevice(d, user)) })
    }
    return { ereaderDevices: s.ereaderDevices.filter((d) => canAccessEreaderDevice(d, user)) }
  })
}
