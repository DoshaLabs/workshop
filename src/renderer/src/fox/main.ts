// DESKTOP FOXTROT's stage (main/fox.ts has the story): one sprite on a transparent window, moved
// in screen points. Main says what to do (`FoxAct`); this page draws it and answers with cues when
// he arrives, reaches the top of a leap, and lands. Positions are screen points: the page subtracts
// its own window's place, so main can grow and shrink the window under him.
//
// Cheap at rest: while he sits, the page wakes only for his next frame (a few times a second); a
// run or a leap uses animation frames until it ends.

import { clockText, foxScale, runMs, type FoxAct, type Pt } from '@shared/fox'
import { runFor, spriteAt, type ActiveMascot, type FrameRun, type MascotState } from '@shared/mascot'
import './fox.css'

declare global {
  interface Window {
    fox: import('../../../preload/fox').FoxApi
  }
}

const root = document.getElementById('fox')!
const sprite = document.getElementById('sprite')!
const bubble = document.getElementById('bubble')!
const ring = document.getElementById('ring') as unknown as SVGSVGElement
const timerEl = document.getElementById('timer')!

let mascot: ActiveMascot | null = null
let scale = 3
let at: Pt = { x: -200, y: -200 }
let facing: 1 | -1 = 1
let pose: MascotState = 'idle'
let poseSince = performance.now()
/** A run or a leap in progress. */
let motion: { kind: 'run' | 'leap'; from: Pt; to: Pt; t0: number; ms: number; up?: number; hold?: number; apexSent?: boolean } | null = null
let wake: number | null = null

const APEX_HOLD = 220

function applyVars(vars: Record<string, string>): void {
  for (const [k, v] of Object.entries(vars)) document.documentElement.style.setProperty(k, v)
}

function setMascot(m: ActiveMascot | null): void {
  mascot = m
  if (!m) return void (root.hidden = true)
  root.hidden = false
  const box = m.pack.box ?? { x: 0, y: 0, w: m.pack.frame.w, h: m.pack.frame.h }
  scale = foxScale(box)
  sprite.style.width = `${box.w * scale}px`
  sprite.style.height = `${box.h * scale}px`
  sprite.style.backgroundImage = `url("${m.sheet}")`
  root.style.width = `${box.w * scale}px`
  root.style.height = `${box.h * scale}px`
  schedule()
}

function setPose(p: MascotState): void {
  if (p === pose) return
  pose = p
  poseSince = performance.now()
}

/** Draws frame `i` of `run` at screen point `p`. */
function draw(p: Pt, run: FrameRun, i: number): void {
  if (!mascot) return
  const { size, pos } = spriteAt(mascot.pack, run, i, scale)
  sprite.style.backgroundSize = `${size[0]}px ${size[1]}px`
  sprite.style.backgroundPosition = `${pos[0]}px ${pos[1]}px`
  sprite.style.transform = facing < 0 ? 'scaleX(-1)' : ''
  root.style.transform = `translate(${Math.round(p.x - window.screenX)}px, ${Math.round(p.y - window.screenY)}px)`
}

function schedule(): void {
  if (wake !== null) return
  if (motion) {
    wake = requestAnimationFrame(() => ((wake = null), step()))
    return
  }
  const run = mascot && runFor(mascot.pack, pose)
  const ms = run ? run.ms - ((performance.now() - poseSince) % run.ms) : 500
  wake = window.setTimeout(() => ((wake = null), step()), ms)
}

const easeOut = (u: number): number => 1 - (1 - u) * (1 - u)
const easeIn = (u: number): number => u * u
const lerp = (a: Pt, b: Pt, u: number): Pt => ({ x: a.x + (b.x - a.x) * u, y: a.y + (b.y - a.y) * u })

