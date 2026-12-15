// TaleVault Server: copied from Audiobookshelf v2.38.0 server/utils/parsers/parseOPML.js (https://github.com/advplyr/audiobookshelf), GPL-3.0.
const h = require('htmlparser2')
const Logger = require('../scan/logger.cjs')

/**
 *
 * @param {string} opmlText
 * @returns {Array<{title: string, feedUrl: string}>
 */
function parse(opmlText) {
  var feeds = []
  var parser = new h.Parser({
    onopentag: (name, attribs) => {
      if (name === 'outline' && attribs.type === 'rss') {
        if (!attribs.xmlurl) {
          Logger.error('[parseOPML] Invalid opml outline tag has no xmlurl attribute')
        } else {
          feeds.push({
            title: attribs.title || attribs.text || '',
            feedUrl: attribs.xmlurl
          })
        }
      }
    }
  })
  parser.write(opmlText)
  return feeds
}
module.exports.parse = parse
