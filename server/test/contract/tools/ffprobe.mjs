import { run } from './dockerTool.mjs'
run('ffprobe', process.argv.slice(2))
