import { describe, expect, it } from 'vitest'
import { FOX_DEFAULTS, TIMER_ROOM, clockText, foxSize, leftMs, FRESH_CLOCK, POLL_MS, SNOOZE_MS, cleanFoxPrefs, due, frontBundle, homeSpot, homeWindow, onSite, parseTab, siteOf, snooze, stagePoints, tick, type FoxClock } from '@shared/fox'
import { cleanSettings } from '../src/main/settings'

const P = { ...FOX_DEFAULTS, on: true, sites: ['reddit.com'] }

/** Polls every 2 s for `s` seconds, `counting` each time. */
function run(c: FoxClock, from: number, s: number, counting = true): { c: FoxClock; now: number } {
  let now = from
  for (let t = 0; t < s; t += POLL_MS / 1000) {
    now += POLL_MS
    c = tick(c, now, counting, POLL_MS, P)
  }
  return { c, now }
}

describe('sites', () => {
  it('reads a host out of whatever was typed', () => {
    expect(siteOf('https://www.Reddit.com/r/all?x=1')).toBe('reddit.com')
    expect(siteOf(' old.reddit.com ')).toBe('old.reddit.com')
    expect(siteOf('reddit.com:443')).toBe('reddit.com')
    expect(siteOf('reddit')).toBeNull()
    expect(siteOf('')).toBeNull()
    expect(siteOf('javascript:alert(1)')).toBeNull()
  })
  it('a site covers its subdomains, and nothing that only ends in its name', () => {
    const s = ['reddit.com']
    expect(onSite('https://www.reddit.com/r/mac', s)).toBe(true)
    expect(onSite('https://old.reddit.com/', s)).toBe(true)
    expect(onSite('http://reddit.com', s)).toBe(true)
    expect(onSite('https://notreddit.com/', s)).toBe(false)
    expect(onSite('https://example.com/?u=reddit.com', s)).toBe(false)
    expect(onSite('file:///reddit.com', s)).toBe(false)
    expect(onSite('favorites://', s)).toBe(false)
    expect(onSite('https://reddit.com', [])).toBe(false)
  })
  it('prefs are cleaned: sites made hosts and deduped, numbers clamped', () => {
    expect(cleanFoxPrefs({ on: true, sites: ['https://reddit.com/', 'reddit.com', 'nope', 7], limitS: 1, graceS: 999, resetS: 'x' })).toEqual({
      on: true,
      sites: ['reddit.com'],
      limitS: 10,
      graceS: 120,
      resetS: 3600
    })
    expect(cleanFoxPrefs(null)).toEqual(FOX_DEFAULTS)
  })
  it('settings keep fox prefs only once set', () => {
    expect(cleanSettings({}).fox).toBeUndefined()
    expect(cleanSettings({ fox: { on: true, sites: ['reddit.com'] } }).fox).toEqual({ ...FOX_DEFAULTS, on: true, sites: ['reddit.com'] })
  })
})

describe('the minute', () => {
  it('comes after a minute in a row on the site', () => {
    let { c, now } = run(FRESH_CLOCK, 0, 58)
    expect(due(c, now, P)).toBe(false)
    ;({ c, now } = run(c, now, 4))
    expect(due(c, now, P)).toBe(true)
  })
  it('time away under an hour does not start it over', () => {
    let { c, now } = run(FRESH_CLOCK, 0, 40)
    ;({ c, now } = run(c, now, 50 * 60, false))
    ;({ c, now } = run(c, now, 24))
    expect(due(c, now, P)).toBe(true)
  })
  it('an hour away starts it over, and the next look counts from zero', () => {
    let { c, now } = run(FRESH_CLOCK, 0, 70)
    expect(due(c, now, P)).toBe(true)
    ;({ c, now } = run(c, now, 3600, false))
    ;({ c, now } = run(c, now, 30))
    expect(c.spent).toBeLessThan(31_000)
    expect(due(c, now, P)).toBe(false)
  })
  it('a spent minute stays spent: back within the hour, he comes at once', () => {
    let { c, now } = run(FRESH_CLOCK, 0, 62)
    ;({ c, now } = run(c, now, 10 * 60, false))
    ;({ c, now } = run(c, now, 2))
    expect(due(c, now, P)).toBe(true)
  })
  it('a long gap between two looks (a sleeping Mac) counts at most two polls', () => {
    const c = tick(tick(FRESH_CLOCK, 0, true, POLL_MS, P), 10 * 60_000, true, 10 * 60_000, P)
    expect(c.spent).toBe(POLL_MS * 2)
  })
  it('a snooze holds him five minutes, once an hour', () => {
    let { c, now } = run(FRESH_CLOCK, 0, 62)
    const s = snooze(c, now, P)!
    expect(s).not.toBeNull()
    expect(due(s, now + SNOOZE_MS - 1, P)).toBe(false)
    expect(due(s, now + SNOOZE_MS, P)).toBe(true)
    expect(snooze(s, now + SNOOZE_MS + 1000, P)).toBeNull()
    ;({ c, now } = run(s, now, 3600, false))
    ;({ c, now } = run(c, now, 2))
    expect(snooze(c, now, P)).not.toBeNull()
  })
})

