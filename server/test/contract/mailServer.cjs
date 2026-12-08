// A fake Apprise API and SMTP server for the notifications contract test, run both inside the official server's
// container and beside our server. Each request is appended to <log> as a JSON line.
//   node mailServer.cjs <httpPort> <smtpPort> <log>
// Apprise: POST any path; a body whose title contains "FAIL" gets a 500. SMTP: no TLS, AUTH PLAIN and LOGIN, and
// the user "wrong" is refused.
const fs = require('node:fs')
const http = require('node:http')
const net = require('node:net')

function createMailServers(log) {
  const record = (entry) => fs.appendFileSync(log, JSON.stringify(entry) + '\n')

  const apprise = http.createServer((req, res) => {
    let body = ''
    req.on('data', (c) => (body += c))
    req.on('end', () => {
      let json = null
      try {
        json = JSON.parse(body)
      } catch {}
      record({ kind: 'apprise', method: req.method, url: req.url, contentType: req.headers['content-type'], body: json })
      const fail = json && String(json.title).includes('FAIL')
      res.writeHead(fail ? 500 : 200, { 'content-type': 'application/json' })
      res.end(JSON.stringify(fail ? { error: 'nope' } : { ok: true }))
    })
  })

  const smtp = net.createServer((socket) => {
    const session = { kind: 'smtp', auth: null, from: null, to: [], data: null }
    let buffer = ''
    let mode = 'command'
    let dataLines = []
    let loginUser = null
    const send = (line) => socket.write(line + '\r\n')
    send('220 fake.smtp ESMTP ready')
    socket.on('data', (chunk) => {
      buffer += chunk.toString('utf8')
      let i
      while ((i = buffer.indexOf('\r\n')) >= 0) {
        const line = buffer.slice(0, i)
        buffer = buffer.slice(i + 2)
        if (mode === 'data') {
          if (line === '.') {
            mode = 'command'
            session.data = dataLines.join('\r\n')
            record({ ...session })
            send('250 OK queued')
          } else dataLines.push(line.startsWith('..') ? line.slice(1) : line)
          continue
        }
        if (mode === 'login-user') {
          loginUser = Buffer.from(line, 'base64').toString('utf8')
          mode = 'login-pass'
          send('334 UGFzc3dvcmQ6')
          continue
        }
        if (mode === 'login-pass') {
          mode = 'command'
          session.auth = { method: 'LOGIN', user: loginUser }
          send(loginUser === 'wrong' ? '535 5.7.8 Authentication failed' : '235 2.7.0 Accepted')
          continue
        }
        const [verb, ...rest] = line.split(' ')
        const arg = rest.join(' ')
        switch (verb.toUpperCase()) {
          case 'EHLO':
            send('250-fake.smtp')
            send('250-AUTH PLAIN LOGIN')
            send('250 8BITMIME')
            break
          case 'HELO':
            send('250 fake.smtp')
            break
          case 'AUTH': {
            const [method, initial] = arg.split(' ')
            if (method.toUpperCase() === 'PLAIN') {
              const user = Buffer.from(initial || '', 'base64').toString('utf8').split('\u0000')[1]
              session.auth = { method: 'PLAIN', user }
              send(user === 'wrong' ? '535 5.7.8 Authentication failed' : '235 2.7.0 Accepted')
            } else {
              mode = 'login-user'
              send('334 VXNlcm5hbWU6')
            }
            break
          }
          case 'MAIL':
            session.from = arg.replace(/^FROM:/i, '').trim()
            send('250 OK')
            break
          case 'RCPT':
            session.to.push(arg.replace(/^TO:/i, '').trim())
            send('250 OK')
            break
          case 'DATA':
            mode = 'data'
            dataLines = []
            send('354 End data with <CR><LF>.<CR><LF>')
            break
          case 'RSET':
            send('250 OK')
            break
          case 'NOOP':
            send('250 OK')
            break
          case 'QUIT':
            send('221 Bye')
            socket.end()
            break
          default:
            send('502 Command not implemented')
        }
      }
    })
    socket.on('error', () => {})
  })
  return { apprise, smtp }
}

module.exports = { createMailServers }

if (require.main === module) {
  const [httpPort, smtpPort, log] = process.argv.slice(2)
  const { apprise, smtp } = createMailServers(log)
  apprise.listen(Number(httpPort), '0.0.0.0')
  smtp.listen(Number(smtpPort), '0.0.0.0')
}
