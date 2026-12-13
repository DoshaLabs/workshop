// The Memory tile's page rules, with no DOM: which projects there are, the order memories are
// listed in, how a time is said. Tested as shipped by test/memory-tile.test.ts.

const MIN = 60_000
const HOUR = 60 * MIN
const DAY = 24 * HOUR

/** "just now", "5m", "3h", "2d", "Nov 3". */
export function ago(at, now = Date.now()) {
  if (!at) return ''
  const d = Math.max(0, now - at)
  if (d < MIN) return 'just now'
  if (d < HOUR) return `${Math.floor(d / MIN)}m ago`
  if (d < DAY) return `${Math.floor(d / HOUR)}h ago`
  if (d < 14 * DAY) return `${Math.floor(d / DAY)}d ago`
  return new Date(at).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
}

/** The projects of the open sessions, one per repo root: [{ root, name, session (an id to ask by), focused }]. */
export function projectsOf(sessions) {
  const out = new Map()
  for (const s of sessions ?? []) {
    const root = s.root || s.project
    if (!root) continue
    const had = out.get(root)
    if (!had) out.set(root, { root, name: root.split('/').filter(Boolean).pop() || root, session: s.id, focused: Boolean(s.focused) })
    else if (s.focused) Object.assign(had, { session: s.id, focused: true })
  }
  return [...out.values()].sort((a, b) => Number(b.focused) - Number(a.focused) || a.name.localeCompare(b.name))
}

export const SORTS = ['recent', 'newest', 'name']

/** recent: last recalled first (then last changed); newest: last changed; name: A–Z. Pinned first in every order. */
export function sortMemories(list, how) {
  const by = {
    recent: (a, b) => (b.recall.lastRead || 0) - (a.recall.lastRead || 0) || b.mtime - a.mtime,
    newest: (a, b) => b.mtime - a.mtime,
    name: (a, b) => label(a).localeCompare(label(b)),
  }[how] ?? ((a, b) => b.mtime - a.mtime)
  return [...list].sort((a, b) => Number(b.pinned) - Number(a.pinned) || by(a, b))
}

export const label = (m) => m.title || m.name

/** Does a memory match the search words (every word, anywhere)? */
export function matches(m, q) {
  const words = String(q ?? '').toLowerCase().split(/\s+/).filter(Boolean)
  if (!words.length) return true
  const hay = `${m.title} ${m.name} ${m.description} ${m.hook} ${m.type} ${m.body}`.toLowerCase()
  return words.every((w) => hay.includes(w))
}

/** How a memory's recall is said in a row. */
export function recallText(r, now = Date.now()) {
  if (!r?.reads) return 'not read in 30 days'
  return `read ${ago(r.lastRead, now)}${r.reads > 1 ? ` · ×${r.reads}` : ''}`
}

/** Recalled in the last hour: the row is marked. */
export const fresh = (r, now = Date.now()) => Boolean(r?.lastRead && now - r.lastRead < HOUR)

export const kb = (n) => `${(n / 1000).toFixed(n < 10_000 ? 1 : 0)} KB`
