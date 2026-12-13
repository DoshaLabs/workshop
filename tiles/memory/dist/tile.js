// The Memory tile: what sessions remember. Plain JavaScript, no build.
//
// Two lists. Project: the memories of one project (the focused session's unless another is
// picked), each with when a session last read it, so what was called on lately is at the top.
// Global: the sections of the user's CLAUDE.md, which every session in every project loads.
// A memory can be edited, deleted (Undo for a few seconds; a copy is kept), pinned (its body
// copied into the project's index, so every session there starts with it) or promoted (moved
// into CLAUDE.md, so every session everywhere does). A promoted memory can move back.
//
// The files are the backend's (../backend.mjs, the trusted tier); this page names a project only
// by a session id and a memory by its file name. The rules without the DOM are in view.js.
//
// What it uses of the contract: backend; sessions "read" (the projects, which one is focused);
// head (a badge: memories read in the last day); view (tile or pane).

import { SORTS, ago, fresh, kb, label, matches, projectsOf, recallText, sortMemories } from './view.js'

const ws = window.workshop
const $ = (id) => document.getElementById(id)
const POLL_MS = 5000
const ARM_MS = 3000
const TOAST_MS = 10_000
const DAY = 24 * 3600 * 1000

const S = {
  sessions: [],
  pick: load('pick', ''),
  scope: load('scope', 'project'),
  sort: load('sort', 'recent'),
  q: '',
  data: null,
  error: '',
  backend: 'starting',
  open: new Set(),
  editing: null,
  draft: null,
  armed: null,
  toast: null,
  busy: false,
}

function load(k, d) {
  try {
    return localStorage.getItem(k) ?? d
  } catch {
    return d
  }
}
function keep(k, v) {
  try {
    localStorage.setItem(k, v)
  } catch {
    /* fine */
  }
}

function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag)
  for (const [k, v] of Object.entries(attrs ?? {})) {
    if (v === undefined || v === null || v === false) continue
    if (k === 'class') el.className = v
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v)
    else if (k === 'value') el.value = v
    // The page's CSP refuses style attributes; the CSSOM is allowed.
    else if (k === 'style') el.style.cssText = v
    else el.setAttribute(k, v === true ? '' : v)
  }
  for (const c of kids.flat()) if (c !== null && c !== undefined && c !== false) el.append(c instanceof Node ? c : String(c))
  return el
}

const PIN_SVG = '<svg viewBox="0 0 12 12" aria-hidden="true"><path d="M4.5 1.5h3l-.5 3 2 1.5v1H3v-1l2-1.5zM6 7v3.5"/></svg>'
const icon = (svg, cls) => {
  const s = h('span', { class: cls })
  s.innerHTML = svg
  return s
}

// ---- what is shown ---------------------------------------------------------------------------

const projects = () => projectsOf(S.sessions)
function here() {
  const all = projects()
  return all.find((p) => p.root === S.pick) ?? all.find((p) => p.focused) ?? all[0] ?? null
}

async function refresh() {
  if (S.backend !== 'running') return
  const p = here()
  try {
    S.data = await ws.backend.call('list', { session: p?.session })
    S.error = ''
  } catch (e) {
    S.error = e?.message ?? String(e)
  }
  if (!S.editing) render()
  badge()
}

let lastBadge
function badge() {
  const n = (S.data?.project?.memories ?? []).filter((m) => m.recall.lastRead && Date.now() - m.recall.lastRead < DAY).length
  const b = n ? String(n) : ''
  if (b !== lastBadge) void ws.head.set({ badge: (lastBadge = b) }).catch(() => {})
}

// ---- actions ---------------------------------------------------------------------------------

/** The first click arms a destructive button for three seconds; the second acts. */
function armed(id) {
  if (S.armed?.id === id && Date.now() < S.armed.until) {
    S.armed = null
    return true
  }
  S.armed = { id, until: Date.now() + ARM_MS }
  setTimeout(() => S.armed?.id === id && Date.now() >= S.armed.until && ((S.armed = null), render()), ARM_MS + 20)
  render()
  return false
}
const isArmed = (id) => S.armed?.id === id && Date.now() < S.armed.until

