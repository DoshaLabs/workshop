// DESKTOP FOXTROT's rules (main/fox.ts runs them; the stage's page draws him). The active sprite
// pack, out of workshop's window: he sits in the bottom-left corner of the screen, and when you
// have spent your minute on a site you named (in Safari), he runs over, warns you, and if the tab
// is still open when the ring runs out, leaps up to the tab bar and closes it.
//
// Pure: the settings, which URLs count, the minute's clock, and where on the screen he stands.

export interface FoxPrefs {
  /** He is on the desktop at all. */
  on: boolean
  /** Hosts that count, each with its subdomains (`reddit.com` covers `old.reddit.com`). */
  sites: string[]
  /** Seconds on those sites, Safari in front and you at the keyboard, before he comes. */
  limitS: number
  /** Seconds of warning, the ring, before he leaps. */
  graceS: number
  /** Seconds away from the sites after which the minute starts over. */
  resetS: number
}

/** What the setup screen shows about him. */
export interface FoxStatus {
  /** Out on the desktop now. */
  out: boolean
  /** No sprite pack is active: he has nothing to be drawn with. */
  noPack: boolean
  /** macOS refused workshop Automation for Safari. */
  safariDenied: boolean
}

export const FOX_DEFAULTS: FoxPrefs = { on: false, sites: [], limitS: 60, graceS: 15, resetS: 3600 }

/** A click on him during the warning: this much more time, once per `resetS`. */
export const SNOOZE_MS = 5 * 60_000
/** Away from the keyboard this long, time on a site stops counting. */
export const IDLE_S = 60
/** How often main looks at Safari while he is waiting. */
export const POLL_MS = 2000
/** His longer side on screen, in points: Elthen's 22 × 18 fox is drawn at 3×, 66 × 54. */
export const FOX_SPAN = 66
/** Running speed, points a second. */
export const RUN_PPS = 520

const HOST = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/

/** A site as typed ("https://www.Reddit.com/r/x", "reddit.com") as a bare host, or null. */
export function siteOf(raw: string): string | null {
  let s = raw.trim().toLowerCase()
  if (!s) return null
  s = s.replace(/^[a-z][a-z0-9+.-]*:\/\//, '').replace(/[/?#].*$/, '').replace(/:\d+$/, '').replace(/^www\./, '')
  return HOST.test(s) ? s : null
}

export function cleanFoxPrefs(raw: unknown, base: FoxPrefs = FOX_DEFAULTS): FoxPrefs {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const num = (v: unknown, min: number, max: number, d: number): number => (typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, Math.round(v))) : d)
  const sites = Array.isArray(r.sites) ? [...new Set(r.sites.map((s) => (typeof s === 'string' ? siteOf(s) : null)).filter((s): s is string => !!s))].slice(0, 30) : base.sites
  return {
    on: typeof r.on === 'boolean' ? r.on : base.on,
    sites,
    limitS: num(r.limitS, 10, 4 * 3600, base.limitS),
    graceS: num(r.graceS, 5, 120, base.graceS),
    resetS: num(r.resetS, 60, 24 * 3600, base.resetS)
  }
}

/** Whether a tab's URL is on one of the sites (http and https only). */
export function onSite(url: string, sites: string[]): boolean {
  if (!sites.length || !URL.canParse(url)) return false
  const u = new URL(url)
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return false
  const host = u.hostname.toLowerCase().replace(/\.$/, '')
  return sites.some((s) => host === s || host.endsWith(`.${s}`))
}

// ── the minute's clock ────────────────────────────────────────────────────────────────────────

export interface FoxClock {
  /** Milliseconds counted on the sites since the clock last started over. */
  spent: number
  /** When time last counted (on a site, Safari in front, not idle); null: never. */
  lastOn: number | null
  /** He stays away until then (a snooze). */
  quietUntil: number
  /** When the last snooze was given. */
  snoozedAt: number | null
}

export const FRESH_CLOCK: FoxClock = { spent: 0, lastOn: null, quietUntil: 0, snoozedAt: null }

/**
 * One look at the screen. `counting`: Safari in front, its tab on a site, you not idle. `dt` is the
 * time since the last look, capped so a sleeping Mac does not count its sleep. Away for `resetS`,
 * the clock starts over the moment you come back; until then a spent minute stays spent, so he
 * comes again as soon as you return.
 */
export function tick(c: FoxClock, now: number, counting: boolean, dt: number, p: FoxPrefs): FoxClock {
  if (!counting) return c
  const fresh = c.lastOn !== null && now - c.lastOn >= p.resetS * 1000
  const spent = (fresh ? 0 : c.spent) + (c.lastOn === null || fresh ? 0 : Math.max(0, Math.min(dt, POLL_MS * 2)))
  return { ...c, spent, lastOn: now, ...(fresh ? { snoozedAt: null, quietUntil: 0 } : {}) }
}

/** What is left of the minute, never below 0. */
export function leftMs(c: FoxClock, p: FoxPrefs): number {
  return Math.max(0, p.limitS * 1000 - c.spent)
}

