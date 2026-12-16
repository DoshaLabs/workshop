// The Downloads tile: one row per download, a progress bar, speed and time left. Plain
// JavaScript, no build. The rules are in model.js; this file is the page: it keeps the rows in
// `workshop.storage`, draws them, and answers a Claude session's door calls.
import { bytes, eta, isDone, isLive, isStale, percent, record } from './model.js'

const ws = window.workshop
const main = document.querySelector('main')
const rows = new Map(await ws.storage.get('downloads') || [])
function draw() {
  if (!rows.size) return
  main.replaceChildren()
  for (const [name, row] of rows) {
    const {size,total,rate,state} = row
    const done = isDone(state)
    const stale = isStale(row, Date.now())
    const live = isLive(row, Date.now())
    const el = document.createElement('section')
    el.classList.toggle('done',done)
    el.innerHTML = '<header><b></b><strong></strong></header><progress></progress><footer><span></span><small></small></footer>'
    const bar = el.querySelector('progress')
    bar.max = total
    bar.value = size
    bar.setAttribute('aria-label', name)
    el.querySelector('b').textContent = el.title = name
    el.querySelector('strong').textContent = percent(size, total)
    el.querySelector('span').textContent = bytes(size)+' / '+bytes(total)
    el.querySelector('small').textContent = stale ? 'No recent update' : live ? bytes(rate)+'/s · ~'+eta(rate,size,total)+' left' : state
    main.append(el)
  }
}
ws.door.handle('status', () => Object.fromEntries(rows))
ws.door.handle('update', async ([name, current, expected, speed, state]) => {
  record(rows, name, current, expected, speed, state)
  draw()
  await ws.storage.set('downloads',Array.from(rows))
  return 'ok'
})
draw()
setInterval(draw,10000)
