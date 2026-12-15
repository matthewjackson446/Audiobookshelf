// TaleVault Server: what the copied metadata providers need from the server, which sets these at start-up.
module.exports = {
  /** ({ url, headers, timeout }) => Promise<{ status, headers, data }>: axios 0.27's GET (see src/metadata/http.ts). */
  request: null,
  /** (id) => { url, authHeaderValue } | null: a customMetadataProviders row. */
  findCustomProvider: null
}
