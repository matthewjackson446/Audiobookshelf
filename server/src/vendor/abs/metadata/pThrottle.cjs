// Talevault Server: stands in for p-throttle 4.1.1 (MIT, Sindre Sorhus), as Audnexus uses it: calls to a throttled
// function are spaced so that at most `limit` start in any `interval` ms (the "strict" mode).
module.exports = ({ limit, interval }) => {
  const ticks = []
  function delay() {
    const now = Date.now()
    if (ticks.length < limit) {
      ticks.push(now)
      return 0
    }
    const earliest = ticks.shift() + interval
    if (now >= earliest) {
      ticks.push(now)
      return 0
    }
    ticks.push(earliest)
    return earliest - now
  }
  return (fn) =>
    function (...args) {
      return new Promise((resolve) => setTimeout(() => resolve(fn.apply(this, args)), delay()))
    }
}
