// Shelf Server: what the vendored podcast code needs from the server, which sets these at start-up.
module.exports = {
  /** (url, { headers, timeoutMs }) => Promise<{ headers, data: Buffer }>, through the SSRF guard. */
  fetchBytes: null,
  /** (url, timeoutMs) => Promise<any>: a JSON GET (iTunes search). */
  fetchJson: null,
  /** Upstream's global.PodcastDownloadTimeout (PODCAST_DOWNLOAD_TIMEOUT, default 30 s). */
  podcastDownloadTimeout: 30000
}
