// The Memory tile's rules and backend, run against the files the tile ships (tiles/memory/).
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
// @ts-expect-error plain JavaScript, as a tile's backend is
import * as M from '../tiles/memory/lib/model.mjs'
// @ts-expect-error plain JavaScript
import { createRecall, refsIn, sessionOfPath } from '../tiles/memory/lib/recall.mjs'
// @ts-expect-error plain JavaScript, as a tile's page is
import { ago, matches, projectsOf, recallText, sortMemories } from '../tiles/memory/dist/view.js'

const MEM = `---
name: no-claude-in-ui-copy
description: "UI text never names Claude"
metadata:
  node_type: memory
  type: feedback
  modified: 2026-11-10T21:07:58.996Z
---

The launcher says "the session".

**Why:** a correction.
`

const INDEX = `- [No Claude in UI](no-claude-in-ui-copy.md) — names Claude only in model choices
- [Dev mode](dev-mode.md) — never npm run dev
`

describe('memory files', () => {
  it('reads the frontmatter the CLI writes', () => {
    const { fields, body } = M.parseMemory(MEM)
    expect(fields).toEqual({ name: 'no-claude-in-ui-copy', description: 'UI text never names Claude', type: 'feedback', modified: '2026-11-10T21:07:58.996Z' })
    expect(body.trim()).toMatch(/^The launcher/)
  })

  it('writes description, type and body, keeping the rest and stamping modified', () => {
    const out = M.writeMemory(MEM, { description: 'new\nline "q"', type: 'user', body: 'Body.' }, new Date('2026-11-26T00:00:00Z'))
    const { fields, body } = M.parseMemory(out)
    expect(fields).toMatchObject({ name: 'no-claude-in-ui-copy', description: 'new line "q"', type: 'user', modified: '2026-11-26T00:00:00.000Z' })
    expect(out).toContain('  node_type: memory')
    expect(body.trim()).toBe('Body.')
  })

  it('names files plainly and never as a path or the index', () => {
    expect(M.isMemoryFile('a-b.md')).toBe(true)
    for (const bad of ['MEMORY.md', '../x.md', 'a/b.md', '.hidden.md', 'x.txt', '']) expect(M.isMemoryFile(bad)).toBe(false)
    expect(M.fileFor('No "Claude"!', new Set(['no-claude.md']))).toBe('no-claude-2.md')
    expect(M.slugOf('/Users/c/.x/y z')).toBe('-Users-c--x-y-z')
  })
})

describe('the index', () => {
  it('lists entries with title, hook and file', () => {
    const e = M.indexEntries(INDEX)
    expect(e.map((x: { file: string }) => x.file)).toEqual(['no-claude-in-ui-copy.md', 'dev-mode.md'])
    expect(e[1]).toMatchObject({ title: 'Dev mode', hook: 'never npm run dev', pinned: false })
  })

  it('pins to the top with the body under it, and unpins in place', () => {
    const pinned = M.pin(INDEX, 'dev-mode.md', 'Line one.\n\nLine two.', { title: '', hook: '' })
    const lines = pinned.split('\n')
    expect(lines[0]).toBe('- **Pinned:** [Dev mode](dev-mode.md) — never npm run dev')
    expect(lines.slice(1, 4)).toEqual(['  Line one.', '  ', '  Line two.'])
    const e = M.indexEntries(pinned)
    expect(e[0]).toMatchObject({ file: 'dev-mode.md', pinned: true, body: 'Line one.\n\nLine two.' })
    expect(e).toHaveLength(2)
    const back = M.unpin(pinned, 'dev-mode.md')
    expect(M.indexEntries(back).map((x: { pinned: boolean }) => x.pinned)).toEqual([false, false])
    expect(back).not.toContain('Line one')
  })

  it('a pinned entry’s body follows an edit; removing takes the whole block', () => {
    let idx = M.pin(INDEX, 'dev-mode.md', 'old', { title: '', hook: '' })
    idx = M.setEntry(idx, 'dev-mode.md', { title: 'Dev', hook: 'h', body: 'new body' })
    expect(M.indexEntries(idx)[0]).toMatchObject({ title: 'Dev', hook: 'h', body: 'new body', pinned: true })
    const { text, removed } = M.removeEntry(idx, 'dev-mode.md')
    expect(removed).toContain('new body')
    expect(M.indexEntries(text)).toHaveLength(1)
    expect(M.addEntry(text, '- [X](x.md) — y').trim().split('\n').pop()).toBe('- [X](x.md) — y')
    expect(M.addEntry('', '- [X](x.md)')).toBe('- [X](x.md)\n')
  })
})

