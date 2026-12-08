import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { checkFileIsValidImage, sniffImageType } from '../src/covers.js'
import { downloadFile, isPublicAddress, ssrfFilterDisabled } from '../src/net/download.js'
import { isSameOrSubPath, isStrictSubPath, sanitizeFilename } from '../src/uploads.js'

describe('SSRF guard', () => {
  it('allows only public unicast addresses', () => {
    for (const a of ['8.8.8.8', '1.1.1.1', '2606:4700:4700::1111']) expect(isPublicAddress(a), a).toBe(true)
    for (const a of ['127.0.0.1', '10.1.2.3', '172.16.0.1', '192.168.1.201', '169.254.169.254', '100.64.0.1', '0.0.0.0', '224.0.0.1', '::1', '::', 'fe80::1', 'fd00::1', '::ffff:127.0.0.1', '::ffff:192.168.0.1', 'not-an-ip']) {
      expect(isPublicAddress(a), a).toBe(false)
    }
  })

  it('is switched off only by the official server variables', () => {
    expect(ssrfFilterDisabled('http://x.test/a', {})).toBe(false)
    expect(ssrfFilterDisabled('http://x.test/a', { DISABLE_SSRF_REQUEST_FILTER: '1' })).toBe(true)
    expect(ssrfFilterDisabled('http://x.test/a', { EXP_PROXY_SUPPORT: '1' })).toBe(true)
    expect(ssrfFilterDisabled('http://x.test/a', { SSRF_REQUEST_FILTER_WHITELIST: 'y.test, x.test' })).toBe(true)
    expect(ssrfFilterDisabled('http://z.test/a', { SSRF_REQUEST_FILTER_WHITELIST: 'y.test,x.test' })).toBe(false)
  })

  describe('downloads', () => {
    let server: http.Server
    let base = ''
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shelf-dl-'))
    beforeAll(async () => {
      server = http.createServer((req, res) => {
        if (req.url === '/redirect') return res.writeHead(302, { location: '/image' }).end()
        if (req.url === '/svg') return res.writeHead(200, { 'content-type': 'image/svg+xml' }).end('<svg/>')
        res.writeHead(200, { 'content-type': 'image/png' }).end('png')
      })
      await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
      base = `http://127.0.0.1:${(server.address() as { port: number }).port}`
    })
    afterAll(() => {
      server.close()
      fs.rmSync(dir, { recursive: true, force: true })
    })

    it('refuses loopback addresses and hosts that resolve to them', async () => {
      const prev = { ...process.env }
      delete process.env.DISABLE_SSRF_REQUEST_FILTER
      delete process.env.EXP_PROXY_SUPPORT
      delete process.env.SSRF_REQUEST_FILTER_WHITELIST
      try {
        await expect(downloadFile(`${base}/image`, path.join(dir, 'a'))).rejects.toThrow(/blocked/)
        const port = (server.address() as { port: number }).port
        await expect(downloadFile(`http://localhost:${port}/image`, path.join(dir, 'b'))).rejects.toThrow(/blocked/)
      } finally {
        process.env = prev
      }
    })

    it('follows redirects and checks the content type when allowed', async () => {
      process.env.SSRF_REQUEST_FILTER_WHITELIST = '127.0.0.1'
      try {
        const out = path.join(dir, 'c')
        await downloadFile(`${base}/redirect`, out, { contentTypeFilter: (t) => !!t?.startsWith('image/') && t !== 'image/svg+xml' })
        expect(fs.readFileSync(out, 'utf8')).toBe('png')
        await expect(downloadFile(`${base}/svg`, path.join(dir, 'd'), { contentTypeFilter: (t) => t !== 'image/svg+xml' })).rejects.toThrow(/Invalid content type/)
      } finally {
        delete process.env.SSRF_REQUEST_FILTER_WHITELIST
      }
    })
  })
})

describe('uploads', () => {
  it('sanitizes file names as the official server does', () => {
    expect(sanitizeFilename('Track: 1?.mp3')).toBe('Track - 1.mp3')
    expect(sanitizeFilename('a/b\\c<d>e|f"g*h')).toBe('abcdefgh')
    expect(sanitizeFilename('..')).toBe('')
    expect(sanitizeFilename('con.txt')).toBe('')
    expect(sanitizeFilename('name. . ')).toBe('name')
    expect(sanitizeFilename('a   b')).toBe('a b')
    expect(sanitizeFilename(5)).toBe(false)
    const long = sanitizeFilename('x'.repeat(300) + '.mp3') as string
    expect(long.endsWith('.mp3')).toBe(true)
    expect(Buffer.byteLength(long, 'utf16le')).toBeLessThanOrEqual(255)
  })

  it('keeps uploads inside the library folder', () => {
    const root = path.resolve('/lib')
    expect(isStrictSubPath(root, path.join(root, 'a'))).toBe(true)
    expect(isStrictSubPath(root, root)).toBe(false)
    expect(isSameOrSubPath(root, root)).toBe(true)
    expect(isSameOrSubPath(root, path.join(root, '..', 'other'))).toBe(false)
    expect(isSameOrSubPath(root, path.resolve('/library'))).toBe(false)
    expect(isSameOrSubPath(root, path.join(root, '..lib'))).toBe(true)
  })
})

describe('covers', () => {
  it('sniffs image types and accepts only the supported ones', () => {
    expect(sniffImageType(Buffer.from([0xff, 0xd8, 0xff, 0xe0]))).toBe('jpg')
    expect(sniffImageType(Buffer.from('GIF89a'))).toBe('gif')
    expect(sniffImageType(Buffer.from('RIFF0000WEBP'))).toBe('webp')
    expect(sniffImageType(Buffer.from('hello'))).toBeNull()
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shelf-img-'))
    try {
      const gif = path.join(dir, 'a')
      fs.writeFileSync(gif, 'GIF89a......')
      expect(checkFileIsValidImage(gif)).toEqual({ error: 'Invalid image type gif (Supported: png,jpg,jpeg,webp)' })
      expect(fs.existsSync(gif)).toBe(true)
      expect(checkFileIsValidImage(gif, true)).toHaveProperty('error')
      expect(fs.existsSync(gif)).toBe(false)
      const txt = path.join(dir, 'b')
      fs.writeFileSync(txt, 'plain text')
      expect(checkFileIsValidImage(txt)).toEqual({ error: 'Invalid image' })
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})
