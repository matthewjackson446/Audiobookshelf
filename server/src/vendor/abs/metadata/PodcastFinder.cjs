// TaleVault Server: copied from Audiobookshelf v2.38.0 server/finders/PodcastFinder.js (https://github.com/advplyr/audiobookshelf), GPL-3.0. Shelf: requires point at the copies beside this file.
const Logger = require('../scan/logger.cjs')
const iTunes = require('./iTunes.cjs')

class PodcastFinder {
  constructor() {
    this.iTunesApi = new iTunes()
  }

  /**
   *
   * @param {string} term
   * @param {{country:string}} options
   * @returns {Promise<import('../providers/iTunes').iTunesPodcastSearchResult[]>}
   */
  async search(term, options = {}) {
    if (!term) return null
    Logger.debug(`[iTunes] Searching for podcast with term "${term}"`)
    const results = await this.iTunesApi.searchPodcasts(term, options)
    Logger.debug(`[iTunes] Podcast search for "${term}" returned ${results.length} results`)
    return results
  }

  /**
   * @param {string} term
   * @returns {Promise<string[]>}
   */
  async findCovers(term) {
    if (!term) return null
    Logger.debug(`[iTunes] Searching for podcast covers with term "${term}"`)
    const results = await this.iTunesApi.searchPodcasts(term)
    if (!results) return []
    return results.map((r) => r.cover).filter((r) => r)
  }
}
module.exports = new PodcastFinder()