const CLAUDE = `# Colin's global instructions

Intro line.

## Documents

Local files.

\`\`\`
## not a heading
\`\`\`

## Style

Short.
`

describe('the user’s CLAUDE.md', () => {
  it('splits into the top and each section, fences kept whole', () => {
    const { items } = M.claudeSections(CLAUDE)
    expect(items.map((i: { key: string }) => i.key)).toEqual(['1:Colin\'s global instructions', '2:Documents', '2:Style'])
    expect(M.sectionBody(items[1])).toContain('## not a heading')
  })

  it('promotes into a section of its own, and removing the last one drops the heading', () => {
    const out = M.addPromoted(CLAUDE, { title: 'No Claude in UI', name: 'no-claude', from: '/Users/c/workshop', type: 'feedback', description: 'd -->', body: 'Body.' })
    expect(out).toContain('## Promoted memories\n\n### No Claude in UI\n<!-- memory ')
    expect(out).not.toContain('d -->')
    const items = M.claudeSections(out).items
    const p = items.find((i: { promoted?: unknown }) => i.promoted)
    expect(p.promoted).toEqual({ name: 'no-claude', from: '/Users/c/workshop', type: 'feedback', description: 'd -->' })
    expect(M.sectionBody(p)).toBe('Body.')
    const two = M.addPromoted(out, { title: 'Second', name: 's', from: '/x', type: 'user', description: '', body: 'B2' })
    expect(M.claudeSections(two).items.filter((i: { promoted?: unknown }) => i.promoted)).toHaveLength(2)
    const { text } = M.removeSection(out, p.key, p.hash)
    expect(text).not.toContain('Promoted memories')
    expect(text.trimEnd()).toBe(CLAUDE.trimEnd())
  })

  it('refuses to change a section that moved on since it was read', () => {
    const s = M.claudeSections(CLAUDE).items[2]
    expect(() => M.replaceSection(CLAUDE, s.key, 'nope', { title: 'x', body: 'y' })).toThrow(/changed since/)
    const out = M.replaceSection(CLAUDE, s.key, s.hash, { title: 'Tone', body: 'Plain.' })
    expect(out).toContain('## Tone\nPlain.')
    expect(out).not.toContain('## Style')
  })
})

describe('recall from transcripts', () => {
  const dir = '/h/.claude/projects/-p/memory'
  const line = (content: unknown[], ts = '2026-11-26T10:00:00Z') => JSON.stringify({ parentUuid: 'x', type: 'assistant', timestamp: ts, message: { content } })

  it('counts Read as recalled, Write and Edit as written, and Bash naming the file as read', () => {
    const l = line([
      { type: 'tool_use', id: 't1', name: 'Read', input: { file_path: `${dir}/a.md` } },
      { type: 'tool_use', id: 't2', name: 'Edit', input: { file_path: `${dir}/MEMORY.md` } },
      { type: 'tool_use', id: 't3', name: 'Bash', input: { command: 'cat ~/.claude/projects/-p/memory/b.md | head' } },
      { type: 'tool_use', id: 't4', name: 'Read', input: { file_path: '/elsewhere/memory/c.md' } },
    ])
    const refs = refsIn(l, [dir], '/h')
    expect(refs.map((r: { file: string; kind: string }) => `${r.file}:${r.kind}`)).toEqual(['a.md:read', 'MEMORY.md:write', 'b.md:read'])
  })

  it('never reads the CLI’s bookkeeping lines that quote whole prompts', () => {
    const blob = `{"type":"api-request-blob","x":${JSON.stringify(line([{ type: 'tool_use', id: 'z', name: 'Read', input: { file_path: `${dir}/a.md` } }]))}}`
    expect(refsIn(blob, [dir], '/h')).toEqual([])
    expect(sessionOfPath('/p/-x/abc.jsonl')).toBe('abc')
    expect(sessionOfPath('/p/-x/abc/subagents/agent-1.jsonl')).toBe('abc')
  })

  it('scans a project’s and its worktrees’ transcripts, reading only what was appended', async () => {
    const root = mkdtempSync(join(tmpdir(), 'mem-recall-'))
    const projects = join(root, 'projects')
    const mdir = join(projects, '-p', 'memory')
    mkdirSync(mdir, { recursive: true })
    mkdirSync(join(projects, '-p--claude-worktrees-w'), { recursive: true })
    mkdirSync(join(projects, '-p-other'), { recursive: true })
    const read = (id: string, f: string, ts: string) => line([{ type: 'tool_use', id, name: 'Read', input: { file_path: `${mdir}/${f}` } }], ts) + '\n'
    writeFileSync(join(projects, '-p', 's1.jsonl'), read('a', 'a.md', '2026-11-26T09:00:00Z'))
    writeFileSync(join(projects, '-p--claude-worktrees-w', 's2.jsonl'), read('b', 'a.md', '2026-11-26T11:00:00Z'))
    writeFileSync(join(projects, '-p-other', 's3.jsonl'), read('c', 'a.md', '2026-11-26T12:00:00Z'))
    const now = Date.parse('2026-11-26T12:00:00Z')
    const r = createRecall({ projectsDir: projects, home: '/nowhere', now: () => now })
    await r.refresh('-p', [mdir])
    expect(r.of(mdir, 'a.md')).toMatchObject({ reads: 2, sessions: 2, lastSession: 's2', lastRead: Date.parse('2026-11-26T11:00:00Z') })
    writeFileSync(join(projects, '-p', 's1.jsonl'), read('a', 'a.md', '2026-11-26T09:00:00Z') + read('d', 'a.md', '2026-11-26T11:30:00Z'))
    await r.refresh('-p', [mdir])
    expect(r.of(mdir, 'a.md')).toMatchObject({ reads: 3, lastSession: 's1' })
    expect(r.of(mdir, 'none.md').reads).toBe(0)
  })
})

