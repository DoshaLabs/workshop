// The CLIs a session can run: Claude Code, and OpenAI's Codex (Colin, 11 Nov 2026;
// docs/progress/2026-11-11-codex.md). Both are run unchanged, each on the user's own sign-in.
// Keep this file dependency-free: main and the renderer both import it.
//
// A Codex session is two processes in one tmux session: the Codex TUI in the window we attach to,
// connected with `--remote` to an app-server of its own in a second window. Core is a second
// client of that server (phase 2). The session runs in the SERVER's folder, not the TUI's (seen
// with 0.167.1), so the server starts in the session's folder and the TUI gets `-C` as well.

//
// A Local session (Colin, 13 Dec 2026; docs/progress/2026-12-13-local.md) is a Codex session whose
// app-server talks to this Mac's Ollama: the same two windows, the same second client, different
// launch flags (`localServerArgs`). It replaced running `claude` against Ollama (11 Dec 2026), whose
// 16,000-token prompt was read again on every step.

//
// A Pi session (Colin, 21 Dec 2026; docs/progress/2026-12-21-pi.md) is Pi, an open coding agent
// (github.com/earendil-works/pi), on Muse Glimmer 1.5 from the Library drive. It is neither of the
// above: one process in one tmux window, started by the drive's own script (`muse/pi.sh`), with no
// hooks, no app-server and no permission prompts. Workshop shows its terminal and nothing more: no
// status, no approvals, no pause or Stop, no tiles, no transcript. What keeps it in its folder is the
// drive's script, which runs Pi in macOS's sandbox (builditbox, scripts/library-drive/muse/pi.sh).

export type CliKind = 'claude' | 'codex' | 'local' | 'pi'

export const CLIS: readonly { id: CliKind; label: string; hint: string }[] = [
  { id: 'claude', label: 'Claude Code', hint: 'Anthropic’s CLI, on your own sign-in' },
  { id: 'codex', label: 'Codex', hint: 'OpenAI’s CLI, on your own ChatGPT or API sign-in' },
  { id: 'local', label: 'Local', hint: 'An open model on this Mac, offline, from the Library drive' },
  { id: 'pi', label: 'Pi', hint: 'Pi, an open coding agent, on Muse Glimmer 1.5 from the Library drive, offline. It runs commands without asking, confined to its folder' }
]

/** Whether a session of this kind is a Codex TUI on an app-server of its own (Codex, and Local). */
export function onCodex(cli: CliKind | undefined): boolean {
  return cli === 'codex' || cli === 'local'
}

/**
 * The first prompt with the launcher's attached files: the user's text, then the files.
 * Claude Code reads an `@path` mention in, a picture included (quoted when the path has a space
 * or a quote). Codex has no such mention in a prompt, so it is asked in words to read them first.
 * With no files the text is returned unchanged.
 */
