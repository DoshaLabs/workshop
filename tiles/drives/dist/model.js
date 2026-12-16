// What the Drives tile says, pure: no DOM, no bridge. test/drives-tile.test.ts runs this file as it ships.

/** 4000753467904 → '4 TB', as drives are sold. */
export function size(n) {
  if (!n) return ''
  const [unit, by] = n >= 1e12 ? ['TB', 1e12] : ['GB', 1e9]
  const v = n / by
  return `${v >= 10 ? Math.round(v) : +v.toFixed(1)} ${unit}`
}

/** ['a', 'b', 'c'] → 'a, b and c' */
export const words = (list) => (list.length < 2 ? list.join('') : `${list.slice(0, -1).join(', ')} and ${list.at(-1)}`)

/** A plugged-in drive: its title, the line under it, and its button. `why` is the last refusal. */
export function row(drive, { busy = false, why = '' } = {}) {
  const title = words(drive.volumes) + (drive.size ? ` · ${size(drive.size)}` : '')
  if (busy) return { title, line: 'Ejecting. Leave it plugged in…', tone: 'warn', button: 'Ejecting…', can: false }
  if (drive.others.length) return { title, line: `Close first: ${words(drive.others)}`, tone: 'warn', button: 'In use', can: false }
  if (why) return { title, line: why, tone: 'bad', button: drive.stops.length ? 'Stop and eject' : 'Try again', can: true }
  if (drive.stops.length) return { title, line: `Will stop: ${words(drive.stops)}`, tone: 'quiet', button: 'Stop and eject', can: true }
  return { title, line: 'Nothing is using it', tone: 'quiet', button: 'Eject', can: true }
}