async function act(op, body, done) {
  if (S.busy) return
  S.busy = true
  try {
    const r = await ws.backend.call(op, { session: here()?.session, ...body })
    done?.(r)
  } catch (e) {
    toast(e?.message ?? String(e))
  } finally {
    S.busy = false
    await refresh()
  }
}

function toast(text, undo) {
  S.toast = { text, undo, until: Date.now() + TOAST_MS }
  drawToast()
  setTimeout(() => S.toast && Date.now() >= S.toast.until && ((S.toast = null), drawToast()), TOAST_MS + 20)
}

function drawToast() {
  const t = $('toast')
  t.hidden = !S.toast
  t.replaceChildren()
  if (!S.toast) return
  const { text, undo } = S.toast
  t.append(h('span', {}, text))
  if (undo)
    t.append(
      h('button', { onclick: () => ((S.toast = null), drawToast(), act('undo', { undo }, () => toast('Put back'))) }, 'Undo')
    )
}

function startEdit(key, draft) {
  S.editing = key
  S.draft = draft
  S.open.add(key)
  render()
  requestAnimationFrame(() => document.querySelector('.edit textarea')?.focus())
}
function stopEdit() {
  S.editing = null
  S.draft = null
  render()
}

async function saveEdit() {
  const key = S.editing
  const d = S.draft
  if (!key || !d) return
  if (key.startsWith('m:')) {
    const m = memoryOf(key.slice(2))
    if (!m) return stopEdit()
    await act('save', { file: m.file, hash: m.hash, description: d.description, type: d.type, body: d.body, title: d.title, hook: d.hook }, () => {
      S.editing = null
      S.draft = null
    })
  } else {
    const s = sectionOf(key.slice(2))
    if (!s) return stopEdit()
    await act('saveglobal', { key: s.key, hash: s.hash, title: d.title, body: d.body }, () => {
      S.editing = null
      S.draft = null
    })
  }
}

const memoryOf = (file) => S.data?.project?.memories.find((m) => m.file === file)
const sectionOf = (key) => S.data?.global?.sections.find((s) => s.key === key)

// ---- drawing ---------------------------------------------------------------------------------

function render() {
  document.body.classList.toggle('pane', ws.view === 'pane')
  drawBar()
  drawList()
  drawFoot()
  const pb = $('problem')
  const text = S.backend === 'failed' ? 'The memory helper stopped. Turn the tile off and on again to restart it.' : S.error ? `Could not read the memories: ${S.error}` : ''
  pb.hidden = !text
  pb.textContent = text
}

function drawBar() {
  const bar = $('bar')
  const keepQ = document.activeElement?.id === 'q'
  const all = projects()
  const p = here()
  const tab = (scope, text, title) =>
    h('button', { class: S.scope === scope ? 'on' : '', title, onclick: () => ((S.scope = scope), keep('scope', scope), render()) }, text)
  const pick =
    all.length > 1 && S.scope === 'project'
      ? h(
          'select',
          { class: 'pick', title: 'Whose memories', onchange: (e) => ((S.pick = e.target.value), keep('pick', S.pick), (S.open = new Set()), refresh()) },
          h('option', { value: '', selected: !S.pick }, `Focused (${all.find((x) => x.focused)?.name ?? '—'})`),
          all.map((x) => h('option', { value: x.root, selected: S.pick === x.root }, x.name))
        )
      : null
  bar.replaceChildren(
    h('div', { class: 'tabs' }, tab('project', p ? p.name : 'Project', p ? `Memories of ${p.root}` : 'No session is open'), tab('global', 'Global', 'Your CLAUDE.md: every session, every project')),
    pick,
    h('span', { class: 'spacer' }),
    ws.view === 'pane' ? h('input', { id: 'q', type: 'search', placeholder: 'Search', value: S.q, oninput: (e) => ((S.q = e.target.value), drawList()) }) : null,
    S.scope === 'project'
      ? h(
          'select',
          { class: 'sort', title: 'Order', onchange: (e) => ((S.sort = e.target.value), keep('sort', S.sort), drawList()) },
          SORTS.map((s) => h('option', { value: s, selected: S.sort === s }, { recent: 'Recently read', newest: 'Last changed', name: 'A–Z' }[s]))
        )
      : null
  )
  if (keepQ) $('q')?.focus()
}