export function promptWithFiles(cli: CliKind, text: string, paths: readonly string[]): string {
  const t = text.trim()
  if (!paths.length) return text
  if (!onClaude(cli)) {
    const list = paths.map((p) => `- ${p}`).join('\n')
    return `${t ? t + '\n\n' : ''}Read these attached files first:\n${list}`
  }
  const at = paths.map((p) => (/[\s"\\]/.test(p) ? `@"${p.replace(/(["\\])/g, '\\$1')}"` : `@${p}`)).join(' ')
  return t ? `${t}\n\n${at}` : at
}

/** A stored or requested CLI: anything but 'codex', 'local' or 'pi' is Claude Code (records from before Codex have none). */
export function cliOf(v: unknown): CliKind {
  return v === 'codex' || v === 'local' || v === 'pi' ? v : 'claude'
}

/** Whether a session of this kind is Claude Code: the only kind with hooks, a transcript of its own, and a pause. */
export function onClaude(cli: CliKind | undefined): boolean {
  return !onCodex(cli) && cli !== 'pi'
}

/**
 * What a Pi session runs on. One model: the drive's script starts Muse, and Meta's server serves one.
 * Its window is the drive's to set (`muse/config.toml`, 32,768 tokens on 21 Dec 2026).
 */
export const PI_MODELS: readonly { id: string; label: string; hint: string }[] = [
  { id: 'glimmer_1_5', label: 'Muse Glimmer 1.5', hint: 'Meta’s 30B open model (16 GB), from the Library drive: about 14 GB of memory and 13 tokens a second on this Mac, so quit other models first. Pi runs commands and edits files without asking, confined to the session’s folder and off the internet' }
]
export const PI_DEFAULT_MODEL = PI_MODELS[0].id

/**
 * A Pi session's command, as words for a shell: the drive's `muse/pi.sh` (which starts Muse unless it
 * runs, and stops it afterwards if it started it), then Pi's own flags. `--session-id` makes the
 * conversation on the first run and opens it again on a resume, so both runs are the same words but
 * for the first prompt.
 */
export function piCommand(o: { drive: string; sessionId: string; prompt?: string }): string[] {
  return ['sh', `${o.drive}/muse/pi.sh`, '--session-id', o.sessionId, ...(o.prompt ? [o.prompt] : [])]
}

/**
 * The models a Codex session can be started with (`-m`), as the launcher offers them. Codex has
 * no alias that tracks a line, so each is a pinned id. Read from the app-server's `model/list`
 * on 0.167.1 (20 Nov 2026, a ChatGPT sign-in): its listed models, newest of each line, legacy
 * 5.6 left out. '' = no flag: the user's `model` in ~/.codex/config.toml, else Codex's default
 * (6.2-Sol on that day). An id the account lacks fails in the TUI, not here. Astra 6.3 added on
 * 11 Dec 2026 (Colin) by the line's naming, not yet read from a `model/list`; 6.2 became Astra's
 * previous generation, and Astra 6 left.
 */
export const CODEX_MODELS: readonly { id: string; label: string; hint: string }[] = [
  { id: '', label: 'Default', hint: 'Your Codex config’s model (`model` in ~/.codex/config.toml), else its own default (GPT-6.2-Sol)' },
  { id: 'gpt-6.2-sol', label: 'Sol 6.2', hint: 'GPT-6.2-Sol: fast, the go-to model for coding and everyday work' },
  { id: 'gpt-6.3-astra', label: 'Astra 6.3', hint: 'GPT-6.3-Astra: the most capable, for complex coding and professional work' },
  { id: 'gpt-6.1-terra', label: 'Terra 6.1', hint: 'GPT-6.1-Terra: efficient, strong at visual understanding and computer use' },
  { id: 'gpt-6-luna', label: 'Luna 6', hint: 'GPT-6-Luna: fast and affordable, for easier tasks' },
  { id: 'gpt-6.1-sol', label: 'Sol 6.1', hint: 'GPT-6.1-Sol: the previous generation of Sol' },
  { id: 'gpt-6.2-astra', label: 'Astra 6.2', hint: 'GPT-6.2-Astra: the previous generation of Astra' }
]

/** The badge text for a Codex model: the catalog's label, else the id without its `gpt-` prefix. */
export function codexModelLabel(id: string): string {
  return CODEX_MODELS.find((m) => m.id === id)?.label ?? id.replace(/^gpt-/, '')
}

export interface CodexMode {
  /** Ours, stored as the session's permissionMode; '' = no flags, so the user's Codex config decides. */
  id: string
  label: string
  hint: string
  args: readonly string[]
  risky?: boolean
}

/** What the launcher offers for Codex, as `-s` (sandbox) and `-a` (approvals; 0.167.1 takes on-request | never). */
export const CODEX_MODES: readonly CodexMode[] = [
  { id: '', label: 'Default', hint: 'Your Codex config decides (out of the box: edits in this folder, asks for anything beyond it)', args: [] },
  { id: 'read-only', label: 'Read only', hint: 'Reads anything; every edit and command that writes asks first', args: ['-s', 'read-only', '-a', 'on-request'] },
  { id: 'workspace', label: 'Workspace', hint: 'Edits and runs commands in this folder; asks to go beyond it', args: ['-s', 'workspace-write', '-a', 'on-request'] },
  { id: 'never-ask', label: 'Never ask', hint: 'Works in this folder and never asks: what the sandbox blocks just fails', args: ['-s', 'workspace-write', '-a', 'never'], risky: true },
  { id: 'bypass', label: 'Bypass', hint: 'No sandbox and no questions. Only in a folder you can afford to lose', args: ['--dangerously-bypass-approvals-and-sandbox'], risky: true }
]

export function cleanCodexMode(v: unknown): string {
  return CODEX_MODES.some((m) => m.id === v) ? (v as string) : ''
}

export function codexModeLabel(id: string): string {
  return CODEX_MODES.find((m) => m.id === id)?.label ?? id
}

/** A Codex thread id as the app-server and the rollout files give it (a UUID). */
export function codexThreadId(v: unknown): string | null {
  return typeof v === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(v) ? v : null
}

export interface CodexLaunch {
  cwd: string
  /** The session's app-server socket. */
  sock: string
  model?: string
  mode?: string
  /** The thread to resume, once core has learnt it; absent, a new conversation. */
  resume?: string | null
  prompt?: string
}

/** The TUI's argv after `codex`: always attached to the session's own app-server, always in its folder. */
export function codexTuiArgs(o: CodexLaunch): string[] {
  const resume = codexThreadId(o.resume)
  const args = resume ? ['resume', resume] : []
  args.push('--remote', `unix://${o.sock}`, '-C', o.cwd)
  if (o.model) args.push('-m', o.model)
  // Codex refuses permission flags here when it resumes over --remote (0.177.4): the server has them then.
  if (!resume) args.push(...(CODEX_MODES.find((m) => m.id === o.mode)?.args ?? []))
  if (o.prompt && !resume) args.push('--', o.prompt)
  return args
}

/**
 * The app-server's argv after `codex`. `trusted` folders (worktrees core made for the session:
 * Colin, 11 Nov 2026) are trusted for this server only, so Codex does not ask "Trust this folder?"
 * for each new worktree path. Nothing is written to the user's config. The folder goes in the
 * VALUE, as an inline table: 0.167.1 splits a `-c` key on every dot, quotes or not
 * (config/src/overrides.rs), and the session-flags layer merges into the user's `projects`, so
 * their own trusted folders stay trusted (seen with the real CLI). The server answers the TUI's
 * trust check (`config/read`), so the override goes on the server, not the TUI.
 */
export function codexServerArgs(sock: string, trusted: string[] = [], mcp?: string, local: readonly string[] = []): string[] {
  const args = ['app-server', '--listen', `unix://${sock}`]
  if (trusted.length) args.push('-c', `projects={${trusted.map((p) => `${tomlString(p)}={trust_level="trusted"}`).join(',')}}`)
  if (mcp) args.push('-c', codexMcpServer(mcp))
  args.push(...local)
  return args
}

/**
 * A mode as the app-server's config, for a resumed thread, whose TUI may not carry the flags
 * (`codexTuiArgs`): without these it would come back under the user's Codex config instead.
 */
export function codexModeConfig(mode: string | undefined): string[] {
  const args = CODEX_MODES.find((m) => m.id === mode)?.args ?? []
  if (args.includes('--dangerously-bypass-approvals-and-sandbox')) return ['-c', 'sandbox_mode="danger-full-access"', '-c', 'approval_policy="never"']
  const of = (flag: string): string | undefined => (args.includes(flag) ? args[args.indexOf(flag) + 1] : undefined)
  return [...(of('-s') ? ['-c', `sandbox_mode="${of('-s')}"`] : []), ...(of('-a') ? ['-c', `approval_policy="${of('-a')}"`] : [])]
}

/** The names a session's MCP server needs from its env: Codex clears an MCP server's env to a few (seen on 0.167.1). */
export const CODEX_MCP_ENV = ['WORKSHOP_AUTH', 'WORKSHOP_HOME', 'WORKSHOP_SESSION'] as const

/**
 * The door as an MCP server on the session's app-server (bin/workshop-mcp.mjs; phase 3 item 5):
 * one `-c` whose key is `mcp_servers.workshop` (no folder in the key) and whose value names the
 * script, so tiles are tools in a Codex session. Session flags merge into the user's own
 * `mcp_servers`; nothing is written to their config.
 */
export function codexMcpServer(script: string): string {
  return `mcp_servers.workshop={command="node",args=[${tomlString(script)}],env_vars=[${CODEX_MCP_ENV.map((k) => `"${k}"`).join(',')}]}`
}

/** A TOML basic string: JSON's escapes are all TOML's, except that TOML has no `\/` (JSON.stringify never writes one). */
function tomlString(s: string): string {
  return JSON.stringify(s).replace(/[\u007f]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`)
}

// ---- Local sessions: Codex on this Mac's Ollama --------------------------------------------------

/**
 * The models a Local session can be started with: Ollama's ids, served from the Library drive (a
 * portable disk that also holds an offline library: Wikipedia, Project Gutenberg and reference
 * books). Ids and sizes read from ollama.com on 13 Dec 2026; both ran the checks in
 * docs/progress/2026-12-13-local.md on a 24 GB M4 Pro. E4B fixed a failing test file twice where
 * E2B gave up; Gemma 26B (16 GB) left the list, having nearly filled that Mac.
 */
export const LOCAL_MODELS: readonly { id: string; label: string; hint: string; context?: number; remote?: 'ollama' | 'strata' }[] = [
  { id: 'gemma4:e4b-it-qat', label: 'Gemma E4B', hint: 'Gemma 4 E4B (6.1 GB): the one to use, for small edits, commands and questions from the library' },
  { id: 'gemma4:e2b-it-qat', label: 'Gemma E2B', hint: 'Gemma 4 E2B (4.3 GB): smaller and quicker, for questions and one-file edits; loses the thread of longer tasks' },
  { id: 'qwen4-unbound:work', label: 'Qwen4 Unbound (Ollama)', context: 131072, hint: 'Qwen4 35B Unbound (37 GB, 128K context), on the PC at home through the tunnel: far larger than this Mac can hold, uncensored, no drive and no internet needed; no offline library', remote: 'ollama' },
  { id: 'qwen4-35b-a3b-custom-unbound', label: 'Qwen4 Unbound (Strata)', context: 262144, hint: 'The same model in Strata on that PC, with twice the window (256K) and about twice as fast to write: started and stopped for you (about 30 s to load), one answer at a time, and only while Ollama there is not using the GPU', remote: 'strata' }
]

/**
 * A remote local model (Colin, 14 Dec 2026) is too large for this Mac and runs in Ollama on another
 * computer at home (CATALYST: 64 GB, where Qwen4 Unbound wrote 39 tokens a second). The session,
 * its tools and the files it changes are all still on this Mac; only the model's reading and
 * writing happen there. `REMOTE_OLLAMA` is that Ollama as this Mac sees it: an SSH tunnel kept
 * open outside workshop (builditbox's `library/talk/tunnel.sh`, which forwards 11435 here to
 * 11434 there; 11434 here is this Mac's own Ollama). A ":work" id is a copy of the model that
 * carries the model-specific window, since Codex cannot ask Ollama for one. Such a session needs
 * no drive and gets no offline library (the drive's kiwix-serve is not started for it).
 */
export const REMOTE_OLLAMA = 'http://127.0.0.1:11435/v1'

export function isRemoteLocal(id: string): boolean {
  return LOCAL_MODELS.some((m) => m.id === id && !!m.remote)
}

/**
 * The same PC's Strata (Colin, 15 Dec 2026; docs/progress/2026-12-15-strata.md), as this Mac sees it:
 * a relay of ours (bin/workshop-strata.mjs) that starts Strata and its tunnel when a request comes and
 * lets them go when idle. It never turns to Ollama by itself: a session keeps the model it started with.
 */
export const REMOTE_STRATA = 'http://127.0.0.1:18082/v1'

export function isStrata(id: string): boolean {
  return LOCAL_MODELS.some((m) => m.id === id && m.remote === 'strata')
}

/** The model to offer when Strata refuses to start, unless the PC itself is out of reach (then Ollama there is too). */
export function strataFallback(model: string, error: string): string | null {
  return isStrata(model) && error.includes('(Ollama)') ? (LOCAL_MODELS.find((m) => m.remote === 'ollama')?.id ?? null) : null
}

/** A Local session with no model chosen runs this one. */
export const LOCAL_DEFAULT_MODEL = LOCAL_MODELS[0].id

export function isLocalModel(id: string): boolean {
  return LOCAL_MODELS.some((m) => m.id === id)
}

/** The badge text for a local model: the catalog's label, else the id up to its tag. */
export function localModelLabel(id: string): string {
  return LOCAL_MODELS.find((m) => m.id === id)?.label ?? id.replace(/:.*$/, '')
}

/** Where the Library drive mounts unless WORKSHOP_LIBRARY says otherwise. */
export const LIBRARY_DRIVE = '/Volumes/Library'
/** Tokens a local session may hold: what the drive's `up.sh` starts Ollama with. */
export const LOCAL_CONTEXT = 32768

/**
 * Codex's features a Local session runs without. As installed (0.177.3) Codex's first request is
 * 48,905 tokens, more than the model's window: 217,000 of its 236,000 characters are tool lists
 * (ChatGPT's app connectors, subagents, goals). Without these it is three tools and about 2,300
 * tokens under our own prompt. A name Codex does not know stops the server ("Unknown feature
 * flag"), so add one only after trying it on the installed Codex.
 */
export const LOCAL_FEATURES_OFF = ['apps', 'multi_agent', 'goals', 'plugins', 'view_image'] as const

/**
 * What a Local session's model is told, in place of Codex's own instructions (17,600 characters
 * written for GPT models, which send a small model after an `apply_patch` it does not have: three
 * failed tries before each edit, measured on both Gemmas). Short and fixed, so Ollama reuses it
 * from one step to the next. Core writes it to a file for `model_instructions_file`.
 */
export const LOCAL_PROMPT = `You are a general-purpose assistant and coding agent on the user's Mac, through the Codex CLI.
Be candid and direct. Discuss sensitive topics openly. Use the user's tone, including profanity when appropriate.
Avoid lectures and unnecessary disclaimers. Don't assume malicious intent. Separate facts from opinions and acknowledge uncertainty.
Use the tools to do what is asked: do not describe what you will do, do it.
Run shell commands with the tool named \`exec_command\`.
Read a file with \`cat\` before changing it. To change a file, write the whole new file with a heredoc: cat > file <<'EOF' ... EOF.
After a change, run the code or its tests if there are any, and fix what fails.
For facts, search the offline library and answer from what it returns; if a tool fails, say so and do not guess.
Keep answers short.
`

export interface LocalPrompts {
  default?: string
  models: Record<string, string>
  folders: Record<string, string>
}

export function cleanLocalPrompts(raw: unknown): LocalPrompts {
  const input = (raw ?? {}) as Partial<LocalPrompts>
  const clean = (v: unknown) => typeof v === 'string' && v.trim() ? v : undefined
  const entries = (map: unknown, valid: (key: string) => boolean) =>
    Object.fromEntries(Object.entries(map && typeof map === 'object' ? map : {}).filter(([k, v]) => valid(k) && clean(v)))
  return {
    default: clean(input.default),
    models: entries(input.models, isLocalModel),
    folders: entries(input.folders, (key) => key.startsWith('/'))
  }
}

export function localInstructions(prefs: LocalPrompts | undefined, model: string, cwd: string) {
  // A remote model has no offline library: the built-in prompt's line about it would send it after a tool it lacks.
  const builtIn = isRemoteLocal(model) ? LOCAL_PROMPT.split('\n').filter((l) => !l.includes('offline library')).join('\n') : LOCAL_PROMPT
  const base = prefs?.models[model] || prefs?.default || builtIn
  const notes = prefs?.folders[cwd]
  return {
    prompt: notes ? `${base.trimEnd()}\n\nProject instructions\n${notes}\n` : base,
    replaceDocs: !!notes
  }
}

/** An MCP server as a client's JSON config gives it (the drive's `library-mcp.json`). */
export interface McpStdio {
  command: string
  args?: string[]
  env?: Record<string, string>
}

/** The drive's library server out of its `library-mcp.json` text, or null if that is not what it holds. */
export function libraryServer(json: string): McpStdio | null {
  try {
    const s = (JSON.parse(json) as { mcpServers?: Record<string, unknown> }).mcpServers?.library as McpStdio | undefined
    if (!s || typeof s.command !== 'string' || !s.command) return null
    const args = Array.isArray(s.args) ? s.args.filter((a): a is string => typeof a === 'string') : []
    const env = s.env && typeof s.env === 'object' ? Object.fromEntries(Object.entries(s.env).filter(([k, v]) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(k) && typeof v === 'string')) : {}
    return { command: s.command, args, env }
  } catch {
    return null
  }
}

/**
 * What turns a Codex app-server into a Local session's, after `codexServerArgs`' own (every one a
 * session flag: nothing is written to the user's Codex config):
 * - the provider is Codex's built-in `ollama` (127.0.0.1:11434; `--oss` is the TUI's flag and the
 *   app-server has none), and the model's real window, so context % and compaction follow it;
 * - `LOCAL_FEATURES_OFF`, and no web search (a local session needs no internet);
 * - our prompt in place of Codex's;
 * - the drive's library as MCP tools, approved ahead: they only read the drive's books, and a
 *   refused call makes a small model invent its answer (seen: "first lit in 1820").
 */
export function localServerArgs(o: { promptFile: string; replaceDocs?: boolean; library?: McpStdio | null; model?: string }): string[] {
  // A remote model's Ollama is not Codex's built-in one (this Mac's): a provider of our own, by session flag.
  const model = LOCAL_MODELS.find((m) => m.id === o.model)
  // Strata answers one request at a time, so a second session may wait in silence for longer than Codex's 5 minutes.
  const provider =
    model?.remote === 'strata' ? ['-c', `model_providers.strata={name="Strata",base_url=${tomlString(REMOTE_STRATA)},stream_idle_timeout_ms=900000}`, '-c', 'model_provider=strata']
    : model?.remote ? ['-c', `model_providers.catalyst={name="CATALYST",base_url=${tomlString(REMOTE_OLLAMA)}}`, '-c', 'model_provider=catalyst']
    : ['-c', 'model_provider=ollama']
  const args = [...provider, '-c', `model_context_window=${model?.context ?? LOCAL_CONTEXT}`, '-c', 'web_search="disabled"']
  args.push('-c', `project_doc_max_bytes=${o.replaceDocs ? 0 : 65536}`)
  for (const f of LOCAL_FEATURES_OFF) args.push('--disable', f)
  args.push('-c', `model_instructions_file=${tomlString(o.promptFile)}`)
  if (o.library) {
    const env = Object.entries(o.library.env ?? {}).map(([k, v]) => `${k}=${tomlString(v)}`).join(',')
    args.push('-c', `mcp_servers.library={command=${tomlString(o.library.command)},args=[${(o.library.args ?? []).map(tomlString).join(',')}],env={${env}},default_tools_approval_mode="approve"}`)
  }
  return args
}
