// The Downloads tile's rules, pure: no DOM, no bridge. The page (tile.js) keeps the rows in
// `workshop.storage` and draws them; a Claude session's door call is turned into a row by
// `record`. test/downloads.test.ts runs this file as it ships.
//
// A row is one download, keyed by its label: { size, total, rate, state, time }. `time` is when
// the last update arrived. A row is stale when it has not been updated for STALE_MS and has not
// finished; a finished row (DONE) never goes stale. At most MAX_ROWS rows are kept: when a new
// label arrives, the one updated longest ago is dropped. An update does not move its row.

export const MAX_ROWS = 12
export const STALE_MS = 30000
export const DONE = ['Verified', 'Complete']

/** Bytes as a human string: at most two decimals, B to TB. */
export function bytes(n) {
  let k = Math.max(0, Math.min(4, Math.floor(Math.log10(n || 1) / 3)))
  if (k < 4 && +(n / 1000 ** k).toFixed(2) >= 1000) k++ // 999,999 rounds up to 1 MB, not 1000 KB
  return +(n / 1000 ** k).toFixed(2) + ' ' + ['B', 'KB', 'MB', 'GB', 'TB'][k]
}

export const isDone = (state) => DONE.includes(state)

/** A row's last update is too old and it has not finished. */
export const isStale = (row, now) => !isDone(row.state) && now - row.time > STALE_MS

/** Still downloading with a speed worth showing. */
export const isLive = (row, now) => !isStale(row, now) && row.state === 'Downloading' && row.rate > 0

/** Minutes left as a string: '42m', or '1h 5m' past an hour. */
export function eta(rate, size, total) {
  const minutes = Math.ceil((total - size) / rate / 60)
  return minutes > 59 ? Math.floor(minutes / 60) + 'h ' + minutes % 60 + 'm' : minutes + 'm'
}

/** Percent done as a string, one decimal at most. */
export const percent = (size, total) => Math.floor(1000 * size / total) / 10 + '%'

/**
 * Check an update's arguments and turn them into a row. Throws on anything malformed; the
 * numbers arrive as strings from the door, so they are checked after Number().
 */
export function check(name, current, expected, speed, state) {
  const size = Number(current), total = Number(expected), rate = Number(speed)
  if (!name || name.length > 120 || !Number.isSafeInteger(size) || !Number.isSafeInteger(total) ||
      size < 0 || total <= 0 || size > total || !Number.isFinite(rate) || rate < 0 ||
      !state || state.length > 40) throw Error('Invalid progress')
  return { size, total, rate, state }
}

/** Record one update in `rows` (a Map), keeping at most MAX_ROWS. Returns the row kept. */
export function record(rows, name, current, expected, speed, state, now = Date.now()) {
  const row = check(name, current, expected, speed, state)
  rows.set(name, { ...row, time: now })
  if (rows.size > MAX_ROWS) {
    const others = [...rows].filter(([label]) => label !== name)
    rows.delete(others.reduce((old, r) => (r[1].time < old[1].time ? r : old))[0])
  }
  return rows.get(name)
}
