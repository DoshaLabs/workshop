// The Memory tile's backend (the trusted tier: a program beside the page with full access to this
// Mac; only tiles that ship with workshop may have one). It reads and writes Claude Code's own
// memory files, which no sandboxed page could reach:
//   - a project's memories: <config>/projects/<slug of the repo root>/memory/*.md, and MEMORY.md,
//     the index every session of that project starts with;
//   - the user's CLAUDE.md (<config>/CLAUDE.md), loaded whole into every session everywhere.
// <config> is CLAUDE_CONFIG_DIR, else ~/.claude.
//
// The page names a project only by a session id; the folder comes from the list core hands this
// program, so a page can never point it at a path of its own. A memory is named by its file name
// alone (lib/model.mjs isMemoryFile). Every write goes through one queue, is atomic (a temporary
// file renamed over), refuses a file that changed since the page read it, and keeps what it
// replaced or removed in a trash folder beside it, which is what Undo restores.

import { mkdir, readdir, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, join } from 'node:path'
import {
  INDEX_LIMIT,
  Stale,
  TYPES,
  addEntry,
  addPromoted,
  claudeSections,
  entryLine,
  fileFor,
  hashOf,
  indexEntries,
  isMemoryFile,
  newMemory,
  parseMemory,
  pin,
  removeEntry,
  removeSection,
  replaceSection,
  sectionBody,
  setEntry,
  slugOf,
  unpin,
  writeMemory,
} from './lib/model.mjs'
import { createRecall } from './lib/recall.mjs'

const home = homedir()
const config = process.env.CLAUDE_CONFIG_DIR || join(home, '.claude')
const projectsDir = join(config, 'projects')
const globalFile = join(config, 'CLAUDE.md')
const globalTrash = join(config, 'memory-trash')
/** How many copies of CLAUDE.md the trash keeps. */
const KEEP_GLOBAL = 20
/** How many removed or replaced memories a trash folder keeps. */
const KEEP_TRASH = 200
/** Transcripts are read again at most this often. */
const RECALL_MS = 4000

const read = (p) => readFile(p, 'utf8').catch((e) => (e.code === 'ENOENT' ? null : Promise.reject(e)))

async function atomic(path, text) {
  const tmp = join(path, '..', `.${basename(path)}.tmp-${process.pid}-${Date.now()}`)
  await writeFile(tmp, text, { mode: 0o644 })
  await rename(tmp, path)
}

const stamp = () => new Date().toISOString().replace(/[:.]/g, '-')

