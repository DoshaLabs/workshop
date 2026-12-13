// Local sessions (shared/cli.ts; docs/progress/2026-12-13-local.md): open models on this Mac
// through Codex's app-server and Ollama. The flags are the ones measured on codex-cli 0.177.3.
import { describe, expect, it } from 'vitest'
import { CLIS, cliOf, codexServerArgs, codexTuiArgs, isLocalModel, libraryServer, LOCAL_CONTEXT, LOCAL_DEFAULT_MODEL, LOCAL_FEATURES_OFF, LOCAL_MODELS, LOCAL_PROMPT, localModelLabel, localServerArgs, onCodex, promptWithFiles } from '@shared/cli'
import { cleanModel, MODELS } from '@shared/models'
import { BRIEF_MAX, doorTools, tileTool, type DoorTile } from '@shared/door-tools'

const DRIVE_JSON = JSON.stringify({ mcpServers: { library: { command: '/usr/bin/python3', args: ['/Volumes/Library/tools/library_mcp.py'], env: { LIBRARY_KIWIX: 'http://127.0.0.1:8090' } } } })

describe('the Local kind', () => {
  it('is a third CLI that runs on Codex', () => {
    expect(CLIS.map((c) => c.id)).toEqual(['claude', 'codex', 'local'])
    expect(cliOf('local')).toBe('local')
    expect(cliOf('ollama')).toBe('claude')
    expect([onCodex('claude'), onCodex(undefined), onCodex('codex'), onCodex('local')]).toEqual([false, false, true, true])
  })

  it('asks for attached files in words, as Codex does', () => {
    expect(promptWithFiles('local', 'look', ['/a b.png'])).toBe('look\n\nRead these attached files first:\n- /a b.png')
  })

  it('has its own models, none of them in the Claude chooser, the default first', () => {
    expect(LOCAL_DEFAULT_MODEL).toBe('gemma4:e4b-it-qat')
    for (const m of LOCAL_MODELS) {
      expect(cleanModel(m.id)).toBe(m.id)
      expect(isLocalModel(m.id)).toBe(true)
      expect(MODELS.some((c) => c.id === m.id)).toBe(false)
    }
    expect(LOCAL_MODELS.some((m) => m.id.includes('26b'))).toBe(false)
    expect(isLocalModel('opus')).toBe(false)
    expect(localModelLabel('gemma4:e2b-it-qat')).toBe('Gemma E2B')
    expect(localModelLabel('qwen3.5:9b')).toBe('qwen3.5')
  })
})

describe('a Local session’s app-server', () => {
  const args = localServerArgs({ promptFile: '/p/codex/local-prompt.md', library: libraryServer(DRIVE_JSON) })
  const values = (flag: string): string[] => args.flatMap((a, i) => (args[i - 1] === flag ? [a] : []))

  it('talks to this Mac’s Ollama with the model’s real window and no web search', () => {
    expect(values('-c')).toContain('model_provider=ollama')
    expect(values('-c')).toContain(`model_context_window=${LOCAL_CONTEXT}`)
    expect(values('-c')).toContain('web_search="disabled"')
    for (const a of args) expect(a).not.toMatch(/openai\.com|anthropic\.com/)
  })

  it('runs without the features whose tool lists overflow a local model', () => {
    expect(values('--disable')).toEqual([...LOCAL_FEATURES_OFF])
    expect(values('--disable')).toEqual(expect.arrayContaining(['apps', 'multi_agent', 'goals']))
  })

  it('gets our short prompt in place of Codex’s', () => {
    expect(values('-c')).toContain('model_instructions_file="/p/codex/local-prompt.md"')
    expect(LOCAL_PROMPT.length).toBeLessThan(900)
    expect(LOCAL_PROMPT).not.toMatch(/apply_patch/)
  })

  it('has the drive’s library as tools, approved ahead', () => {
    expect(values('-c')).toContain('mcp_servers.library={command="/usr/bin/python3",args=["/Volumes/Library/tools/library_mcp.py"],env={LIBRARY_KIWIX="http://127.0.0.1:8090"},default_tools_approval_mode="approve"}')
  })

  it('has no library when the drive’s file is missing or is not one', () => {
    expect(libraryServer('{}')).toBeNull()
    expect(libraryServer('not json')).toBeNull()
    expect(libraryServer(JSON.stringify({ mcpServers: { library: { args: [] } } }))).toBeNull()
    expect(localServerArgs({ promptFile: '/p' }).some((a) => a.startsWith('mcp_servers.'))).toBe(false)
  })

  it('goes after the server’s own flags, and a plain Codex session gets none of it', () => {
    expect(codexServerArgs('/s.sock', [], undefined, args)).toEqual(['app-server', '--listen', 'unix:///s.sock', ...args])
    expect(codexServerArgs('/s.sock')).toEqual(['app-server', '--listen', 'unix:///s.sock'])
  })

  it('leaves the TUI as Codex’s, with the local model named', () => {
    expect(codexTuiArgs({ cwd: '/w', sock: '/s.sock', model: 'gemma4:e4b-it-qat', mode: 'workspace' })).toEqual(['--remote', 'unix:///s.sock', '-C', '/w', '-m', 'gemma4:e4b-it-qat', '-s', 'workspace-write', '-a', 'on-request'])
  })
})

describe('tiles in a Local session', () => {
  const tile: DoorTile = { id: 'reminders', name: 'Reminders', hint: 'To-dos by project', ops: ['add', 'list'], skills: [{ name: 'reminders', description: 'Write reminders. ' + 'x'.repeat(900), body: 'A long body. '.repeat(200) }] }

  it('are tools with each skill’s summary, not its body', () => {
    const full = tileTool(tile)!
    const brief = tileTool(tile, { brief: true })!
    expect(brief.name).toBe(full.name)
    expect(brief.inputSchema).toEqual(full.inputSchema)
    expect(brief.tile).toBe('reminders')
    expect(brief.description).toContain('"add", "list"')
    expect(brief.description).not.toContain('A long body')
    expect(brief.description.length).toBeLessThan(BRIEF_MAX + 300)
    expect(full.description.length).toBeGreaterThan(brief.description.length)
  })

  it('keep the same names and `doc`', () => {
    expect(doorTools([tile], { brief: true }).map((t) => t.name)).toEqual(doorTools([tile]).map((t) => t.name))
  })
})
