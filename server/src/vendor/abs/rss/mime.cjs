// Talevault Server: mime-types' lookup() for the audio extensions a feed enclosure can have (false otherwise, as mime-types).
const types = {
  mp3: 'audio/mpeg', m4a: 'audio/mp4', m4b: 'audio/mp4', mp4: 'video/mp4', aac: 'audio/aac', ogg: 'audio/ogg', oga: 'audio/ogg',
  opus: 'audio/ogg', flac: 'audio/x-flac', wav: 'audio/wav', webm: 'video/webm', webma: undefined, mka: 'audio/x-matroska',
  awb: 'audio/amr-wb', wma: 'audio/x-ms-wma', aif: 'audio/x-aiff', aiff: 'audio/x-aiff', caf: 'audio/x-caf'
}
exports.lookup = function lookup(path) {
  if (!path || typeof path !== 'string') return false
  const ext = require('path').extname('x.' + path).toLowerCase().slice(1)
  return (ext && types[ext]) || false
}