function drawList() {
  const list = $('list')
  const top = list.scrollTop
  list.replaceChildren(...(S.scope === 'global' ? globalRows() : projectRows()))
  list.scrollTop = top
}

function empty(text) {
  return [h('div', { class: 'empty' }, text)]
}

function projectRows() {
  if (!S.data) return empty(S.backend === 'running' ? 'Reading…' : 'Starting…')
  const p = S.data.project
  if (!p) return empty('Open a session to see its project’s memories.')
  if (!p.memories.length) return empty(`No memories in ${p.name} yet. Sessions save them as they learn about you and the project.`)
  const shown = sortMemories(p.memories, S.sort).filter((m) => matches(m, S.q))
  const rows = shown.map(memoryRow)
  for (const o of p.orphans) rows.push(h('div', { class: 'row orphan' }, h('div', { class: 'line static' }, h('span', { class: 'warn' }, 'missing'), h('span', { class: 'name' }, o.title || o.file)), h('div', { class: 'desc' }, `The index names ${o.file}, which is not there.`)))
  return rows.length ? rows : empty('Nothing matches.')
}

function memoryRow(m) {
  const key = `m:${m.file}`
  const open = S.open.has(key)
  const now = Date.now()
  const toggle = () => (open ? S.open.delete(key) : S.open.add(key), render())
  const row = h(
    'div',
    { class: `row${open ? ' open' : ''}${fresh(m.recall, now) ? ' fresh' : ''}` },
    h(
      'button',
      { class: 'line', 'aria-expanded': String(open), onclick: toggle },
      m.type ? h('span', { class: `type t-${m.type}` }, m.type) : null,
      m.pinned ? icon(PIN_SVG, 'pin') : null,
      h('span', { class: 'name' }, label(m)),
      !m.indexed ? h('span', { class: 'warn', title: 'Not in MEMORY.md: sessions do not know it exists' }, 'unlisted') : null,
      h('span', { class: `when${m.recall.reads ? '' : ' none'}` }, recallText(m.recall, now))
    ),
    h('div', { class: 'desc' }, m.hook || m.description)
  )
  if (!open) return row
  if (S.editing === key) {
    row.append(memoryEditor(m))
    return row
  }
  const r = m.recall
  const facts = [
    m.file,
    `changed ${ago(m.mtime, now)}`,
    r.reads ? `read ${r.reads === 1 ? 'once' : `${r.reads} times`} in 30 days${r.sessions > 1 ? `, in ${r.sessions} sessions` : ''}${r.lastSessionName ? `, last by ${r.lastSessionName}` : ''}` : 'no session has read it in 30 days',
  ]
  row.append(
    h(
      'div',
      { class: 'detail' },
      h('div', { class: 'meta' }, facts.join(' · ')),
      m.pinned ? h('div', { class: 'note' }, m.pinStale ? 'Pinned, but the copy in the index differs from the file. Save it to copy it again.' : 'Pinned: copied into the index, so every session in this project starts with it.') : null,
      !m.indexed ? h('div', { class: 'note warnline' }, 'Not in the index, so sessions never learn it exists. ', h('button', { class: 'link', onclick: () => act('index', { file: m.file }) }, 'Add it')) : null,
      h('div', { class: 'body' }, m.body || '(empty)'),
      h(
        'div',
        { class: 'actions' },
        h('button', { onclick: () => startEdit(key, { title: m.title || m.name, hook: m.hook, description: m.description, type: m.type || 'project', body: m.body }) }, 'Edit'),
        h(
          'button',
          { title: m.pinned ? 'Back to read when relevant' : 'Every session in this project starts with it (it counts toward the index’s size)', onclick: () => act('pin', { file: m.file, on: !m.pinned }) },
          m.pinned ? 'Unpin' : 'Pin'
        ),
        h(
          'button',
          {
            class: isArmed(`${key}:promote`) ? 'armed' : '',
            title: 'Move it into your CLAUDE.md, which every session in every project loads',
            onclick: () => armed(`${key}:promote`) && act('promote', { file: m.file, hash: m.hash }, (r) => toast(`${label(m)} is global now`, r.undo)),
          },
          isArmed(`${key}:promote`) ? 'Make global?' : 'Promote to global'
        ),
        h('span', { class: 'spacer' }),
        h(
          'button',
          { class: `danger${isArmed(`${key}:delete`) ? ' armed' : ''}`, onclick: () => armed(`${key}:delete`) && act('delete', { file: m.file, hash: m.hash }, (r) => toast(`Forgot ${label(m)}`, r.undo)) },
          isArmed(`${key}:delete`) ? 'Delete?' : 'Delete'
        )
      )
    )
  )
  return row
}

