// The Drives tile: every plugged-in drive, what is using it, and one button that ejects it. Plain
// JavaScript, no build. The words are in model.js; the work is in the backend (lib/drives.mjs).
import { row, words } from './model.js'

const ws = window.workshop
const main = document.getElementById('list')
const EVERY_MS = 8000

let drives = null // null until the first answer
let busy = null // the key of the drive being ejected
let why = new Map() // key → why the last try was refused
let safe = null // the volumes of the drive just ejected, until another is plugged in
let problem = ''

const el = (tag, cls, text) => {
  const e = document.createElement(tag)
  if (cls) e.className = cls
  if (text) e.textContent = text
  return e
}

function draw() {
  const focused = document.activeElement?.dataset?.key
  const out = []
  if (safe) {
    const s = el('section', 'safe')
    s.append(el('h2', '', 'Safe to unplug'), el('p', 'quiet', `${words(safe)} ${safe.length > 1 ? 'are' : 'is'} ejected.`))
    out.push(s)
  }
  for (const d of drives ?? []) {
    const r = row(d, { busy: busy === d.key, why: why.get(d.key) })
    const s = el('section'), b = el('button', '', r.button)
    b.type = 'button'
    b.disabled = !r.can || !!busy
    b.dataset.key = d.key
    b.addEventListener('click', () => eject(d))
    s.append(el('h2', '', r.title), el('p', r.tone, r.line), b)
    out.push(s)
  }
  if (problem) out.push(el('p', 'bad', problem))
  else if (!drives) out.push(el('p', 'quiet', 'Looking for drives…'))
  else if (!out.length) out.push(el('p', 'quiet', 'No drive is plugged in.'))
  main.replaceChildren(...out)
  if (focused) [...main.querySelectorAll('button')].find((b) => b.dataset.key === focused)?.focus()
}

let asking = false
async function look() {
  if (asking || busy || document.hidden) return
  asking = true
  try {
    const now = (await ws.backend.call('list')).drives
    if (busy) return // ejecting began meanwhile: this answer is old
    const had = new Set((drives ?? []).map((d) => d.key))
    if (safe && now.some((d) => !had.has(d.key))) safe = null
    for (const k of why.keys()) if (!now.some((d) => d.key === k)) why.delete(k)
    drives = now
    problem = ''
  } catch (e) {
    problem = `Can't look at the drives: ${e.message}`
  } finally {
    asking = false
    draw()
  }
}

async function eject(d) {
  if (busy) return
  busy = d.key
  safe = null
  why.delete(d.key)
  draw()
  try {
    const r = await ws.backend.call('eject', { key: d.key })
    if (r.ok) {
      safe = r.volumes
      drives = drives.filter((x) => x.key !== d.key)
    } else why.set(d.key, r.why)
  } catch {
    why.set(d.key, "It isn't clear whether that worked. Don't unplug the drive while it is listed here.")
  }
  busy = null
  draw()
  void look()
}

draw()
void look()
setInterval(look, EVERY_MS)
document.addEventListener('visibilitychange', look)