describe('the page’s rules', () => {
  const m = (over: Record<string, unknown>) => ({ file: 'x.md', name: 'x', title: '', hook: '', description: '', type: '', body: '', mtime: 0, pinned: false, recall: { lastRead: 0, reads: 0 }, ...over })

  it('lists pinned first, then the most recently read', () => {
    const list = [m({ name: 'old', recall: { lastRead: 1, reads: 1 } }), m({ name: 'new', recall: { lastRead: 5, reads: 1 } }), m({ name: 'pin', pinned: true })]
    expect(sortMemories(list, 'recent').map((x: { name: string }) => x.name)).toEqual(['pin', 'new', 'old'])
    expect(sortMemories(list, 'name').map((x: { name: string }) => x.name)).toEqual(['pin', 'new', 'old'])
  })

  it('one project per repo root, the focused one first', () => {
    const p = projectsOf([
      { id: 'a', root: '/r/app', project: '/r/app' },
      { id: 'b', root: '/r/app', project: '/r/app/.claude/worktrees/x', focused: true },
      { id: 'c', root: '/r/site', project: '/r/site' },
    ])
    expect(p).toEqual([
      { root: '/r/app', name: 'app', session: 'b', focused: true },
      { root: '/r/site', name: 'site', session: 'c', focused: false },
    ])
  })

  it('says times and recall plainly, and searches every word', () => {
    const now = Date.parse('2026-11-26T12:00:00Z')
    expect(ago(now - 30_000, now)).toBe('just now')
    expect(ago(now - 3 * 3600_000, now)).toBe('3h ago')
    expect(recallText({ reads: 0 }, now)).toBe('not read in 30 days')
    expect(recallText({ reads: 3, lastRead: now - 120_000 }, now)).toBe('read 2m ago · ×3')
    expect(matches(m({ body: 'Dev mode rebuilds' }), 'dev rebuild')).toBe(true)
    expect(matches(m({ body: 'Dev mode' }), 'dev smoke')).toBe(false)
  })
})

