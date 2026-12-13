// The Memory tile's rules about text, with no file system: a memory file's frontmatter, the
// MEMORY.md index (its entries, pinning), and the sections of the user's CLAUDE.md (promoted
// memories live there). Plain JavaScript; test/memory-tile.test.ts runs it as shipped.
//
// What Claude Code does with these files decides what "priority" can mean, so it is said here once:
//   - MEMORY.md, the index, is put in every session's context (the CLI cuts it at about 24 KB);
//   - a memory's own file is read only when the session thinks it relevant (a Read call);
//   - ~/.claude/CLAUDE.md is loaded whole into every session in every project.
// So the tile offers three levels: on demand (the default), pinned (the body copied under its
// index entry, so it is in every session of the project) and global (moved into CLAUDE.md).

import { createHash } from 'node:crypto'

/** About where the CLI stops reading MEMORY.md. */
export const INDEX_LIMIT = 24_400
export const TYPES = ['user', 'feedback', 'project', 'reference']
export const PROMOTED_HEADING = '## Promoted memories'
const PIN = '**Pinned:** '

export const hashOf = (text) => createHash('sha256').update(text).digest('hex').slice(0, 16)

/** A memory's file name: one plain name ending .md, never the index, never a path. */
export function isMemoryFile(name) {
  return typeof name === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,120}\.md$/.test(name) && name !== 'MEMORY.md'
}

/** The CLI's folder name for a project: every character that is not a letter or digit becomes '-'. */
export const slugOf = (folder) => folder.replace(/[^A-Za-z0-9]/g, '-')

/** A slug made of a memory's name, for a file name. */
export function fileFor(name, taken = new Set()) {
  const base = String(name).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80) || 'memory'
  let file = `${base}.md`
  for (let n = 2; taken.has(file); n++) file = `${base}-${n}.md`
  return file
}

// ---- frontmatter ----------------------------------------------------------------------------

function unquote(v) {
  const s = v.trim()
  if (s.startsWith('"')) {
    try {
      return JSON.parse(s)
    } catch {
      return s.slice(1, -1)
    }
  }
  if (s.startsWith("'") && s.endsWith("'")) return s.slice(1, -1).replace(/''/g, "'")
  return s
}

/** { front: [lines] | null, body, fields: { name, description, type, modified } } */
export function parseMemory(text) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(text)
  if (!m) return { front: null, body: text, fields: {} }
  const front = m[1].split(/\r?\n/)
  const top = {}
  const meta = {}
  let inMeta = false
  for (const line of front) {
    const kv = /^(\s*)([A-Za-z_][\w-]*):\s?(.*)$/.exec(line)
    if (!kv) continue
    const [, indent, key, value] = kv
    if (!indent) {
      inMeta = key === 'metadata' && value.trim() === ''
      if (!inMeta) top[key] = unquote(value)
    } else if (inMeta) meta[key] = unquote(value)
  }
  return {
    front,
    body: text.slice(m[0].length),
    fields: { name: top.name ?? '', description: top.description ?? '', type: meta.type ?? top.type ?? '', modified: meta.modified ?? '' },
  }
}

function setLine(front, key, value, nested) {
  const out = [...front]
  const want = nested ? new RegExp(`^\\s+${key}:`) : new RegExp(`^${key}:`)
  let inMeta = false
  let metaAt = -1
  for (let i = 0; i < out.length; i++) {
    const line = out[i]
    if (/^\S/.test(line)) inMeta = /^metadata:\s*$/.test(line)
    if (/^metadata:\s*$/.test(line)) metaAt = i
    if (want.test(line) && (!nested || inMeta)) {
      const indent = nested ? /^(\s+)/.exec(line)[1] : ''
      out[i] = `${indent}${key}: ${value}`
      return out
    }
  }
  if (!nested) return [...out, `${key}: ${value}`]
  if (metaAt < 0) return [...out, 'metadata:', `  ${key}: ${value}`]
  out.splice(metaAt + 1, 0, `  ${key}: ${value}`)
  return out
}

/** A memory file with new description, type and body; everything else in its frontmatter kept. */
export function writeMemory(text, { description, type, body }, now = new Date()) {
  const { front, fields } = parseMemory(text)
  let lines = front ?? [`name: ${fields.name || 'memory'}`]
  if (description !== undefined) lines = setLine(lines, 'description', JSON.stringify(oneLine(description)), false)
  if (type !== undefined) {
    // A file that kept type at the top level keeps it there.
    const topType = lines.some((l) => /^type:/.test(l))
    lines = setLine(lines, 'type', type, !topType)
  }
  if (front && lines.some((l) => /^\s+modified:/.test(l))) lines = setLine(lines, 'modified', now.toISOString(), true)
  return `---\n${lines.join('\n')}\n---\n\n${tidyBody(body ?? parseMemory(text).body)}`
}

