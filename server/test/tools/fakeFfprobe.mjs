// Stands in for ffprobe in the podcast tests: every file is a 61.5 second stereo MP3.
import fs from 'node:fs'

const file = process.argv[process.argv.length - 1]
const size = fs.existsSync(file) ? fs.statSync(file).size : 0
process.stdout.write(
  JSON.stringify({
    streams: [
      {
        index: 0,
        codec_name: 'mp3',
        codec_long_name: 'MP3 (MPEG audio layer 3)',
        codec_type: 'audio',
        sample_rate: '44100',
        channels: 2,
        channel_layout: 'stereo',
        time_base: '1/14112000',
        duration: '61.500000',
        bit_rate: '128000'
      }
    ],
    chapters: [],
    format: { filename: file, nb_streams: 1, format_name: 'mp3', duration: '61.500000', size: String(size), bit_rate: '128000', tags: {} }
  })
)
