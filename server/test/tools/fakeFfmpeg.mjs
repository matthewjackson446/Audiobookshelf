// Stands in for ffmpeg in the podcast tests: copies stdin (-i pipe:0) to the output (the last argument) and logs the
// arguments to $FAKE_FFMPEG_LOG. Exits 1 without writing when $FAKE_FFMPEG_FAIL is set.
import fs from 'node:fs'

const args = process.argv.slice(2)
if (process.env.FAKE_FFMPEG_LOG) fs.appendFileSync(process.env.FAKE_FFMPEG_LOG, JSON.stringify(args) + '\n')
if (process.env.FAKE_FFMPEG_FAIL) {
  process.stdin.resume()
  process.stdin.on('end', () => process.exit(1))
} else {
  const out = fs.createWriteStream(args[args.length - 1])
  process.stdin.pipe(out)
  out.on('finish', () => process.exit(0))
}
