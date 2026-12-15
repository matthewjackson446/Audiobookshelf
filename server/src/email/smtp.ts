// TaleVault Server: an Audiobookshelf-compatible server.
// A small SMTP client for what upstream uses nodemailer for: verifying a connection, a test email and sending an ebook.
// Behaves as nodemailer's SMTP transport does for these: implicit TLS when secure, otherwise STARTTLS when the server
// offers it, AUTH PLAIN or LOGIN, and a MIME message with an attachment.
import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import tls from 'node:tls'

export interface TransportOptions {
  host: string | null
  port?: number
  secure: boolean
  auth?: { user: string; pass: string }
  tls?: { rejectUnauthorized: boolean }
}

export interface MailOptions {
  from: string | null
  to: string | null
  subject: string
  text?: string
  html?: string
  attachments?: { filename: string; path: string }[]
}

const CONNECTION_TIMEOUT = 2 * 60 * 1000
const GREETING_TIMEOUT = 30 * 1000
const SOCKET_TIMEOUT = 10 * 60 * 1000

/** The bare address of "Name <a@b>" or "a@b". */
function envelopeAddress(value: string | null): string {
  if (!value) return ''
  const m = /<([^>]*)>/.exec(value)
  return (m ? m[1]! : value).trim()
}

const isAscii = (s: string) => /^[\x20-\x7e]*$/.test(s)
const encodeWord = (s: string) => (isAscii(s) ? s : `=?UTF-8?B?${Buffer.from(s, 'utf8').toString('base64')}?=`)
const wrap76 = (b64: string) => b64.replace(/.{1,76}/g, '$&\r\n')