function step(): void {
  if (!mascot) return
  const now = performance.now()
  if (motion?.kind === 'run') {
    const u = Math.min(1, (now - motion.t0) / motion.ms)
    at = lerp(motion.from, motion.to, u)
    const run = runFor(mascot.pack, 'run')!
    draw(at, run, Math.floor((now - motion.t0) / run.ms))
    if (u >= 1) {
      motion = null
      setPose('idle')
      window.fox.cue('arrived')
    }
  } else if (motion?.kind === 'leap') {
    const leap = runFor(mascot.pack, 'leap') ?? runFor(mascot.pack, 'run')!
    const half = Math.max(1, Math.floor(leap.frames / 2))
    const t = now - motion.t0
    const up = motion.up!
    const hold = motion.hold!
    let frame: number
    if (t < up) {
      const u = t / up
      at = lerp(motion.from, motion.to, easeOut(u))
      frame = Math.min(half - 1, Math.floor(u * half))
    } else if (t < up + hold) {
      at = motion.to
      frame = half
      if (!motion.apexSent) {
        motion.apexSent = true
        window.fox.cue('apex')
      }
    } else {
      const u = Math.min(1, (t - up - hold) / (motion.ms - up - hold))
      at = lerp(motion.to, motion.from, easeIn(u))
      frame = Math.min(leap.frames - 1, half + 1 + Math.floor(u * (leap.frames - half - 1)))
      if (u >= 1) {
        motion = null
        setPose('idle')
        window.fox.cue('landed')
      }
    }
    draw(at, leap, frame)
  } else {
    const run = runFor(mascot.pack, pose)
    if (run) draw(at, run, matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : Math.floor((now - poseSince) / run.ms))
  }
  schedule()
}

function restart(): void {
  if (wake !== null) {
    cancelAnimationFrame(wake)
    clearTimeout(wake)
    wake = null
  }
  step()
}

let ringTimer: number | null = null

/** The minute's timer: main resyncs it every poll (2 s); between, it counts down here once a second. */
let timerTick: number | null = null
function setTimer(left: number | null, running: boolean): void {
  if (timerTick !== null) clearInterval(timerTick)
  timerTick = null
  if (left === null) return void (timerEl.hidden = true)
  timerEl.hidden = false
  const t0 = performance.now()
  const show = (): void => {
    const ms = running ? left - (performance.now() - t0) : left
    timerEl.textContent = clockText(ms)
    timerEl.classList.toggle('low', ms <= 10_000)
  }
  show()
  if (running) timerTick = window.setInterval(show, 250)
}

function act(a: FoxAct): void {
  if (a.do === 'sit') {
    motion = null
    at = a.at
    setPose(a.pose)
  } else if (a.do === 'run') {
    if (Math.abs(a.to.x - at.x) > 1) facing = a.to.x < at.x ? -1 : 1
    motion = { kind: 'run', from: at, to: a.to, t0: performance.now(), ms: Math.max(1, runMs(at, a.to)) }
    setPose('run')
  } else if (a.do === 'leap') {
    const up = Math.max(420, Math.hypot(a.to.x - at.x, a.to.y - at.y) / 1.5)
    motion = { kind: 'leap', from: at, to: a.to, t0: performance.now(), up, hold: APEX_HOLD, ms: up + APEX_HOLD + up * 0.8 }
    setPose('leap')
  } else if (a.do === 'say') {
    bubble.textContent = a.text
    bubble.hidden = !a.text
  } else if (a.do === 'timer') {
    setTimer(a.leftMs, a.running)
    return
  } else if (a.do === 'ring') {
    if (ringTimer !== null) clearTimeout(ringTimer)
    ring.toggleAttribute('hidden', a.ms <= 0)
    const c = ring.querySelector('circle')!
    c.style.transition = 'none'
    c.style.strokeDashoffset = '0'
    if (a.ms > 0) {
      void c.getBoundingClientRect()
      c.style.transition = `stroke-dashoffset ${a.ms}ms linear`
      c.style.strokeDashoffset = `${2 * Math.PI * 17}`
      ringTimer = window.setTimeout(() => ring.toggleAttribute('hidden', true), a.ms)
    }
  }
  restart()
}

// Clicks pass through the window except over him: the page hears the pointer (forwarded) and says.
let over = false
document.addEventListener('mousemove', (e) => {
  const now = !root.hidden && root.contains(e.target as Node)
  if (now !== over) window.fox.hover((over = now))
})
document.addEventListener('mouseleave', () => {
  if (over) window.fox.hover((over = false))
})
root.addEventListener('click', () => window.fox.cue('clicked'))

window.fox.onAct(act)
window.fox.onMascot(setMascot)
window.fox.onTheme(applyVars)
void window.fox.hello().then((h) => {
  if (!h) return
  applyVars(h.vars)
  setMascot(h.mascot)
})