function field(labelText, input) {
  return h('label', { class: 'field' }, h('span', {}, labelText), input)
}

function bind(prop) {
  return { value: S.draft[prop] ?? '', oninput: (e) => (S.draft[prop] = e.target.value) }
}

function memoryEditor(m) {
  return h(
    'form',
    { class: 'edit', onsubmit: (e) => (e.preventDefault(), saveEdit()) },
    m.indexed ? field('Title', h('input', bind('title'))) : null,
    m.indexed ? field('In the index', h('input', { ...bind('hook'), placeholder: 'the line sessions see before reading it' })) : null,
    field('Description', h('input', bind('description'))),
    field(
      'Type',
      h(
        'select',
        { onchange: (e) => (S.draft.type = e.target.value) },
        ['user', 'feedback', 'project', 'reference'].map((t) => h('option', { value: t, selected: S.draft.type === t }, t))
      )
    ),
    h('textarea', { ...bind('body'), rows: 10, spellcheck: 'true' }),
    editButtons()
  )
}

function editButtons() {
  return h('div', { class: 'actions' }, h('button', { type: 'submit', class: 'primary' }, 'Save'), h('button', { type: 'button', onclick: stopEdit }, 'Cancel'), h('span', { class: 'hint' }, '⌘S saves · Esc cancels'))
}

function globalRows() {
  if (!S.data) return empty(S.backend === 'running' ? 'Reading…' : 'Starting…')
  const g = S.data.global
  if (!g.exists) return empty('No CLAUDE.md yet. Promote a project memory to start one.')
  const shown = g.sections.filter((s) => !S.q || `${s.title} ${s.body}`.toLowerCase().includes(S.q.toLowerCase()))
  return shown.length ? shown.map(sectionRow) : empty('Nothing matches.')
}

