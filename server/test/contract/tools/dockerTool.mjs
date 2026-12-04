// Runs ffprobe or ffmpeg inside the official server's container, for test machines without them. Shelf Server runs
// a .mjs FFPROBE_PATH/FFMPEG_PATH under Node, so the contract tests point those at the two wrappers beside this file.
//   SHIM_CONTAINER     container name (default shelf-e2e-abs)
//   SHIM_LOCAL_ROOT    local folder whose copy sits at SHIM_REMOTE_ROOT in the container
//   SHIM_REMOTE_ROOT   that folder's path in the container (default '')
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { randomBytes } from 'node:crypto'

export function run(tool, args) {
  const container = process.env.SHIM_CONTAINER || 'shelf-e2e-abs'
  const localRoot = (process.env.SHIM_LOCAL_ROOT || '').replace(/\\/g, '/')
  const remoteRoot = process.env.SHIM_REMOTE_ROOT || ''
  const env = { ...process.env, MSYS_NO_PATHCONV: '1' }
  const toRemote = (a) => {
    const p = a.replace(/\\/g, '/')
    return localRoot && p.startsWith(localRoot) ? remoteRoot + p.slice(localRoot.length) : a
  }
  let localOutput = null
  let remoteOutput = null
  let keepRemote = false
  let mapped = args.map(toRemote)
  // Input from stdin (a podcast episode download: -i pipe:0) is passed through.
  const stdin = args.includes('pipe:0')
  if (tool === 'ffmpeg') {
    // The last argument is the output file: written in the container, then copied out. A downloaded episode is
    // also kept at its mapped path there, for ffprobe to read next.
    localOutput = args[args.length - 1]
    const mappedOutput = mapped[mapped.length - 1]
    keepRemote = stdin && mappedOutput !== localOutput
    remoteOutput = keepRemote ? mappedOutput : `/tmp/shim-${randomBytes(6).toString('hex')}${path.extname(localOutput)}`
    if (keepRemote) spawnSync('docker', ['exec', container, 'mkdir', '-p', path.posix.dirname(remoteOutput)], { stdio: 'ignore', env })
    mapped = [...mapped.slice(0, -1), remoteOutput]
  }
  const r = spawnSync('docker', ['exec', ...(stdin ? ['-i'] : []), container, tool, ...mapped], { stdio: [stdin ? 'inherit' : 'ignore', 'inherit', 'inherit'], env })
  if (r.status !== 0) process.exit(r.status ?? 1)
  if (localOutput) {
    fs.mkdirSync(path.dirname(localOutput), { recursive: true })
    const cp = spawnSync('docker', ['cp', `${container}:${remoteOutput}`, localOutput], { stdio: 'ignore', env })
    if (!keepRemote) spawnSync('docker', ['exec', container, 'rm', '-f', remoteOutput], { stdio: 'ignore', env })
    if (cp.status !== 0) process.exit(cp.status ?? 1)
  }
  process.exit(0)
}