describe('the backend', () => {
  it('edits, pins, promotes, demotes, deletes and undoes on real files', async () => {
    const config = mkdtempSync(join(tmpdir(), 'mem-backend-'))
    const root = '/Users/someone/app'
    const mdir = join(config, 'projects', M.slugOf(root), 'memory')
    mkdirSync(mdir, { recursive: true })
    writeFileSync(join(mdir, 'no-claude-in-ui-copy.md'), MEM)
    writeFileSync(join(mdir, 'unlisted.md'), MEM.replace('no-claude-in-ui-copy', 'unlisted'))
    writeFileSync(join(mdir, 'MEMORY.md'), INDEX)
    writeFileSync(join(config, 'CLAUDE.md'), CLAUDE)
    process.env.CLAUDE_CONFIG_DIR = config
    const handlers = new Map<string, (b: unknown) => Promise<any>>()
    // @ts-expect-error plain JavaScript, as a tile's backend is
    const { default: start } = await import('../tiles/memory/backend.mjs')
    start({ handle: (op: string, fn: (b: unknown) => Promise<any>) => handlers.set(op, fn), sessions: () => [{ id: 's1', name: 'app', folder: root, root, status: 'idle' }] })
    const call = (op: string, b: Record<string, unknown> = {}) => handlers.get(op)!({ session: 's1', ...b })

    let l = await call('list')
    expect(l.project.memories.map((x: { file: string }) => x.file).sort()).toEqual(['no-claude-in-ui-copy.md', 'unlisted.md'])
    expect(l.project.orphans).toEqual([{ file: 'dev-mode.md', title: 'Dev mode' }])
    expect(l.project.memories.find((x: { file: string }) => x.file === 'unlisted.md').indexed).toBe(false)
    await expect(call('list', { session: 'nobody' })).rejects.toThrow(/no such session/)
    await expect(call('save', { file: '../../CLAUDE.md', hash: 'x' })).rejects.toThrow(/not a memory file/)

    const mem = () => l.project.memories.find((x: { file: string }) => x.file === 'no-claude-in-ui-copy.md')
    await expect(call('save', { file: 'no-claude-in-ui-copy.md', hash: 'stale', body: 'x' })).rejects.toThrow(/changed since/)
    await call('save', { file: 'no-claude-in-ui-copy.md', hash: mem().hash, description: 'D', type: 'user', body: 'Edited.', title: 'T', hook: 'H' })
    await call('pin', { file: 'no-claude-in-ui-copy.md', on: true })
    l = await call('list')
    expect(mem()).toMatchObject({ description: 'D', type: 'user', body: 'Edited.', title: 'T', hook: 'H', pinned: true, pinStale: false })
    expect(readFileSync(join(mdir, 'MEMORY.md'), 'utf8')).toMatch(/^- \*\*Pinned:\*\* \[T\]\(no-claude-in-ui-copy\.md\) — H\n {2}Edited\./)

    const promoted = await call('promote', { file: 'no-claude-in-ui-copy.md', hash: mem().hash })
    expect(existsSync(join(mdir, 'no-claude-in-ui-copy.md'))).toBe(false)
    expect(readFileSync(join(mdir, 'MEMORY.md'), 'utf8')).not.toContain('no-claude-in-ui-copy')
    expect(readFileSync(join(config, 'CLAUDE.md'), 'utf8')).toContain('### T\n<!-- memory ')
    expect(readdirSync(join(config, 'memory-trash')).some((n) => n.startsWith('CLAUDE.md.'))).toBe(true)

    // Undo a promotion: the file and its entry back, CLAUDE.md as it was.
    await call('undo', { undo: promoted.undo })
    expect(existsSync(join(mdir, 'no-claude-in-ui-copy.md'))).toBe(true)
    expect(readFileSync(join(config, 'CLAUDE.md'), 'utf8').trimEnd()).toBe(CLAUDE.trimEnd())

    l = await call('list')
    await call('promote', { file: 'no-claude-in-ui-copy.md', hash: mem().hash })
    l = await call('list')
    const g = l.global.sections.find((s: { promoted: unknown }) => s.promoted)
    const back = await call('demote', { key: g.key, hash: g.hash })
    expect(back.file).toBe('no-claude-in-ui-copy.md')
    l = await call('list')
    expect(mem()).toMatchObject({ body: 'Edited.', type: 'user', indexed: true })
    expect(l.global.sections.some((s: { promoted: unknown }) => s.promoted)).toBe(false)

    const del = await call('delete', { file: 'no-claude-in-ui-copy.md', hash: mem().hash })
    expect(existsSync(join(mdir, 'no-claude-in-ui-copy.md'))).toBe(false)
    await call('undo', { undo: del.undo })
    expect(existsSync(join(mdir, 'no-claude-in-ui-copy.md'))).toBe(true)

    const style = l.global.sections.find((s: { key: string }) => s.key === '2:Style')
    const gd = await call('deleteglobal', { key: style.key, hash: style.hash })
    expect(readFileSync(join(config, 'CLAUDE.md'), 'utf8')).not.toContain('## Style')
    await call('undo', { undo: gd.undo })
    expect(readFileSync(join(config, 'CLAUDE.md'), 'utf8')).toContain('## Style\n\nShort.')
    delete process.env.CLAUDE_CONFIG_DIR
  })
})
