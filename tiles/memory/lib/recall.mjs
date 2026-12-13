// Which memories sessions have called on, read from the CLI's own transcripts.
//
// Claude Code puts MEMORY.md (the index) in every session, and a memory's own file is read only
// when the session decides it is relevant: that Read call, in the transcript, is the one honest
// sign a memory was recalled. A Write or Edit of it is a memory made or changed. A Bash command
// naming the file (cat, sed -n) counts as a read. Nothing else is guessed.
//
// Transcripts are `<config>/projects/<slug>/<session id>.jsonl` (and a subagent's under
// `<session id>/subagents/`). A project's are its own slug's folder and its worktrees' (the slug
// followed by "--", as `.claude/worktrees/x` encodes). Files are read from where the last read
// stopped, so a refresh costs only what was appended.

import { open, readdir, stat } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'

/** How far back a transcript is read (by its modification time) and reads are counted. */
export const WINDOW_MS = 30 * 24 * 3600 * 1000
const CHUNK = 1 << 20
const READS = new Set(['Read'])
const WRITES = new Set(['Write', 'Edit', 'MultiEdit'])

const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/**
 * The memory files one transcript line touches: [{ dir, file, kind: 'read' | 'write', at, tool }].
 * `dirs` are memory folders (absolute), `home` turns `~/` and `$HOME/` back into the folder.
 */
export function refsIn(line, dirs, home) {
  // The CLI's own bookkeeping lines quote whole prompts (memory paths included): never a tool call.
  if (!line.includes('"tool_use"') || line.startsWith('{"type":"api-request') || line.startsWith('{"type":"file-history')) return []
  let o
  try {
    o = JSON.parse(line)
  } catch {
    return []
  }
  if (o?.type !== 'assistant' || !Array.isArray(o.message?.content)) return []
  const at = Date.parse(o.timestamp) || 0
  const out = []
  for (const b of o.message.content) {
    if (b?.type !== 'tool_use' || !b.input) continue
    if (READS.has(b.name) || WRITES.has(b.name)) {
      const p = typeof b.input.file_path === 'string' ? b.input.file_path : ''
      const dir = dirname(p)
      if (dirs.includes(dir) && p.endsWith('.md')) out.push({ id: b.id, dir, file: basename(p), kind: READS.has(b.name) ? 'read' : 'write', at, tool: b.name })
    } else if (b.name === 'Bash' && typeof b.input.command === 'string') {
      const cmd = b.input.command
      for (const dir of dirs) {
        const forms = [dir]
        if (home && dir.startsWith(`${home}/`)) forms.push(`~${dir.slice(home.length)}`, `$HOME${dir.slice(home.length)}`, `\${HOME}${dir.slice(home.length)}`)
        const re = new RegExp(`(?:${forms.map(escape).join('|')})/([A-Za-z0-9._-]+\\.md)`, 'g')
        for (const m of cmd.matchAll(re)) out.push({ id: `${b.id}:${m[1]}`, dir, file: m[1], kind: 'read', at, tool: 'Bash' })
      }
    }
  }
  return out
}

/** The session a transcript belongs to: its file name, or for a subagent's, the folder above. */
export function sessionOfPath(path) {
  const name = basename(path, '.jsonl')
  if (basename(dirname(path)) === 'subagents') return basename(dirname(dirname(path)))
  return name
}

/** One scanner per backend; `projectsDir` is `<config>/projects`. */
export function createRecall({ projectsDir, home, now = () => Date.now() }) {
  const files = new Map() // transcript path → { offset, rest }
  const seen = new Set() // tool_use ids counted
  const hits = new Map() // `${dir}/${file}` → { reads: [{ at, session }], lastWrite, writeSession }

  function add(ref, session) {
    if (seen.has(ref.id)) return
    seen.add(ref.id)
    const key = `${ref.dir}/${ref.file}`
    let h = hits.get(key)
    if (!h) hits.set(key, (h = { reads: [], lastWrite: 0, writeSession: '' }))
    if (ref.kind === 'read') {
      h.reads.push({ at: ref.at, session })
      if (h.reads.length > 400) h.reads.splice(0, h.reads.length - 400)
    } else if (ref.at >= h.lastWrite) {
      h.lastWrite = ref.at
      h.writeSession = session
    }
  }

  async function transcriptsOf(slug) {
    let names
    try {
      names = await readdir(projectsDir)
    } catch {
      return []
    }
    const folders = names.filter((n) => n === slug || n.startsWith(`${slug}--`)).map((n) => join(projectsDir, n))
    const out = []
    for (const f of folders) {
      let entries
      try {
        entries = await readdir(f, { withFileTypes: true })
      } catch {
        continue
      }
      for (const e of entries) {
        if (e.isFile() && e.name.endsWith('.jsonl')) out.push(join(f, e.name))
        else if (e.isDirectory()) {
          try {
            for (const s of await readdir(join(f, e.name, 'subagents'))) if (s.endsWith('.jsonl')) out.push(join(f, e.name, 'subagents', s))
          } catch {
            /* no subagents */
          }
        }
      }
    }
    return out
  }

  async function readNew(path, dirs) {
    let st
    try {
      st = await stat(path)
    } catch {
      files.delete(path)
      return
    }
    if (now() - st.mtimeMs > WINDOW_MS) return
    let f = files.get(path)
    if (!f || st.size < f.offset) files.set(path, (f = { offset: 0, rest: '' }))
    if (st.size === f.offset) return
    const session = sessionOfPath(path)
    const fh = await open(path, 'r')
    try {
      const buf = Buffer.alloc(CHUNK)
      while (f.offset < st.size) {
        const { bytesRead } = await fh.read(buf, 0, Math.min(CHUNK, st.size - f.offset), f.offset)
        if (!bytesRead) break
        f.offset += bytesRead
        const text = f.rest + buf.toString('utf8', 0, bytesRead)
        const lines = text.split('\n')
        f.rest = lines.pop() ?? ''
        // A line longer than the window is never a tool call worth keeping whole.
        if (f.rest.length > 8 * CHUNK) f.rest = ''
        for (const line of lines) if (line.includes('memory/')) for (const r of refsIn(line, dirs, home)) add(r, session)
      }
    } finally {
      await fh.close()
    }
  }

  return {
    /** Reads what is new in the project's transcripts. `dirs`: the memory folders to look for. */
    async refresh(slug, dirs) {
      for (const p of await transcriptsOf(slug)) await readNew(p, dirs)
    },
    /** { lastRead, reads (in the window), sessions (distinct), lastSession, lastWrite } for one memory. */
    of(dir, file) {
      const h = hits.get(`${dir}/${file}`)
      if (!h) return { lastRead: 0, reads: 0, sessions: 0, lastSession: '', lastWrite: 0 }
      const since = now() - WINDOW_MS
      const reads = h.reads.filter((r) => r.at >= since)
      const last = reads.reduce((a, r) => (r.at > a.at ? r : a), { at: 0, session: '' })
      return { lastRead: last.at, reads: reads.length, sessions: new Set(reads.map((r) => r.session)).size, lastSession: last.session, lastWrite: h.lastWrite }
    },
  }
}