/** The timer's text: `0:42`, `12:05`. */
export function clockText(ms: number): string {
  const s = Math.ceil(Math.max(0, ms) / 1000)
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

/** Whether he should come now. */
export function due(c: FoxClock, now: number, p: FoxPrefs): boolean {
  return c.spent >= p.limitS * 1000 && now >= c.quietUntil
}

/** A click on him during a warning: five more minutes, once per `resetS`. Null: not again yet. */
export function snooze(c: FoxClock, now: number, p: FoxPrefs): FoxClock | null {
  if (c.snoozedAt !== null && now - c.snoozedAt < p.resetS * 1000) return null
  return { ...c, quietUntil: now + SNOOZE_MS, snoozedAt: now }
}

// ── where he stands ──────────────────────────────────────────────────────────────────────────

export interface Pt {
  x: number
  y: number
}
export interface Area {
  x: number
  y: number
  width: number
  height: number
}

/** The scale his art is drawn at: whole numbers for small pixel art, so pixels stay square. */
export function foxScale(art: { w: number; h: number }): number {
  const s = FOX_SPAN / Math.max(art.w, art.h, 1)
  return s >= 1 ? Math.floor(s) : s
}

/** The fox's box on screen, in points. */
export function foxSize(art: { w: number; h: number }): { w: number; h: number } {
  const s = foxScale(art)
  return { w: Math.round(art.w * s), h: Math.round(art.h * s) }
}

const MARGIN = 14
/** Room up and to the right of him at home for the minute's timer. */
export const TIMER_ROOM = { w: 64, h: 26 }

/** The small window he lives in at home: the bottom-left corner of the work area (above the Dock). */
export function homeWindow(work: Area, fox: { w: number; h: number }): Area {
  const width = fox.w + MARGIN * 2 + TIMER_ROOM.w
  const height = fox.h + MARGIN * 2 + TIMER_ROOM.h
  return { x: work.x, y: work.y + work.height - height, width, height }
}

/** His top-left at home, in screen points. */
export function homeSpot(work: Area, fox: { w: number; h: number }): Pt {
  return { x: work.x + MARGIN, y: work.y + work.height - MARGIN - fox.h }
}

/**
 * Where he sits to warn you, and where he leaps to, for a browser window's bounds: on the floor
 * of the work area under the tab bar's left third, and up to the tab bar (AppleScript cannot say
 * where the tab itself is drawn). Both are his top-left, kept inside the work area.
 */
export function stagePoints(win: Area, work: Area, fox: { w: number; h: number }): { warn: Pt; leap: Pt } {
  const cx = win.x + Math.min(260, Math.max(80, win.width * 0.3))
  const clampX = (x: number): number => Math.min(work.x + work.width - fox.w - MARGIN, Math.max(work.x + MARGIN, x))
  const x = clampX(cx - fox.w / 2)
  const floor = work.y + work.height - MARGIN - fox.h
  const top = Math.max(work.y, win.y + 4)
  return { warn: { x, y: floor }, leap: { x, y: Math.min(floor, top) } }
}

/** How long a run between two points takes, in ms. */
export function runMs(a: Pt, b: Pt): number {
  return Math.round((Math.hypot(b.x - a.x, b.y - a.y) / RUN_PPS) * 1000)
}

// ── what main tells the stage, and what it hears back ───────────────────────────────────────────

export type FoxAct =
  /** Sit at a point (no run): `pose` there. */
  | { do: 'sit'; at: Pt; pose: 'idle' | 'look' | 'sleep' }
  /** Run to a point; cue `arrived`. */
  | { do: 'run'; to: Pt }
  /** A speech bubble; '' hides it. */
  | { do: 'say'; text: string }
  /** The countdown ring for `ms`; 0 hides it. */
  | { do: 'ring'; ms: number }
  /** Leap up to a point and fall back; cue `apex` at the top, `landed` at the end. */
  | { do: 'leap'; to: Pt }
  /** The minute's timer up and to his right: `leftMs` to go, counting down while `running`; null hides it. */
  | { do: 'timer'; leftMs: number | null; running: boolean }

export type FoxCue = 'arrived' | 'apex' | 'landed' | 'clicked'
export const FOX_CUES: FoxCue[] = ['arrived', 'apex', 'landed', 'clicked']

// ── what Safari says ─────────────────────────────────────────────────────────────────────────

export interface BrowserTab {
  /** Safari's window id and the tab's index in it: closing names exactly this tab. */
  window: number
  tab: number
  url: string
  bounds: Area
}

/** The read script's output: `id<TAB>index<TAB>x1,y1,x2,y2<TAB>url`, or '' when there is no window. */
export function parseTab(out: string): BrowserTab | null {
  const parts = out.replace(/\n$/, '').split('\t')
  if (parts.length < 4) return null
  const [id, idx, b] = parts
  const url = parts.slice(3).join('\t')
  const n = b.split(',').map((v) => Number(v.trim()))
  if (!/^\d+$/.test(id) || !/^\d+$/.test(idx) || n.length !== 4 || n.some((v) => !Number.isFinite(v))) return null
  return { window: Number(id), tab: Number(idx), url, bounds: { x: n[0], y: n[1], width: n[2] - n[0], height: n[3] - n[1] } }
}

/** Safari's bundle id (the scripts name "Safari"; Technology Preview is another app). */
export const SAFARI_IDS = ['com.apple.Safari']

/** `lsappinfo info -only bundleid <ASN>` → the bundle id it names, or null. */
export function frontBundle(out: string): string | null {
  return /bundleID="([^"]+)"/i.exec(out)?.[1] ?? null
}
