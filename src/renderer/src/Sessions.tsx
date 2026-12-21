// The launcher (the empty center: start a session) and the focus pane (the focused session's
// terminal). The session column is SessionColumn.tsx.

import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type React from 'react'
import { MODELS, PERMISSION_MODES } from '@shared/models'
import { CLIS, CODEX_MODELS, CODEX_MODES, isRemoteLocal, LOCAL_DEFAULT_MODEL, LOCAL_MODELS, onCodex, PI_DEFAULT_MODEL, PI_MODELS, promptWithFiles, strataFallback, type CliKind } from '@shared/cli'
import { projectName, type LaunchPrefill, type SessionView } from '@shared/sessions'
import type { Usage } from '@shared/usage'
import { fit, focusTerminal, mount, unmount } from './terminals'
import { SessionUsage } from './UsageMeter'
import { Mascot } from './Mascot'
import { KnotCanvas } from './Knot'
import { dropEffectFor, hasFiles, useFileDrop } from './drop'
import { ParkButton } from './SessionColumn'
import { PauseButton, SessionAsks, StopButton } from './Leash'

const base = (p: string): string => p.replace(/\/+$/, '').split('/').pop() || p
const tilde = (p: string): string => p.replace(/^\/Users\/[^/]+/, '~')

/** Each CLI's own default permission mode in the launcher. */
const DEFAULT_MODE: Record<CliKind, string> = { claude: 'auto', codex: '', local: 'workspace', pi: '' }
/** Each CLI's model when the launcher switches to it: '' is its own default; a Local session always names one. */
const DEFAULT_MODEL: Record<CliKind, string> = { claude: '', codex: '', local: LOCAL_DEFAULT_MODEL, pi: PI_DEFAULT_MODEL }

/** A file attached in the launcher: the path main kept (drops.ts), and a small picture if it is one. */
interface Attached {
  path: string
  name: string
  thumb?: string
}

const THUMB_MAX = 8 * 1024 * 1024
/** A data: URL for a picture's chip (the window's CSP takes data: in img, not blob:). */
const thumbOf = (f: File): Promise<string | undefined> =>
  !f.type.startsWith('image/') || f.size > THUMB_MAX
    ? Promise.resolve(undefined)
    : new Promise((done) => {
        const r = new FileReader()
        r.onload = () => done(typeof r.result === 'string' ? r.result : undefined)
        r.onerror = () => done(undefined)
        r.readAsDataURL(f)
      })

/** Recent folders shown as pills: two rows or so at the launcher's width. */
const SHOWN = 12

