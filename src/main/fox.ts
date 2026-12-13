// DESKTOP FOXTROT: the active sprite pack out on the desktop. He lives in a small window of his
// own in the bottom-left corner of the screen (transparent, always on top, on every Space, clicks
// passing through everything but him), sleeps while you are away from the keyboard, and a click on
// him brings workshop to the front.
//
// His first trick is the site timer (rules in shared/fox.ts). Every 2 s, only while Safari is the
// app in front, main reads the active tab's URL. Once you have spent a minute on a site you named
// (the minute starts over after an hour away), he runs over to Safari, sits on the floor under its
// tab bar and warns you, with a ring counting down. Leave the site and he runs home; click him for
// five more minutes (once an hour); otherwise he leaps up to the tab bar and, at the top of the
// leap, the tab closes. The tab is read again at that moment and closed only if it is the same
// tab, still on the same URL: he never closes anything else, and never quits or opens Safari.
//
// Which app is in front comes from `lsappinfo` (no permission; two calls, see `front`). Safari is read and its tab closed
// with fixed AppleScript through osascript (Automation → Safari: macOS asks once; denied is
// reported to the setup screen). The window grows to the display's work area for a performance
// and shrinks back to the corner after.
//
// Core's own, like the screen recorder: a tile can draw nothing outside the window and reach no app.

import { BrowserWindow, app, ipcMain, powerMonitor, screen, type IpcMainEvent } from 'electron'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { FOX_CUES, FRESH_CLOCK, leftMs, IDLE_S, POLL_MS, SAFARI_IDS, due, foxSize, frontBundle, homeSpot, homeWindow, onSite, parseTab, runMs, snooze, stagePoints, tick, type Area, type BrowserTab, type FoxAct, type FoxClock, type FoxCue, type FoxPrefs, type FoxStatus, type Pt } from '@shared/fox'
import type { ActiveMascot } from '@shared/mascot'

const exec = promisify(execFile)

/** The stage page's channels (spelled out again in preload/fox.ts, which may import nothing). */
export const FOX_CH = {
  hello: 'ws:fox:hello',
  hover: 'ws:fox:hover',
  cue: 'ws:fox:cue',
  act: 'ws:fox:act',
  mascot: 'ws:fox:mascot',
  theme: 'ws:fox:theme'
} as const

export interface FoxDeps {
  page: { url?: string; file: string }
  preload: string
  prefs: () => FoxPrefs
  mascot: () => Promise<ActiveMascot | null>
  vars: () => Record<string, string>
  /** Core's window: a click on him at home brings it forward. */
  core: () => BrowserWindow | null
  onStatus: (s: FoxStatus) => void
  /** A smoke run: he never comes out. */
  smoke: boolean
  /** A line for `<profile>/logs/fox.log`: what he saw, only when it changes. */
  log?: (line: string) => void
  /** Runs a program; tests hand in a fake. */
  run?: (cmd: string, args: string[]) => Promise<string>
}

/** The read script: front window's id, the current tab's index, the window's bounds, the URL. Never launches Safari. */
const READ = [
  'on run',
  'if application "Safari" is not running then return ""',
  // AppleScript names ignore case: the separator must not be called T beside a tab called t.
  'set sep to character id 9',
  'tell application "Safari"',
  'try',
  'set w to front window',
  'set ct to current tab of w',
  'set b to bounds of w',
  'set u to URL of ct',
  'set i to index of ct',
  'set wid to id of w',
  'on error',
  'return ""',
  'end try',
  'end tell',
  'if u is missing value then set u to ""',
  'return (wid as text) & sep & (i as text) & sep & ((item 1 of b) as text) & "," & ((item 2 of b) as text) & "," & ((item 3 of b) as text) & "," & ((item 4 of b) as text) & sep & u',
  'end run'
]

/** The close script: that window's tab at that index, only while it is still on that URL. */
const CLOSE = [
  'on run argv',
  'if application "Safari" is not running then return "gone"',
  'tell application "Safari"',
  'try',
  'set t to tab ((item 2 of argv) as integer) of window id ((item 1 of argv) as integer)',
  'set u to URL of t',
  'on error',
  'return "gone"',
  'end try',
  'if u is missing value or u is not (item 3 of argv) then return "moved"',
  'close t',
  'return "closed"',
  'end tell',
  'end run'
]

