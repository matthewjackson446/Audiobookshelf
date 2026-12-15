// Talevault Server: copied from Audiobookshelf v2.38.0 server/utils/index.js (https://github.com/advplyr/audiobookshelf),
// GPL-3.0. Only xmlToJSON, which the parsers use.
const { parseString } = require('./xml2js.cjs')
const Logger = require('./logger.cjs')

const xmlToJSON = (xml) => {
  return new Promise((resolve, reject) => {
    parseString(xml, (err, results) => {
      if (err) {
        Logger.error(`[xmlToJSON] Error`, err)
        resolve(null)
      } else {
        resolve(results)
      }
    })
  })
}
module.exports.xmlToJSON = xmlToJSON