describe('the timer', () => {
  it('shows what is left of the minute as m:ss, rounding up', () => {
    expect(clockText(60_000)).toBe('1:00')
    expect(clockText(41_200)).toBe('0:42')
    expect(clockText(-5)).toBe('0:00')
    expect(clockText(725_000)).toBe('12:05')
    const { c } = run(FRESH_CLOCK, 0, 20)
    expect(leftMs(c, P)).toBe(60_000 - c.spent)
  })
  it('home leaves room up and to his right for it', () => {
    const work = { x: 0, y: 25, width: 1512, height: 920 }
    const fox = { w: 66, h: 54 }
    const w = homeWindow(work, fox)
    const at = homeSpot(work, fox)
    expect(w.x + w.width - (at.x + fox.w)).toBeGreaterThanOrEqual(TIMER_ROOM.w)
    expect(at.y - w.y).toBeGreaterThanOrEqual(TIMER_ROOM.h)
  })
})

describe('where he stands', () => {
  it('pixel art is drawn at a whole scale about 66 points across', () => {
    expect(foxSize({ w: 22, h: 18 })).toEqual({ w: 66, h: 54 })
    expect(foxSize({ w: 128, h: 64 })).toEqual({ w: 66, h: 33 })
  })
  const work = { x: 0, y: 25, width: 1512, height: 920 }
  const fox = { w: 66, h: 54 }
  it('home is the bottom-left corner of the work area', () => {
    const w = homeWindow(work, fox)
    expect(w.x).toBe(0)
    expect(w.y + w.height).toBe(945)
    const at = homeSpot(work, fox)
    expect(at.x).toBeGreaterThanOrEqual(w.x)
    expect(at.y + fox.h).toBeLessThanOrEqual(w.y + w.height)
  })
  it('warns from the floor under the tab bar and leaps to the top of the window', () => {
    const { warn, leap } = stagePoints({ x: 300, y: 60, width: 1000, height: 800 }, work, fox)
    expect(warn.y + fox.h).toBeLessThanOrEqual(945)
    expect(leap.x).toBe(warn.x)
    expect(leap.y).toBe(64)
    expect(warn.x).toBeGreaterThan(300)
  })
  it('a window half off the screen still keeps him on it', () => {
    const { warn } = stagePoints({ x: -900, y: 60, width: 1000, height: 800 }, work, fox)
    expect(warn.x).toBeGreaterThanOrEqual(0)
  })
})

describe('what Safari says', () => {
  it('reads the tab line, a URL with a tab in it too', () => {
    expect(parseTab('4321\t3\t10, 40, 1210, 900\thttps://www.reddit.com/\n')).toEqual({
      window: 4321,
      tab: 3,
      url: 'https://www.reddit.com/',
      bounds: { x: 10, y: 40, width: 1200, height: 860 }
    })
    expect(parseTab('')).toBeNull()
    expect(parseTab('x\t1\t0,0,1,1\thttps://a.b')).toBeNull()
  })
  it('reads the bundle id lsappinfo prints', () => {
    expect(frontBundle(' [ NULL ]  ASN:0x0-0x1: (in front)\n    bundleID="com.apple.Safari"\n')).toBe('com.apple.Safari')
    expect(frontBundle('nothing')).toBeNull()
  })
})