const script = (lines: string[]): string[] => lines.flatMap((l) => ['-e', l])
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

export class Fox {
  private win: BrowserWindow | null = null
  private pack: ActiveMascot | null = null
  private timer: NodeJS.Timeout | null = null
  private clock: FoxClock = { ...FRESH_CLOCK }
  private lastPoll = 0
  private performing = false
  private homePose: 'idle' | 'sleep' = 'idle'
  private denied = false
  private waiters = new Map<FoxCue, () => void>()
  private clicked = false
  private readonly run: (cmd: string, args: string[]) => Promise<string>

  constructor(private readonly deps: FoxDeps) {
    this.run = deps.run ?? (async (cmd, args) => (await exec(cmd, args, { timeout: 4000, maxBuffer: 64 * 1024 })).stdout)
    this.register()
    for (const ev of ['display-added', 'display-removed', 'display-metrics-changed'] as const) screen.on(ev as 'display-added', () => this.goHomeNow())
  }

  status(): FoxStatus {
    return { out: !!this.win && !this.win.isDestroyed(), noPack: !this.pack, safariDenied: this.denied }
  }

  private report(): void {
    this.deps.onStatus(this.status())
  }

  /** Settings or the sprite pack changed: come out, go away, or redraw. */
  async sync(): Promise<void> {
    this.pack = await this.deps.mascot()
    const p = this.deps.prefs()
    if (!p.on || !this.pack || this.deps.smoke) {
      this.close()
      this.report()
      return
    }
    if (!this.win || this.win.isDestroyed()) this.open()
    else {
      this.win.webContents.send(FOX_CH.mascot, this.pack)
      this.goHomeNow()
    }
    this.schedule()
    this.report()
  }

  theme(vars: Record<string, string>): void {
    this.page()?.send(FOX_CH.theme, vars)
  }

  private page(): Electron.WebContents | null {
    return this.win && !this.win.isDestroyed() ? this.win.webContents : null
  }

  private size(): { w: number; h: number } {
    const b = this.pack?.pack.box ?? { w: 22, h: 18 }
    return foxSize(b)
  }

  private homeArea(): Area {
    return screen.getPrimaryDisplay().workArea
  }