export default function ({ handle, sessions }) {
  const recall = createRecall({ projectsDir, home })
  let recallAt = new Map()

  // One write at a time, whoever asks.
  let queue = Promise.resolve()
  const serial = (fn) => {
    const p = queue.then(fn, fn)
    queue = p.catch(() => {})
    return p
  }

  /** The project a session belongs to, as core knows it; refused for an id core does not know. */
  function projectOf(id) {
    const s = sessions().find((x) => x.id === id)
    if (!s) throw new Error('no such session')
    const root = s.root || s.folder
    const slug = slugOf(root)
    return { root, slug, name: basename(root), dir: join(projectsDir, slug, 'memory'), trash: join(projectsDir, slug, 'memory-trash') }
  }

  const fileIn = (p, file) => {
    if (!isMemoryFile(file)) throw new Error('not a memory file')
    return join(p.dir, file)
  }

  async function toTrash(dir, what) {
    await mkdir(dir, { recursive: true })
    const id = `${stamp()}-${Math.random().toString(36).slice(2, 8)}`
    await writeFile(join(dir, `${id}.json`), JSON.stringify(what, null, 2))
    const all = (await readdir(dir)).filter((n) => n.endsWith('.json')).sort()
    await Promise.all(all.slice(0, Math.max(0, all.length - KEEP_TRASH)).map((n) => unlink(join(dir, n)).catch(() => {})))
    return id
  }

  /** CLAUDE.md is precious: a copy before every write, the last KEEP_GLOBAL kept. */
  async function backupGlobal(text) {
    if (text == null) return
    await mkdir(globalTrash, { recursive: true })
    await writeFile(join(globalTrash, `CLAUDE.md.${stamp()}`), text)
    const old = (await readdir(globalTrash)).filter((n) => n.startsWith('CLAUDE.md.')).sort()
    await Promise.all(old.slice(0, Math.max(0, old.length - KEEP_GLOBAL)).map((n) => unlink(join(globalTrash, n)).catch(() => {})))
  }

  async function writeGlobal(before, after) {
    await backupGlobal(before)
    await atomic(globalFile, after)
  }

  const nameOf = (id) => sessions().find((s) => s.id === id)?.name ?? ''

  async function listProject(p) {
    const index = (await read(join(p.dir, 'MEMORY.md'))) ?? ''
    let names = []
    try {
      names = (await readdir(p.dir)).filter(isMemoryFile)
    } catch (e) {
      if (e.code !== 'ENOENT') throw e
    }
    if (Date.now() - (recallAt.get(p.slug) ?? 0) > RECALL_MS) {
      recallAt.set(p.slug, Date.now())
      await recall.refresh(p.slug, [p.dir])
    }
    const entries = indexEntries(index)
    const byFile = new Map(entries.map((e) => [e.file, e]))
    const memories = []
    for (const file of names) {
      const path = join(p.dir, file)
      const [text, st] = await Promise.all([read(path), stat(path).catch(() => null)])
      if (text == null) continue
      const { fields, body } = parseMemory(text)
      const e = byFile.get(file)
      const r = recall.of(p.dir, file)
      memories.push({
        file,
        name: fields.name || file.replace(/\.md$/, ''),
        description: fields.description,
        type: TYPES.includes(fields.type) ? fields.type : '',
        body: body.trim(),
        mtime: st?.mtimeMs ?? 0,
        hash: hashOf(text),
        bytes: Buffer.byteLength(text),
        title: e?.title ?? '',
        hook: e?.hook ?? '',
        indexed: Boolean(e),
        pinned: Boolean(e?.pinned),
        pinStale: Boolean(e?.pinned && e.body !== body.trim()),
        recall: { ...r, lastSessionName: nameOf(r.lastSession) },
      })
    }
    const orphans = entries.filter((e) => !names.includes(e.file)).map((e) => ({ file: e.file, title: e.title }))
    return { root: p.root, name: p.name, dir: p.dir, exists: names.length > 0 || index !== '', index: { bytes: Buffer.byteLength(index), limit: INDEX_LIMIT }, memories, orphans }
  }

  async function listGlobal() {
    const text = await read(globalFile)
    if (text == null) return { path: globalFile, exists: false, sections: [] }
    return {
      path: globalFile,
      exists: true,
      bytes: Buffer.byteLength(text),
      sections: claudeSections(text).items.map((s) => ({ key: s.key, level: s.level, title: s.title, body: sectionBody(s), hash: s.hash, promoted: s.promoted ?? null, promotedHead: Boolean(s.promotedHead) })),
    }
  }

  // { session } → { project, global }; with no session, the global file alone.
  handle('list', async (body) => {
    const project = body?.session ? await listProject(projectOf(body.session)) : null
    return { project, global: await listGlobal(), at: Date.now() }
  })

  async function current(p, file, hash) {
    const path = fileIn(p, file)
    const text = await read(path)
    if (text == null) throw new Error('that memory is gone')
    if (hash && hashOf(text) !== hash) throw new Stale('That memory')
    return { path, text }
  }

  async function editIndex(p, fn) {
    const path = join(p.dir, 'MEMORY.md')
    const before = (await read(path)) ?? ''
    const after = fn(before)
    if (after !== before) await atomic(path, after)
  }

  // { session, file, hash, description, type, body, title, hook } → { hash }
  handle('save', (b) =>
    serial(async () => {
      const p = projectOf(b?.session)
      const { path, text } = await current(p, b.file, b.hash)
      if (b.type !== undefined && !TYPES.includes(b.type)) throw new Error('type: user, feedback, project or reference')
      const next = writeMemory(text, { description: str(b.description), type: b.type, body: str(b.body) })
      await toTrash(p.trash, { kind: 'edit', file: b.file, content: text })
      await atomic(path, next)
      const body = parseMemory(next).body.trim()
      await editIndex(p, (idx) => {
        const has = indexEntries(idx).some((e) => e.file === b.file)
        if (!has) return idx
        return setEntry(idx, b.file, { title: str(b.title), hook: str(b.hook), body })
      })
      return { hash: hashOf(next) }
    })
  )

  // { session, file } → an index line for a memory the index does not name.
  handle('index', (b) =>
    serial(async () => {
      const p = projectOf(b?.session)
      const { text } = await current(p, b.file)
      const { fields } = parseMemory(text)
      await editIndex(p, (idx) => (indexEntries(idx).some((e) => e.file === b.file) ? idx : addEntry(idx, entryLine({ file: b.file, title: fields.name || b.file, hook: fields.description }))))
      return { ok: true }
    })
  )

  // { session, file, hash } → { undo }: the file and its index entry go to the trash.
  handle('delete', (b) =>
    serial(async () => {
      const p = projectOf(b?.session)
      const { path, text } = await current(p, b.file, b.hash)
      let removed = null
      await editIndex(p, (idx) => {
        const r = removeEntry(idx, b.file)
        removed = r.removed
        return r.text
      })
      const undo = await toTrash(p.trash, { kind: 'delete', file: b.file, content: text, entry: removed })
      await unlink(path)
      return { undo: { scope: 'project', id: undo } }
    })
  )

  // { session, file, on } → pinned or not
  handle('pin', (b) =>
    serial(async () => {
      const p = projectOf(b?.session)
      const { text } = await current(p, b.file)
      const { fields, body } = parseMemory(text)
      await editIndex(p, (idx) => (b.on ? pin(idx, b.file, body.trim(), { title: fields.name || b.file, hook: fields.description }) : unpin(idx, b.file)))
      return { pinned: Boolean(b.on) }
    })
  )

  // { session, file, hash } → { undo }: moved to CLAUDE.md, every project's, then gone from here.
  handle('promote', (b) =>
    serial(async () => {
      const p = projectOf(b?.session)
      const { path, text } = await current(p, b.file, b.hash)
      const { fields, body } = parseMemory(text)
      const entry = indexEntries((await read(join(p.dir, 'MEMORY.md'))) ?? '').find((e) => e.file === b.file)
      const before = await read(globalFile)
      const after = addPromoted(before ?? '', {
        title: entry?.title || fields.name || b.file,
        name: fields.name || b.file.replace(/\.md$/, ''),
        from: p.root,
        type: fields.type,
        description: fields.description,
        body,
      })
      await writeGlobal(before, after)
      let removed = null
      await editIndex(p, (idx) => {
        const r = removeEntry(idx, b.file)
        removed = r.removed
        return r.text
      })
      const undo = await toTrash(p.trash, { kind: 'promote', file: b.file, content: text, entry: removed })
      await unlink(path)
      return { undo: { scope: 'project', id: undo } }
    })
  )

  // { session, key, hash } → a promoted memory back into the session's project, out of CLAUDE.md.
  handle('demote', (b) =>
    serial(async () => {
      const p = projectOf(b?.session)
      const before = await read(globalFile)
      if (before == null) throw new Error('no CLAUDE.md')
      const s = claudeSections(before).items.find((x) => x.key === b.key)
      if (!s || s.hash !== b.hash) throw new Stale('That section')
      if (!s.promoted) throw new Error('only a promoted memory moves back to a project')
      const { text: after } = removeSection(before, b.key, b.hash)
      await mkdir(p.dir, { recursive: true })
      const taken = new Set(await readdir(p.dir))
      const file = s.promoted.name && isMemoryFile(`${s.promoted.name}.md`) && !taken.has(`${s.promoted.name}.md`) ? `${s.promoted.name}.md` : fileFor(s.promoted.name || s.title, taken)
      const description = s.promoted.description || s.title
      await atomic(join(p.dir, file), newMemory({ name: file.replace(/\.md$/, ''), description, type: s.promoted.type, body: sectionBody(s) }))
      await editIndex(p, (idx) => addEntry(idx, entryLine({ file, title: s.title, hook: description })))
      await writeGlobal(before, after)
      return { file }
    })
  )

  // { key, hash, title, body } → a section of CLAUDE.md rewritten
  handle('saveglobal', (b) =>
    serial(async () => {
      const before = await read(globalFile)
      if (before == null) throw new Error('no CLAUDE.md')
      await writeGlobal(before, replaceSection(before, b?.key, b?.hash, { title: str(b.title), body: str(b.body) ?? '' }))
      return { ok: true }
    })
  )

  // { key, hash } → { undo }
  handle('deleteglobal', (b) =>
    serial(async () => {
      const before = await read(globalFile)
      if (before == null) throw new Error('no CLAUDE.md')
      const { text, removed } = removeSection(before, b?.key, b?.hash)
      await writeGlobal(before, text)
      const id = await toTrash(globalTrash, { kind: 'delete', section: removed })
      return { undo: { scope: 'global', id } }
    })
  )

  // { undo: { scope, id }, session? } → what was deleted or promoted, put back
  handle('undo', (b) =>
    serial(async () => {
      const u = b?.undo
      if (!u || !/^[\w-]+$/.test(u.id ?? '')) throw new Error('nothing to undo')
      if (u.scope === 'global') {
        const what = JSON.parse(await readFile(join(globalTrash, `${u.id}.json`), 'utf8'))
        const before = (await read(globalFile)) ?? ''
        await writeGlobal(before, `${before.trimEnd()}\n\n${what.section.trim()}\n`)
        await unlink(join(globalTrash, `${u.id}.json`))
        return { ok: true }
      }
      const p = projectOf(b?.session)
      const what = JSON.parse(await readFile(join(p.trash, `${u.id}.json`), 'utf8'))
      const path = fileIn(p, what.file)
      if ((await read(path)) != null) throw new Error(`${what.file} exists again; nothing was changed`)
      if (what.kind === 'promote') {
        // Take it back out of CLAUDE.md too, if it is still there as it was put.
        const before = await read(globalFile)
        const s = before && claudeSections(before).items.find((x) => x.promoted && x.promoted.from === p.root && x.promoted.name === (parseMemory(what.content).fields.name || what.file.replace(/\.md$/, '')))
        if (s) await writeGlobal(before, removeSection(before, s.key, s.hash).text)
      }
      await mkdir(p.dir, { recursive: true })
      await atomic(path, what.content)
      if (what.entry) await editIndex(p, (idx) => (indexEntries(idx).some((e) => e.file === what.file) ? idx : addEntry(idx, what.entry)))
      await unlink(join(p.trash, `${u.id}.json`))
      return { ok: true }
    })
  )
}

const str = (v) => (v === undefined || v === null ? undefined : String(v))