/** A new memory file, in the shape the CLI writes. */
export function newMemory({ name, description, type, body }, now = new Date()) {
  const lines = [`name: ${name}`, `description: ${JSON.stringify(oneLine(description ?? ''))}`, 'metadata:', '  node_type: memory', `  type: ${TYPES.includes(type) ? type : 'project'}`, `  modified: ${now.toISOString()}`]
  return `---\n${lines.join('\n')}\n---\n\n${tidyBody(body)}`
}

const oneLine = (s) => String(s).replace(/\s*\n\s*/g, ' ').trim()
const tidyBody = (s) => `${String(s).replace(/^\s*\n/, '').trimEnd()}\n`

// ---- the index (MEMORY.md) ------------------------------------------------------------------

const ENTRY = /^- (\*\*Pinned:\*\* )?\[([^\]]*)\]\(([^)\s]+)\)\s*(?:[—–-]\s*)?(.*)$/

/** Each entry: { file, title, hook, pinned, start, end (line indexes, end exclusive), body } */
export function indexEntries(text) {
  const lines = text.split('\n')
  const out = []
  for (let i = 0; i < lines.length; i++) {
    const m = ENTRY.exec(lines[i])
    if (!m) continue
    let end = i + 1
    while (end < lines.length && /^ {2}/.test(lines[end])) end++
    out.push({
      file: decodeURIComponent(m[3]),
      title: m[2],
      hook: m[4].trim(),
      pinned: Boolean(m[1]),
      start: i,
      end,
      body: lines.slice(i + 1, end).map((l) => l.slice(2)).join('\n').trim(),
    })
  }
  return out
}

export const entryLine = ({ file, title, hook }, pinned = false) => `- ${pinned ? PIN : ''}[${title.replace(/[[\]]/g, '')}](${file})${hook ? ` — ${oneLine(hook)}` : ''}`

const indent = (body) =>
  body
    .trimEnd()
    .split('\n')
    .map((l) => `  ${l}`.trimEnd() || '  ')

function splice(text, start, end, insert) {
  const lines = text.split('\n')
  lines.splice(start, end - start, ...insert)
  return lines.join('\n')
}

const find = (text, file) => indexEntries(text).find((e) => e.file === file)

/** The index with one entry removed (pinned body and all), and what was removed. */
export function removeEntry(text, file) {
  const e = find(text, file)
  if (!e) return { text, removed: null }
  return { text: splice(text, e.start, e.end, []), removed: text.split('\n').slice(e.start, e.end).join('\n') }
}

/** The index with a line (or block) added after the last entry, or at the end. */
export function addEntry(text, block) {
  const all = indexEntries(text)
  if (!all.length) return `${text.trimEnd()}${text.trim() ? '\n' : ''}${block}\n`
  return splice(text, all[all.length - 1].end, all[all.length - 1].end, block.split('\n'))
}

/** Replace an entry's title and hook (and, if pinned, its body), keeping its place. */
export function setEntry(text, file, { title, hook, body }) {
  const e = find(text, file)
  if (!e) return text
  const line = entryLine({ file, title: title ?? e.title, hook: hook ?? e.hook }, e.pinned)
  return splice(text, e.start, e.end, e.pinned ? [line, ...indent(body ?? e.body)] : [line])
}

/** Pinned: the entry moves to the top of the index with the memory's body under it. */
export function pin(text, file, body, fallback) {
  const e = find(text, file)
  const title = e?.title ?? fallback.title
  const hook = e?.hook ?? fallback.hook
  const without = e ? splice(text, e.start, e.end, []) : text
  const block = [entryLine({ file, title, hook }, true), ...indent(body)]
  const rest = indexEntries(without)
  const lastPin = rest.filter((x) => x.pinned).pop()
  const at = lastPin ? lastPin.end : rest.length ? rest[0].start : without.split('\n').length
  if (!rest.length && !without.trim()) return `${block.join('\n')}\n`
  return splice(without, at, at, block)
}

export function unpin(text, file) {
  const e = find(text, file)
  if (!e || !e.pinned) return text
  return splice(text, e.start, e.end, [entryLine(e, false)])
}

// ---- the user's CLAUDE.md -------------------------------------------------------------------

const META = /^<!-- memory (\{.*\}) -->\s*$/

/**
 * Its sections, each an item the tile can edit: the text before the first `##` ("top"), each
 * `##` section, and inside "## Promoted memories" each `###` (a promoted memory). Headings inside
 * code fences are text.
 */