function sectionRow(s) {
  const key = `g:${s.key}`
  const open = S.open.has(key)
  const p = here()
  const from = s.promoted?.from ? s.promoted.from.split('/').filter(Boolean).pop() : ''
  const row = h(
    'div',
    { class: `row${open ? ' open' : ''}${s.level === 3 ? ' sub' : ''}` },
    h(
      'button',
      { class: 'line', 'aria-expanded': String(open), onclick: () => (open ? S.open.delete(key) : S.open.add(key), render()) },
      s.promoted ? h('span', { class: `type t-${s.promoted.type || 'project'}` }, s.promoted.type || 'memory') : null,
      h('span', { class: 'name' }, s.title),
      s.promoted ? h('span', { class: 'when none' }, from ? `from ${from}` : 'promoted') : null
    ),
    h('div', { class: 'desc' }, firstLine(s.body))
  )
  if (!open) return row
  if (S.editing === key) {
    row.append(
      h(
        'form',
        { class: 'edit', onsubmit: (e) => (e.preventDefault(), saveEdit()) },
        s.level > 1 ? field('Heading', h('input', bind('title'))) : null,
        h('textarea', { ...bind('body'), rows: 14 }),
        editButtons()
      )
    )
    return row
  }
  row.append(
    h(
      'div',
      { class: 'detail' },
      h('div', { class: 'body' }, s.body || '(empty)'),
      h(
        'div',
        { class: 'actions' },
        h('button', { onclick: () => startEdit(key, { title: s.title, body: s.body }) }, 'Edit'),
        s.promoted && p
          ? h(
              'button',
              { class: isArmed(`${key}:demote`) ? 'armed' : '', title: `Make it a memory of ${p.name} again`, onclick: () => armed(`${key}:demote`) && act('demote', { key: s.key, hash: s.hash }, () => toast(`Moved back to ${p.name}`)) },
              isArmed(`${key}:demote`) ? `Move to ${p.name}?` : `Back to ${p.name}`
            )
          : null,
        h('span', { class: 'spacer' }),
        h(
          'button',
          { class: `danger${isArmed(`${key}:delete`) ? ' armed' : ''}`, onclick: () => armed(`${key}:delete`) && act('deleteglobal', { key: s.key, hash: s.hash }, (r) => toast(`Removed ${s.title}`, r.undo)) },
          isArmed(`${key}:delete`) ? 'Delete?' : 'Delete'
        )
      )
    )
  )
  return row
}

const firstLine = (t) => (t.split('\n').find((l) => l.trim() && !/^```/.test(l)) ?? '').replace(/^[-*#>\s]+/, '').slice(0, 200)

function drawFoot() {
  const foot = $('foot')
  const d = S.data
  if (!d) return foot.replaceChildren()
  if (S.scope === 'global') {
    const g = d.global
    return foot.replaceChildren(h('span', { title: g.path }, g.exists ? `CLAUDE.md · ${kb(g.bytes)} · loaded whole in every session` : g.path))
  }
  const p = d.project
  if (!p) return foot.replaceChildren()
  const ratio = Math.min(1, p.index.bytes / p.index.limit)
  const read = p.memories.filter((m) => m.recall.reads).length
  foot.replaceChildren(
    h('span', {}, `${p.memories.length} ${p.memories.length === 1 ? 'memory' : 'memories'} · ${read} read lately`),
    h('span', { class: 'spacer' }),
    h(
      'span',
      { class: `meter${ratio > 0.8 ? ' full' : ''}`, title: `MEMORY.md, the index every session here starts with: ${kb(p.index.bytes)} of about ${kb(p.index.limit)}; past that it is cut off` },
      h('span', { class: 'bar' }, h('span', { style: `width:${(ratio * 100).toFixed(1)}%` })),
      `index ${kb(p.index.bytes)}`
    )
  )
}

// ---- wiring ----------------------------------------------------------------------------------

addEventListener('keydown', (e) => {
  if (S.editing && (e.metaKey || e.ctrlKey) && e.key === 's') {
    e.preventDefault()
    void saveEdit()
  } else if (e.key === 'Escape') {
    if (S.editing) stopEdit()
    else if (ws.view === 'pane') void ws.closePane()
  }
})

ws.onViewChange(() => render())
ws.sessions.watch((list) => {
  const before = here()?.root
  S.sessions = list ?? []
  if (here()?.root !== before) {
    S.open = new Set()
    if (!S.editing) void refresh()
  } else if (!S.editing) drawBar()
})
ws.backend.onStatus((s) => {
  const was = S.backend
  S.backend = s?.state ?? 'starting'
  if (S.backend === 'running' && was !== 'running') void refresh()
  else render()
})

setInterval(() => {
  if (document.visibilityState === 'visible' && !S.busy) void refresh()
}, POLL_MS)

S.sessions = (await ws.sessions.list()) ?? []
S.backend = (await ws.backend.status())?.state ?? 'starting'
render()
void refresh()
