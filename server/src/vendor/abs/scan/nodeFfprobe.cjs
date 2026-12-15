// Talevault Server: copied from Audiobookshelf v2.38.0 server/libs/nodeFfprobe/index.js
// (https://github.com/advplyr/audiobookshelf), GPL-3.0 (this file: see LICENSE beside it). Changes: require paths; see the notes marked "Talevault".
//
// node-ffprobe modified for audiobookshelf
// SOURCE: https://github.com/ListenerApproved/node-ffprobe
//

const spawn = require('child_process').spawn
const runtime = require('./runtime.cjs')

module.exports = (function () {
  function doProbe(file) {
    return new Promise((resolve, reject) => {
      // Talevault: the path comes from the server's config. A .js/.mjs path runs under Node (the contract tests use one).
      const ffprobePath = runtime.ffprobePath || 'ffprobe'
      const viaNode = /.m?js$/i.test(ffprobePath)
      let proc = spawn(viaNode ? process.execPath : ffprobePath, [...(viaNode ? [ffprobePath] : []), '-hide_banner', '-loglevel', 'fatal', '-show_error', '-show_format', '-show_streams', '-show_programs', '-show_chapters', '-show_private_data', '-print_format', 'json', file])
      let probeData = []
      let errData = []

      proc.stdout.setEncoding('utf8')
      proc.stderr.setEncoding('utf8')

      proc.stdout.on('data', function (data) {
        probeData.push(data)
      })
      proc.stderr.on('data', function (data) {
        errData.push(data)
      })

      proc.on('error', (err) => reject(err))
      proc.on('close', () => {
        try {
          resolve(JSON.parse(probeData.join('')))
        } catch (err) {
          reject(err)
        }
      })
    })
  }

  return doProbe
})()
