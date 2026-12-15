// Talevault Server: settings the copied scanner code reads from upstream's globals (global.ServerSettings,
// global.MetadataPath, process.env.FFPROBE_PATH). The TypeScript scanner sets these before it scans.
module.exports = {
  metadataPath: null,
  scannerParseSubtitle: false,
  ffprobePath: process.env.FFPROBE_PATH || 'ffprobe'
}
