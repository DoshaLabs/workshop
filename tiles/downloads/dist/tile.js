const ws = window.workshop
const main = document.querySelector('main')
const rows = new Map(await ws.storage.get('downloads') || [])
const bytes = n => {
  const k = Math.max(0, Math.min(4, Math.floor(Math.log10(n || 1) / 3)))
  return +(n / 1000 ** k).toFixed(2) + ' ' + ['B','KB','MB','GB','TB'][k]
}
function draw() {
  if (!rows.size) return
  main.replaceChildren()
  for (const [name, row] of rows) {
    const {size,total,rate,state,time} = row
    const done = ['Verified','Complete'].includes(state)
    const stale = !done && Date.now()-time > 30000
    const live = !stale && state === 'Downloading' && rate > 0
    const minutes = Math.ceil((total-size)/rate/60)
    const eta = minutes > 59 ? Math.floor(minutes/60)+'h '+minutes%60+'m' : minutes+'m'
    const el = document.createElement('section')
    el.classList.toggle('done',done)
    el.innerHTML = '<header><b></b><strong></strong></header><progress></progress><footer><span></span><small></small></footer>'
    const bar = el.querySelector('progress')
    bar.max = total
    bar.value = size
    bar.setAttribute('aria-label', name)
    el.querySelector('b').textContent = el.title = name
    el.querySelector('strong').textContent = Math.floor(1000*size/total)/10 + '%'
    el.querySelector('span').textContent = bytes(size)+' / '+bytes(total)
    el.querySelector('small').textContent = stale ? 'No recent update' : live ? bytes(rate)+'/s · ~'+eta+' left' : state
    main.append(el)
  }
}
ws.door.handle('status', () => Object.fromEntries(rows))
ws.door.handle('update', async ([name, current, expected, speed, state]) => {
  const size = Number(current), total = Number(expected), rate = Number(speed)
  if (!name || name.length > 120 || !Number.isSafeInteger(size) || !Number.isSafeInteger(total) ||
      size < 0 || total <= 0 || size > total || !Number.isFinite(rate) || rate < 0 ||
      !state || state.length > 40) throw Error('Invalid progress')
  rows.set(name,{size,total,rate,state,time:Date.now()})
  if (rows.size > 12) rows.delete(rows.keys().next().value)
  draw()
  await ws.storage.set('downloads',Array.from(rows))
  return 'ok'
})
draw()
setInterval(draw,10000)
