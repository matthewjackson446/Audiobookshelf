import { run } from './dockerTool.mjs'
run('ffmpeg', process.argv.slice(2))
