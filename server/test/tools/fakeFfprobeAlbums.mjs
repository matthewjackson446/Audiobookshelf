// Stands in for ffprobe in the review tests: like fakeFfprobe, but a file named "<album>__<name>.mp3" is tagged
// with that album, so one folder can hold files that look like two books.
import fs from 'node:fs'
import path from 'node:path'

const file = process.argv[process.argv.length - 1]
const size = fs.existsSync(file) ? fs.statSync(file).size : 0
const base = path.basename(file)
const album = base.includes('__') ? base.split('__')[0] : undefined
process.stdout.write(
  JSON.stringify({
    streams: [{ index: 0, codec_name: 'mp3', codec_type: 'audio', sample_rate: '44100', channels: 2, channel_layout: 'stereo', time_base: '1/14112000', duration: '61.500000', bit_rate: '128000' }],
    chapters: [],
    format: { filename: file, nb_streams: 1, format_name: 'mp3', duration: '61.500000', size: String(size), bit_rate: '128000', tags: album ? { album } : {} }
  })
)