export function claudeSections(text) {
  const lines = text.split('\n')
  const heads = []
  let fence = false
  let inPromoted = false
  lines.forEach((line, i) => {
    if (/^\s*(```|~~~)/.test(line)) fence = !fence
    if (fence) return
    if (/^## /.test(line)) {
      inPromoted = line.trim() === PROMOTED_HEADING
      heads.push({ i, level: 2, promotedHead: inPromoted })
    } else if (inPromoted && /^### /.test(line)) heads.push({ i, level: 3 })
  })
  const items = []
  const seen = new Map()
  const push = (start, end, level, title, extra = {}) => {
    const body = lines.slice(start, end).join('\n')
    const base = `${level}:${title}`
    const n = (seen.get(base) ?? 0) + 1
    seen.set(base, n)
    items.push({ key: n > 1 ? `${base}#${n}` : base, level, title, start, end, text: body, hash: hashOf(body), ...extra })
  }
  const first = heads.length ? heads[0].i : lines.length
  if (lines.slice(0, first).some((l) => l.trim())) {
    const h1 = lines.slice(0, first).find((l) => /^# /.test(l))
    push(0, first, 1, h1 ? h1.slice(2).trim() : 'Top')
  }
  heads.forEach((h, k) => {
    // A section runs to the next heading of its level or above; the promoted heading's own item is
    // only the text before its first ###.
    let end = lines.length
    for (const n of heads.slice(k + 1)) {
      if (n.level <= h.level || h.promotedHead) {
        end = n.i
        break
      }
    }
    const title = lines[h.i].replace(/^#+\s*/, '').trim()
    if (h.promotedHead) {
      if (lines.slice(h.i + 1, end).some((l) => l.trim())) push(h.i, end, 2, title, { promotedHead: true })
      return
    }
    const extra = {}
    if (h.level === 3) {
      const meta = META.exec(lines[h.i + 1] ?? '')
      try {
        extra.promoted = meta ? JSON.parse(meta[1]) : { name: '', from: '', type: '' }
      } catch {
        extra.promoted = { name: '', from: '', type: '' }
      }
    }
    push(h.i, end, h.level, title, extra)
  })
  return { items, promotedAt: heads.find((h) => h.promotedHead)?.i ?? -1 }
}

/** What the tile shows of an item: the heading apart, the memory comment hidden. */
export function sectionBody(item) {
  const lines = item.text.split('\n')
  const rest = item.level === 1 ? lines : lines.slice(1)
  return rest
    .filter((l, i) => !(i === 0 && item.promoted && META.test(l)))
    .join('\n')
    .trim()
}

const find2 = (text, key) => claudeSections(text).items.find((s) => s.key === key)

export class Stale extends Error {
  constructor(what) {
    super(`${what} changed since it was opened; it has been read again`)
    this.stale = true
  }
}

/** Replace a section's heading and body; refused (Stale) if it is not the text the tile saw. */
export function replaceSection(text, key, hash, { title, body }) {
  const s = find2(text, key)
  if (!s || s.hash !== hash) throw new Stale('That section')
  const lines = s.text.split('\n')
  const head = s.level === 1 ? [] : [`${'#'.repeat(s.level)} ${oneLine(title ?? s.title)}`]
  const meta = s.promoted && META.test(lines[1] ?? '') ? [lines[1]] : []
  const tail = s.end < text.split('\n').length ? [''] : []
  return splice(text, s.start, s.end, [...head, ...meta, ...String(body).trimEnd().split('\n'), ...tail])
}

/** Remove a section; when the last promoted memory goes, so does its heading. */
export function removeSection(text, key, hash) {
  const s = find2(text, key)
  if (!s || s.hash !== hash) throw new Stale('That section')
  let out = splice(text, s.start, s.end, [])
  const { items, promotedAt } = claudeSections(out)
  if (promotedAt >= 0 && !items.some((i) => i.promoted) && !items.some((i) => i.promotedHead)) {
    const lines = out.split('\n')
    let end = promotedAt + 1
    while (end < lines.length && !lines[end].trim()) end++
    out = splice(out, promotedAt, end, [])
  }
  return { text: out.replace(/\n{3,}$/, '\n\n'), removed: s.text }
}

/** A memory added as a ### under "## Promoted memories" (made at the end if missing). */
export function addPromoted(text, { title, name, from, type, description, body }) {
  const meta = JSON.stringify({ name, from, type, description }).replace(/>/g, '\\u003e')
  const block = [`### ${oneLine(title)}`, `<!-- memory ${meta} -->`, ...String(body).trim().split('\n'), '']
  const { items, promotedAt } = claudeSections(text)
  if (promotedAt < 0) return `${text.trimEnd()}\n\n${PROMOTED_HEADING}\n\n${block.join('\n')}`
  const last = items.filter((i) => i.promoted || i.promotedHead).pop()
  const at = last ? last.end : promotedAt + 1
  const lines = text.split('\n')
  const pad = lines[at - 1]?.trim() ? [''] : []
  return splice(text, at, at, [...pad, ...block])
}