export function Launcher({ recent, prefill, onStarted }: { recent: string[]; prefill?: LaunchPrefill; onStarted: () => void }) {
  const [cwd, setCwd] = useState(recent[0] ?? '')
  const [worktree, setWorktree] = useState(false)
  /** Whether the chosen folder can have a worktree (a git repo with a commit); null while asking. */
  const [repo, setRepo] = useState<boolean | null>(null)
  const [cli, setCli] = useState<CliKind>('claude')
  /** Codex, and Local which runs on it, are offered only when Codex is installed: asked each time the launcher opens. */
  const [hasCodex, setHasCodex] = useState(false)
  const [hasPi, setHasPi] = useState(false)
  /** Whether the Library drive, which a Local session's model is on, is plugged in. */
  const [hasLibrary, setHasLibrary] = useState(true)
  const [model, setModel] = useState('')
  const [mode, setMode] = useState(DEFAULT_MODE.claude)
  const [name, setName] = useState('')
  const [prompt, setPrompt] = useState('')
  const [files, setFiles] = useState<Attached[]>([])
  const [fileOver, setFileOver] = useState(false)
  const dragDepth = useRef(0)
  const filePicker = useRef<HTMLInputElement>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  /** The worktree's name a tile asked for (workshop.sessions.launch); cleared when the box is unticked. */
  const [branch, setBranch] = useState('')
  const startButton = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    if (!cwd && recent[0]) setCwd(recent[0])
  }, [recent, cwd])

  // Asked again whenever the folder changes; a typed path settles for a moment before it is asked.
  useEffect(() => {
    let live = true
    setRepo(null)
    const t = setTimeout(() => {
      void window.core.canWorktree(cwd).then((ok) => live && setRepo(ok)).catch(() => live && setRepo(false))
    }, 250)
    return () => {
      live = false
      clearTimeout(t)
    }
  }, [cwd])
  /** What Start sends: the switch, unless the folder cannot have a worktree. */
  const ownTree = worktree && repo !== false

  useEffect(() => {
    void window.core.clis().then((c) => { setHasCodex(c.codex); setHasLibrary(c.library); setHasPi(c.pi) }).catch(() => setHasCodex(false))
  }, [])

  const pickCli = (next: CliKind): void => {
    // Asked again on every pick of Local, so a drive plugged in while the launcher is open is seen.
    if (next === 'local' || next === 'pi') void window.core.clis().then((c) => setHasLibrary(c.library)).catch(() => undefined)
    if (next === cli) return
    setCli(next)
    setModel(DEFAULT_MODEL[next])
    setMode(DEFAULT_MODE[next])
    setError('')
  }

  // A tile filled the form in: its folder and worktree, and Start focused for the user to press.
  useEffect(() => {
    if (!prefill) return
    setCwd(prefill.cwd)
    setWorktree(!!prefill.worktree)
    setBranch(prefill.worktree ? (prefill.branch ?? '') : '')
    // The worktree's name is shown as the session's name, which the user can still change.
    if (prefill.worktree && prefill.branch) setName(prefill.branch)
    setError('')
    startButton.current?.focus()
  }, [prefill?.nonce])

  const start = async (): Promise<void> => {
    if (!cwd || busy || noDrive) return
    setBusy(true)
    setError('')
    try {
      const first = promptWithFiles(kind, prompt, files.map((f) => f.path))
      await window.core.newSession({ ...(kind !== 'claude' ? { cli: kind } : {}), cwd, worktree: ownTree, ...(ownTree && branch ? { worktreeName: branch } : {}), model, permissionMode: mode, name, prompt: first })
      setPrompt('')
      setFiles([])
      setName('')
      onStarted()
    } catch (err) {
      setError(String((err as Error).message).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''))
    } finally {
      setBusy(false)
    }
  }
  /** Keeps each file (main/drops.ts: a Finder file's own path, else a copy) and adds it once. */
  const attach = async (list: File[]): Promise<void> => {
    const added: Attached[] = []
    for (const f of list) {
      try {
        const path = await window.core.keepDrop(f)
        added.push({ path, name: base(path), thumb: await thumbOf(f) })
      } catch (err) {
        console.warn('[launcher] not attachable:', f.name, String(err))
      }
    }
    if (added.length) setFiles((was) => [...was, ...added.filter((a) => !was.some((w) => w.path === a.path))])
  }
  const dropHandlers = {
    onDragEnter: (e: React.DragEvent<HTMLElement>) => {
      if (!hasFiles(e.dataTransfer)) return
      e.preventDefault()
      dragDepth.current += 1
      setFileOver(true)
    },
    onDragOver: (e: React.DragEvent<HTMLElement>) => {
      if (!hasFiles(e.dataTransfer)) return
      e.preventDefault()
      e.dataTransfer.dropEffect = dropEffectFor(e.dataTransfer)
    },
    onDragLeave: (e: React.DragEvent<HTMLElement>) => {
      if (!hasFiles(e.dataTransfer)) return
      dragDepth.current = Math.max(0, dragDepth.current - 1)
      if (dragDepth.current === 0) setFileOver(false)
    },
    onDrop: (e: React.DragEvent<HTMLElement>) => {
      dragDepth.current = 0
      setFileOver(false)
      if (!hasFiles(e.dataTransfer)) return
      e.preventDefault()
      e.stopPropagation()
      // The DataTransfer is readable only during the event: take the File objects now.
      void attach(Array.from(e.dataTransfer.files))
    }
  }
  const choose = (): void => void window.core.pickFolder(cwd).then((p) => p && setCwd(p))
  const create = (): void =>
    void window.core
      .newProject(recent[0])
      .then((p) => p && setCwd(p))
      .catch((e: unknown) => setError(e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(e)))
  // The recent folders as cards, the chosen one first if it is not among them.
  const cards = cwd && !recent.slice(0, SHOWN).includes(cwd) ? [cwd, ...recent.slice(0, SHOWN - 1)] : recent.slice(0, SHOWN)
  /** What Start runs: the choice, unless Codex (which Local runs on too) is not installed. */
  const kind: CliKind = cli === 'pi' ? (hasPi ? 'pi' : 'claude') : hasCodex ? cli : 'claude'
  // A model on another computer needs no drive (shared/cli.ts REMOTE_OLLAMA).
  const noDrive = (kind === 'local' && !hasLibrary && !isRemoteLocal(model)) || (kind === 'pi' && !hasLibrary)
  const models = kind === 'pi' ? PI_MODELS : kind === 'local' ? LOCAL_MODELS : kind === 'codex' ? CODEX_MODELS : MODELS
  // Pi has no permission modes: it never asks.
  const modes = kind === 'pi' ? [] : onCodex(kind) ? CODEX_MODES : PERMISSION_MODES
  const picked = models.find((m) => m.id === model)
  const perm = modes.find((m) => m.id === mode)
  const fallback = kind === 'local' ? strataFallback(model, error) : null

  return (
    <section className="launcher launch">
      <div className="launch-hero">
        <KnotCanvas mode="rest" size={112} className="launch-knot" />
        <h1>What are you working on?</h1>
      </div>

      <div className="launch-section launch-where-to">
        <div className="launch-folders">
          <button className="launch-folder open" onClick={create} title="Name a new folder and start there">
            New Project
          </button>
          <button className="launch-folder open" onClick={choose} title="Choose a folder in the Finder">
            Open Folder
          </button>
          {cards.map((r) => (
            <button key={r} className={`launch-folder${r === cwd ? ' on' : ''}`} onClick={() => setCwd(r)} title={r}>
              {base(r)}
              {/* Two recent folders with one name: the parent tells them apart. */}
              {cards.some((o) => o !== r && base(o) === base(r)) && (
                <span>{tilde(r.replace(/\/[^/]*\/?$/, '')) || '/'}</span>
              )}
            </button>
          ))}
        </div>
      </div>

      {(hasCodex || hasPi) && (
        <div className="launch-agent" role="radiogroup" aria-label="What the session runs">
          {CLIS.filter((c) => (c.id === 'pi' ? hasPi : c.id === 'claude' || hasCodex)).map((c) => (
            <button key={c.id} role="radio" aria-checked={c.id === kind} title={c.hint} className={`launch-agent-side${c.id === kind ? ' on' : ''}`} onClick={() => pickCli(c.id)}>
              {c.label}
            </button>
          ))}
        </div>
      )}
      {noDrive && <p className="launch-hint launch-drive">{kind === 'pi' ? 'Plug in the Library drive to start a Pi session: Muse, the model it runs on, is on it.' : 'Plug in the Library drive to start a Local session: its models and its offline library are on it.'}</p>}

      <label className={`launch-switch launch-tree${repo === false ? ' off' : ''}`}>
        <input
          type="checkbox"
          role="switch"
          checked={ownTree}
          disabled={repo === false}
          onChange={(e) => { setWorktree(e.target.checked); if (!e.target.checked) setBranch('') }}
        />
        <span className="track" aria-hidden="true" />
        <span>
          <b>Its own worktree</b>
          <span>{repo === false ? 'Not a git repository with a commit, so it works in the folder itself' : 'A new branch in its own folder, so it can’t trip over other sessions'}</span>
        </span>
      </label>

      <div className={`launch-compose${fileOver ? ' file-over' : ''}`} {...dropHandlers}>
        <textarea
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          onPaste={(e) => {
            // A picture on the clipboard (a screenshot) is attached, not pasted as text.
            const pasted = Array.from(e.clipboardData.files)
            if (!pasted.length) return
            e.preventDefault()
            void attach(pasted)
          }}
          rows={4}
          autoFocus
          placeholder="Describe the task, or leave this empty and start talking once the session opens. Drop pictures or files here to attach them."
          onKeyDown={(e) => {
            if (e.key === 'Enter' && e.metaKey) void start()
          }}
        />
        {files.length > 0 && (
          <ul className="launch-files" aria-label="Attached files">
            {files.map((f) => (
              <li key={f.path} title={f.path}>
                {f.thumb ? <img src={f.thumb} alt="" /> : <span className="launch-file-icon" aria-hidden="true">▤</span>}
                <span className="launch-file-name">{f.name}</span>
                <button aria-label={`Remove ${f.name}`} onClick={() => setFiles((was) => was.filter((w) => w.path !== f.path))}>
                  ×
                </button>
              </li>
            ))}
          </ul>
        )}
        <div className="launch-compose-foot">
          <button className="launch-attach" onClick={() => filePicker.current?.click()} title="Attach files: read in when the session starts">
            + Attach
          </button>
          <input
            ref={filePicker}
            type="file"
            multiple
            hidden
            onChange={(e) => {
              const picked = Array.from(e.target.files ?? [])
              e.target.value = ''
              void attach(picked)
            }}
          />
          <span className="launch-where" title={cwd || undefined}>
            {cwd ? <>in <b>{base(cwd)}</b></> : 'Pick a folder above'}
          </span>
          <button ref={startButton} className="launch-go" disabled={!cwd || busy || noDrive} onClick={() => void start()}>
            {busy ? 'Starting…' : 'Start session'}
            <kbd>⌘↩</kbd>
          </button>
        </div>
      </div>
      {error && <p className="launch-error">{error}</p>}
      {/* Strata refused: the same model in Ollama, if the user says so. Nothing switches by itself. */}
      {fallback && (
        <button className="ghost" onClick={() => { setModel(fallback); setError('') }}>
          Choose {LOCAL_MODELS.find((m) => m.id === fallback)?.label} instead
        </button>
      )}

      <div className="launch-section">
        <h2>Model</h2>
        <div className="launch-pills" role="radiogroup" aria-label="Model">
          {models.map((m) => (
            <button key={m.id} role="radio" aria-checked={m.id === model} className={m.id === model ? 'on' : ''} onClick={() => setModel(m.id)}>
              {m.label}
            </button>
          ))}
        </div>
        {picked && <p className="launch-hint">{picked.hint}</p>}
      </div>

      <div className="launch-section">
        <h2>Permissions</h2>
        <div className="launch-pills" role="radiogroup" aria-label="Permissions">
          {modes.map((m) => (
            <button
              key={m.id}
              role="radio"
              aria-checked={m.id === mode}
              className={`${m.id === mode ? 'on' : ''}${m.risky ? ' risky' : ''}`}
              onClick={() => setMode(m.id)}
            >
              {m.label}
            </button>
          ))}
        </div>
        {perm && <p className={`launch-hint${perm.risky ? ' risky' : ''}`}>{perm.hint}</p>}
        {kind === 'pi' && <p className="launch-hint risky">Pi has no permission prompts: it runs commands and edits files without asking, and workshop cannot pause or stop it. It is confined to this folder and its git repository, reads nothing else of yours, and cannot reach the internet.</p>}
      </div>

      <div className="launch-section launch-extras">
        <label className="launch-name">
          <b>Name</b>
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="optional, e.g. login fix" />
        </label>
      </div>
    </section>
  )
}

