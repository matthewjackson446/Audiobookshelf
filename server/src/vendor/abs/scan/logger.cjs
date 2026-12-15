// TaleVault Server: stands in for upstream's Logger. The server points `sink` at its pino logger.
const levels = ['TRACE', 'DEBUG', 'INFO', 'WARN', 'ERROR', 'FATAL', 'NOTE']
const logger = {
  /** @type {null | ((level: 'debug'|'info'|'warn'|'error', args: unknown[]) => void)} */
  sink: null,
  getLogLevelString: (level) => levels[level] || 'UNKNOWN'
}
for (const level of ['debug', 'info', 'warn', 'error']) logger[level] = (...args) => logger.sink?.(level, args)
module.exports = logger