/** A filename parameter, RFC 2231-encoded when it is not plain ASCII. */
function filenameParam(name: string) {
  if (isAscii(name) && !/["\\]/.test(name)) return `filename="${name}"`
  return `filename*=utf-8''${encodeURIComponent(name).replace(/['()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase())}`
}

function contentTypeFor(filename: string) {
  const ext = path.extname(filename).toLowerCase()
  const types: Record<string, string> = {
    '.epub': 'application/epub+zip',
    '.pdf': 'application/pdf',
    '.mobi': 'application/x-mobipocket-ebook',
    '.azw3': 'application/vnd.amazon.mobi8-ebook',
    '.txt': 'text/plain',
    '.rtf': 'application/rtf',
    '.doc': 'application/msword',
    '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    '.html': 'text/html',
    '.cbz': 'application/vnd.comicbook+zip',
    '.cbr': 'application/vnd.comicbook-rar'
  }
  return types[ext] ?? 'application/octet-stream'
}

/** Builds the message: one text or html part, and attachments in a multipart/mixed when there are any. */
export function buildMessage(o: MailOptions, hostname = os.hostname()): string {
  const domain = envelopeAddress(o.from).split('@')[1] || hostname
  const headers = [
    `From: ${o.from ?? ''}`,
    `To: ${o.to ?? ''}`,
    `Subject: ${encodeWord(o.subject)}`,
    `Message-ID: <${randomBytes(16).toString('hex')}@${domain}>`,
    `Date: ${new Date().toUTCString().replace('GMT', '+0000')}`,
    'MIME-Version: 1.0'
  ]
  const bodyPart = () => {
    const type = o.html !== undefined ? 'text/html' : 'text/plain'
    const content = o.html ?? o.text ?? ''
    if (isAscii(content.replace(/\r?\n/g, ''))) return [`Content-Type: ${type}; charset=utf-8`, 'Content-Transfer-Encoding: 7bit', '', content.replace(/\r?\n/g, '\r\n')]
    return [`Content-Type: ${type}; charset=utf-8`, 'Content-Transfer-Encoding: base64', '', wrap76(Buffer.from(content, 'utf8').toString('base64')).trimEnd()]
  }
  if (!o.attachments?.length) return [...headers, ...bodyPart()].join('\r\n') + '\r\n'

  const boundary = `--_shelf-${randomBytes(12).toString('hex')}`
  const lines = [...headers, `Content-Type: multipart/mixed; boundary="${boundary}"`, '', `--${boundary}`, ...bodyPart()]
  for (const a of o.attachments) {
    const data = fs.readFileSync(a.path)
    lines.push(
      `--${boundary}`,
      `Content-Type: ${contentTypeFor(a.filename)}; name="${encodeWord(a.filename)}"`,
      'Content-Transfer-Encoding: base64',
      `Content-Disposition: attachment; ${filenameParam(a.filename)}`,
      '',
      wrap76(data.toString('base64')).trimEnd()
    )
  }
  lines.push(`--${boundary}--`, '')
  return lines.join('\r\n')
}

class SmtpError extends Error {
  constructor(
    message: string,
    readonly responseCode?: number
  ) {
    super(message)
  }
}

/** One SMTP conversation. */
class Connection {
  private socket!: net.Socket
  private buffer = ''
  private waiting: ((line: { code: number; text: string } | Error) => void) | null = null
  private lines: string[] = []
  private closedError: Error | null = null
  extensions: string[] = []

  constructor(private readonly o: TransportOptions) {}

  async open() {
    const host = this.o.host || 'localhost'
    const port = this.o.port || (this.o.secure ? 465 : 587)
    const tlsOptions = { servername: net.isIP(host) ? undefined : host, rejectUnauthorized: this.o.tls?.rejectUnauthorized ?? true }
    this.socket = await new Promise<net.Socket>((resolve, reject) => {
      const s = this.o.secure ? tls.connect({ host, port, ...tlsOptions }) : net.connect({ host, port })
      const timer = setTimeout(() => {
        s.destroy()
        reject(new SmtpError('Connection timeout'))
      }, CONNECTION_TIMEOUT)
      s.once(this.o.secure ? 'secureConnect' : 'connect', () => {
        clearTimeout(timer)
        resolve(s)
      })
      s.once('error', (err) => {
        clearTimeout(timer)
        reject(err)
      })
    })
    this.listen()
    const greeting = await this.read(GREETING_TIMEOUT)
    if (greeting.code !== 220) throw new SmtpError(`Invalid greeting. response=${greeting.text}`, greeting.code)
    await this.ehlo()
    if (!this.o.secure && this.extensions.includes('STARTTLS')) {
      await this.expect('STARTTLS', 220)
      this.socket.removeAllListeners('data')
      this.socket = await new Promise<tls.TLSSocket>((resolve, reject) => {
        const s = tls.connect({ socket: this.socket, ...tlsOptions }, () => resolve(s))
        s.once('error', reject)
      })
      this.listen()
      await this.ehlo()
    }
    if (this.o.auth) await this.login(this.o.auth)
  }

  private listen() {
    this.socket.setTimeout(SOCKET_TIMEOUT, () => this.socket.destroy(new SmtpError('Timeout')))
    this.socket.on('data', (chunk) => {
      this.buffer += chunk.toString('utf8')
      let i: number
      while ((i = this.buffer.indexOf('\n')) >= 0) {
        this.lines.push(this.buffer.slice(0, i).replace(/\r$/, ''))
        this.buffer = this.buffer.slice(i + 1)
      }
      this.flush()
    })
    const closed = (err?: Error) => {
      this.closedError = err ?? new SmtpError('Connection closed unexpectedly')
      const w = this.waiting
      this.waiting = null
      w?.(this.closedError)
    }
    this.socket.on('error', closed)
    this.socket.on('close', () => closed())
  }

  /** Hands a complete (possibly multi-line) reply to the waiting reader. */
  private flush() {
    if (!this.waiting) return
    const end = this.lines.findIndex((l) => /^\d{3}(?: |$)/.test(l))
    if (end < 0) return
    const reply = this.lines.splice(0, end + 1)
    const w = this.waiting
    this.waiting = null
    w({ code: parseInt(reply[end]!.slice(0, 3)), text: reply.join('\n') })
  }

  private read(timeout = SOCKET_TIMEOUT): Promise<{ code: number; text: string }> {
    return new Promise((resolve, reject) => {
      if (this.closedError) return reject(this.closedError)
      const timer = setTimeout(() => {
        this.waiting = null
        reject(new SmtpError('Timeout'))
      }, timeout)
      this.waiting = (r) => {
        clearTimeout(timer)
        if (r instanceof Error) reject(r)
        else resolve(r)
      }
      this.flush()
    })
  }

  private async command(line: string) {
    this.socket.write(line + '\r\n')
    return this.read()
  }

  private async expect(line: string, ...codes: number[]) {
    const r = await this.command(line)
    if (!codes.includes(r.code)) throw new SmtpError(`${line.split(' ')[0]} failed: ${r.text}`, r.code)
    return r
  }

  private async ehlo() {
    const name = os.hostname() || 'localhost'
    let r = await this.command(`EHLO ${name}`)
    if (r.code !== 250) {
      r = await this.command(`HELO ${name}`)
      if (r.code !== 250) throw new SmtpError(`Invalid response for EHLO/HELO: ${r.text}`, r.code)
      this.extensions = []
      return
    }
    this.extensions = r.text
      .split('\n')
      .slice(1)
      .map((l) => l.slice(4).trim().toUpperCase())
  }

  private async login(auth: { user: string; pass: string }) {
    const authLine = this.extensions.find((e) => e.startsWith('AUTH')) ?? ''
    const methods = authLine.replace(/^AUTH[ =]/, '').split(/\s+/)
    let r: { code: number; text: string }
    if (methods.includes('PLAIN') || !methods.includes('LOGIN')) {
      r = await this.command(`AUTH PLAIN ${Buffer.from(`\u0000${auth.user}\u0000${auth.pass}`, 'utf8').toString('base64')}`)
    } else {
      r = await this.command('AUTH LOGIN')
      if (r.code === 334) r = await this.command(Buffer.from(auth.user, 'utf8').toString('base64'))
      if (r.code === 334) r = await this.command(Buffer.from(auth.pass, 'utf8').toString('base64'))
    }
    if (r.code !== 235) throw new SmtpError(`Invalid login: ${r.text}`, r.code)
  }

  async send(from: string, to: string[], message: string) {
    await this.expect(`MAIL FROM:<${from}>`, 250)
    for (const rcpt of to) await this.expect(`RCPT TO:<${rcpt}>`, 250, 251)
    await this.expect('DATA', 354)
    // Dot-stuffing, then the terminator.
    const body = message.replace(/\r?\n/g, '\r\n').replace(/^\./gm, '..')
    this.socket.write(body.endsWith('\r\n') ? body : body + '\r\n')
    const r = await this.command('.')
    if (r.code !== 250) throw new SmtpError(`Message failed: ${r.text}`, r.code)
    return r.text
  }

  async quit() {
    try {
      this.socket.write('QUIT\r\n')
    } catch {
      /* closing anyway */
    }
    this.socket.end()
  }

  destroy() {
    this.socket?.destroy()
  }
}

export class SmtpTransport {
  constructor(private readonly o: TransportOptions) {}

  /** Connects, says hello, upgrades and logs in, as nodemailer's verify(). */
  async verify(): Promise<true> {
    const c = new Connection(this.o)
    try {
      await c.open()
      await c.quit()
      return true
    } finally {
      c.destroy()
    }
  }

  async sendMail(mail: MailOptions): Promise<{ response: string }> {
    if (!mail.to) throw new SmtpError('No recipients defined')
    const c = new Connection(this.o)
    try {
      await c.open()
      const to = mail.to
        .split(',')
        .map((s) => envelopeAddress(s))
        .filter(Boolean)
      const response = await c.send(envelopeAddress(mail.from), to, buildMessage(mail))
      await c.quit()
      return { response }
    } finally {
      c.destroy()
    }
  }
}