  private open(): void {
    const win = new BrowserWindow({
      ...homeWindow(this.homeArea(), this.size()),
      show: false,
      frame: false,
      transparent: true,
      hasShadow: false,
      resizable: false,
      movable: false,
      // A non-activating panel: a click on him reaches the page without bringing workshop in
      // front of Safari (which would read as "you left the site" mid-warning).
      type: 'panel',
      fullscreenable: false,
      minimizable: false,
      maximizable: false,
      alwaysOnTop: true,
      skipTaskbar: true,
      title: 'Foxtrot',
      webPreferences: {
        preload: this.deps.preload,
        partition: 'workshop-fox',
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        webSecurity: true,
        backgroundThrottling: false // he runs while another app is in front, which is always
      }
    })
    win.setAlwaysOnTop(true, 'floating')
    // As the recorder's frame: skipTransformProcessType keeps workshop a normal app with a Dock icon.
    win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true })
    win.setIgnoreMouseEvents(true, { forward: true })
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    const devOrigin = this.deps.page.url ? new URL(this.deps.page.url).origin : null
    win.webContents.on('will-navigate', (e, url) => {
      if (devOrigin && URL.canParse(url) && new URL(url).origin === devOrigin) return
      e.preventDefault()
    })
    win.once('ready-to-show', () => {
      win.showInactive()
      this.goHomeNow()
    })
    win.on('closed', () => {
      if (this.win === win) this.win = null
      this.report()
    })
    if (this.deps.page.url) void win.loadURL(`${this.deps.page.url}`)
    else void win.loadFile(this.deps.page.file)
    this.win = win
  }

  close(): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    if (this.win && !this.win.isDestroyed()) this.win.destroy()
    this.win = null
  }

  private register(): void {
    const mine = (e: IpcMainEvent | Electron.IpcMainInvokeEvent): boolean => !!this.win && !this.win.isDestroyed() && e.sender === this.win.webContents
    ipcMain.handle(FOX_CH.hello, (e) => (mine(e) ? { mascot: this.pack, vars: this.deps.vars() } : null))
    ipcMain.on(FOX_CH.hover, (e, over: unknown) => {
      if (mine(e)) this.win!.setIgnoreMouseEvents(over !== true, { forward: true })
    })
    ipcMain.on(FOX_CH.cue, (e, cue: unknown) => {
      if (!mine(e) || !FOX_CUES.includes(cue as FoxCue)) return
      if (cue === 'clicked') return void this.onClick()
      const w = this.waiters.get(cue as FoxCue)
      this.waiters.delete(cue as FoxCue)
      w?.()
    })
  }

  private act(a: FoxAct): void {
    this.page()?.send(FOX_CH.act, a)
  }

  /** Resolves on the cue, or after `ms` whatever happens (a page that died must not hold him). */
  private cue(c: FoxCue, ms: number): Promise<void> {
    return new Promise((resolve) => {
      const t = setTimeout(() => (this.waiters.delete(c), resolve()), ms)
      this.waiters.set(c, () => (clearTimeout(t), resolve()))
    })
  }

  private onClick(): void {
    if (this.performing) {
      this.clicked = true
      return
    }
    const core = this.deps.core()
    if (!core || core.isDestroyed()) return
    if (core.isMinimized()) core.restore()
    core.show()
    app.focus({ steal: true })
  }

  /** Back in the corner at once: the small window, sitting. Not during a performance. */
  private goHomeNow(): void {
    if (!this.win || this.win.isDestroyed() || this.performing) return
    const work = this.homeArea()
    this.win.setBounds(homeWindow(work, this.size()))
    this.act({ do: 'sit', at: homeSpot(work, this.size()), pose: this.homePose })
  }

  private schedule(): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = setTimeout(() => void this.poll().finally(() => this.win && this.schedule()), POLL_MS)
  }

  private async front(): Promise<string | null> {
    try {
      // Two steps: `lsappinfo info … front` prints nothing without a terminal (as from this app),
      // but the front app's ASN, then that ASN's info, works either way.
      const asn = (await this.run('lsappinfo', ['front'])).trim()
      if (!/^ASN:[0-9a-fx-]+:?$/i.test(asn)) return null
      return frontBundle(await this.run('lsappinfo', ['info', '-only', 'bundleid', asn]))
    } catch {
      return null
    }
  }

  private lastNote = ''
  /** Logs `line` unless it is the same as the last one. */
  private note(line: string): void {
    if (line === this.lastNote) return
    this.lastNote = line
    this.deps.log?.(line)
  }

  private async readTab(): Promise<BrowserTab | null> {
    try {
      const tab = parseTab(await this.run('osascript', script(READ)))
      if (this.denied) {
        this.denied = false
        this.report()
      }
      return tab
    } catch (err) {
      const msg = String((err as { stderr?: string }).stderr ?? (err as Error).message)
      this.note(`safari read failed: ${msg.trim().slice(0, 200)}`)
      if (/-1743|not allowed|Not authori[sz]ed/i.test(msg) && !this.denied) {
        this.denied = true
        this.report()
      }
      return null
    }
  }

  /** The tab in front now, if Safari is in front and the tab is on a site. */
  private async onSiteNow(p: FoxPrefs): Promise<BrowserTab | null> {
    const id = await this.front()
    if (!id || !SAFARI_IDS.includes(id)) {
      this.note(`front: ${id ?? 'unknown'}`)
      return null
    }
    const tab = await this.readTab()
    const on = !!tab && onSite(tab.url, p.sites)
    if (tab) this.note(`safari: ${URL.canParse(tab.url) ? new URL(tab.url).hostname : 'no page'}${on ? ' (guarded)' : ''}`)
    return on ? tab : null
  }

  private async poll(): Promise<void> {
    if (this.performing || !this.win) return
    const now = Date.now()
    const dt = this.lastPoll ? now - this.lastPoll : 0
    this.lastPoll = now
    const idle = powerMonitor.getSystemIdleTime() >= IDLE_S
    const pose = powerMonitor.getSystemIdleTime() >= 120 ? 'sleep' : 'idle'
    if (pose !== this.homePose) {
      this.homePose = pose
      this.goHomeNow()
    }
    const p = this.deps.prefs()
    if (!p.sites.length || idle) {
      this.note(idle ? 'idle' : 'no sites')
      return this.showTimer(null)
    }
    const tab = await this.onSiteNow(p)
    this.clock = tick(this.clock, now, !!tab, dt, p)
    if (tab && due(this.clock, now, p)) {
      this.showTimer(null)
      await this.perform(tab, p)
    } else this.showTimer(tab ? leftMs(this.clock, p) : null)
  }

  /** The timer up and to his right: shown, counting down, only while time on a site is counting. */
  private shown = false
  private showTimer(left: number | null): void {
    if (left === null && !this.shown) return
    this.shown = left !== null
    this.act({ do: 'timer', leftMs: left, running: left !== null })
  }

  /** The whole warning: run over, warn, then home, or leap and close. */
  private async perform(tab: BrowserTab, p: FoxPrefs): Promise<void> {
    const win = this.win
    if (!win || win.isDestroyed()) return
    this.performing = true
    this.clicked = false
    this.showTimer(null)
    this.note(`performing on ${new URL(tab.url).hostname}`)
    const fox = this.size()
    const home = this.homeArea()
    const display = screen.getDisplayMatching(tab.bounds)
    const work = display.workArea
    const sameScreen = display.id === screen.getPrimaryDisplay().id
    const { warn, leap } = stagePoints(tab.bounds, work, fox)
    const floor = warn.y
    const start: Pt = sameScreen ? homeSpot(home, fox) : { x: work.x - fox.w, y: floor }
    const host = new URL(tab.url).hostname.replace(/^www\./, '')
    try {
      win.setBounds(work)
      this.act({ do: 'sit', at: start, pose: 'idle' })
      await sleep(60)
      this.act({ do: 'run', to: warn })
      await this.cue('arrived', runMs(start, warn) + 2000)
      this.act({ do: 'sit', at: warn, pose: 'look' })
      this.act({ do: 'say', text: `That’s your minute on ${host}.` })
      this.act({ do: 'ring', ms: p.graceS * 1000 })
      const end = Date.now() + p.graceS * 1000
      let outcome: 'left' | 'snoozed' | 'leap' = 'leap'
      let refused = false
      while (Date.now() < end) {
        await sleep(1000)
        if (this.clicked) {
          this.clicked = false
          const s = snooze(this.clock, Date.now(), p)
          if (s) {
            this.clock = s
            outcome = 'snoozed'
            break
          }
          if (!refused) this.act({ do: 'say', text: 'Not again this hour.' })
          refused = true
        }
        if (!(await this.onSiteNow(p))) {
          outcome = 'left'
          break
        }
      }
      this.act({ do: 'ring', ms: 0 })
      if (outcome === 'left') this.act({ do: 'say', text: 'Good call.' })
      else if (outcome === 'snoozed') this.act({ do: 'say', text: 'Five more minutes.' })
      else {
        this.act({ do: 'say', text: '' })
        this.act({ do: 'leap', to: leap })
        await this.cue('apex', 3000)
        const closed = await this.closeIfStill(p)
        this.note(closed ? 'closed the tab' : 'tab had moved: left open')
        await this.cue('landed', 3000)
        this.act({ do: 'say', text: closed ? 'Closed.' : '' })
      }
      await sleep(1400)
      this.act({ do: 'say', text: '' })
      const back: Pt = sameScreen ? homeSpot(home, fox) : { x: work.x - fox.w * 2, y: floor }
      this.act({ do: 'run', to: back })
      await this.cue('arrived', runMs(warn, back) + 2000)
    } finally {
      // A few seconds' grace before he can come again, so the walk home is not cut short.
      this.clock = { ...this.clock, quietUntil: Math.max(this.clock.quietUntil, Date.now() + 5000) }
      this.performing = false
      this.goHomeNow()
    }
  }

  /** At the top of the leap: the tab in front again; closed only if it is still on a site and has not moved. */
  private async closeIfStill(p: FoxPrefs): Promise<boolean> {
    const tab = await this.onSiteNow(p)
    if (!tab) return false
    try {
      return (await this.run('osascript', [...script(CLOSE), String(tab.window), String(tab.tab), tab.url])).trim() === 'closed'
    } catch {
      return false
    }
  }
}