/**
 * The focused session: its terminal, under a head with what its tile in the column had (⌘ number,
 * status, name, usage, park), since that tile leaves the column while this is up. A file dropped
 * anywhere on it is pasted into the session, as a terminal does (deck's FocusPane).
 */
export function FocusPane({ session, usage, n }: { session: SessionView; usage: Usage | null; /** Its ⌘ number, if it has one. */ n?: number }) {
  const box = useRef<HTMLDivElement>(null)
  const drop = useFileDrop(session.id)
  useLayoutEffect(() => {
    const host = box.current!
    mount(session.id, host, session.cwd)
    focusTerminal(session.id)
    const ro = new ResizeObserver(() => fit(session.id))
    ro.observe(host)
    return () => {
      ro.disconnect()
      unmount(session.id, host)
    }
  }, [session.id])
  return (
    <section className={`pane focus-pane ${drop.over ? 'file-over' : ''}`} data-session={session.id} {...drop.handlers}>
      <header className={`head${session.worktree ? ' with-tree' : ''}`}>
        {n && <span className="key">⌘{n}</span>}
        <Mascot id={session.id} status={session.status} attention={session.attention} />
        <span className="name" title={session.title ?? undefined}>
          {session.worktree ? projectName(session.cwd) : session.name}
          {session.title && session.title !== session.name && <span className="muted"> · {session.title}</span>}
        </span>
        <SessionUsage id={session.id} usage={usage} />
        <span className="session-folder" title={session.cwd}>
          {tilde(session.cwd)}
        </span>
        {session.cli === 'pi' ? null : onCodex(session.cli) ? <StopButton s={session} /> : <PauseButton s={session} />}
        <ParkButton id={session.id} />
        {session.worktree && (
          <span className="tree-line" title="In a git worktree of its own">
            <span aria-hidden="true">⑂</span> {session.name}
          </span>
        )}
      </header>
      <SessionAsks s={session} where="center" />
      <div className="term-host" ref={box} />
    </section>
  )
}
