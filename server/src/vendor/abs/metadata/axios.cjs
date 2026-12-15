// TaleVault Server: stands in for axios 0.27, the HTTP client the copied providers use (only `get` is needed). The
// query string is built as axios builds it; runtime.request does the rest (proxy variables, redirects, JSON).
const runtime = require('./runtime.cjs')

// axios 0.27 lib/helpers/buildURL.js
function encode(val) {
  return encodeURIComponent(val).replace(/%3A/gi, ':').replace(/%24/g, '$').replace(/%2C/gi, ',').replace(/%20/g, '+').replace(/%5B/gi, '[').replace(/%5D/gi, ']')
}
function buildURL(url, params) {
  if (!params) return url
  let serialized
  if (params instanceof URLSearchParams) {
    serialized = params.toString()
  } else {
    const parts = []
    for (const [key, val] of Object.entries(params)) {
      if (val === null || typeof val === 'undefined') continue
      const k = Array.isArray(val) ? key + '[]' : key
      for (let v of Array.isArray(val) ? val : [val]) {
        if (v instanceof Date) v = v.toISOString()
        else if (v !== null && typeof v === 'object') v = JSON.stringify(v)
        parts.push(encode(k) + '=' + encode(v))
      }
    }
    serialized = parts.join('&')
  }
  if (serialized) {
    const hash = url.indexOf('#')
    if (hash !== -1) url = url.slice(0, hash)
    url += (url.indexOf('?') === -1 ? '?' : '&') + serialized
  }
  return url
}

const axios = {
  get(url, config = {}) {
    return runtime.request({ url: buildURL(String(url), config.params), headers: config.headers || {}, timeout: config.timeout || 0 })
  }
}
axios.default = axios
module.exports = axios
