// The left column (CLAUDE.md §7): a column of session tiles, each the live conversation, most
// recently active first until the user drags one (⠿ on its head), then in their order, which ⌘1–9
// follow too (shared/sessions.ts shortcutOrder). Every tile is one row of the tile column's height,
// so the two columns line up, as deck's grid does. The focused session's terminal is in the center
// (the only terminal mounted, so the only WebGL context any session holds), and its tile leaves the
// column, as in deck: the center's head carries its ⌘ number, status and park button, and the
// conversation would only repeat the terminal beside it. A + for a new session, then the parked
// sessions as a card at the foot. deck's grid tile (components/Tile.tsx) without slots. A session's
// subagents and helper sessions are one pack tile under it (PackTile.tsx). The leash (⏸ on the
// head) and a permission prompt answered from the tile are Leash.tsx.

import { Mascot } from './Mascot'
import { useEffect, useState } from 'react'
import { useFileDrop } from './drop'
import { MODELS } from '@shared/models'
import { codexModelLabel, localModelLabel, onCodex, PI_MODELS } from '@shared/cli'
import { columnOrder, shortcutOrder, type SessionView, type SessionsState, projectName } from '@shared/sessions'
import { useReorder } from './reorder'
import type { Usage } from '@shared/usage'
import { ChatView } from './ChatView'
import { Guard } from './Guard'
import { useTranscript } from './transcripts'
import { SessionUsage } from './UsageMeter'
import { PauseButton, SessionAsks, StopButton } from './Leash'
import { useAgents } from './agents-store'
import { PackTile } from './PackTile'

const base = (p: string): string => p.replace(/\/+$/, '').split('/').pop() || p
const tilde = (p: string): string => p.replace(/^\/Users\/[^/]+/, '~')
const modelLabel = (m: string): string => MODELS.find((x) => x.id === m)?.label ?? m

/** A ⌘ key for each of the first nine open sessions: in the order they were started, or the user's. */
function keysOf(state: SessionsState | null, order?: string[]): Map<string, number> {
  return new Map(
    shortcutOrder(state, order)
      .slice(0, 9)
      .map((id, i) => [id, i + 1])
  )
}

export function SessionColumn({
  state,
  usage,
  center,
  order,
  onMove,
  onRecent,
  onNew,
  onPick
}: {
  state: SessionsState | null
  usage: Usage | null
  /** The session whose terminal is in the center now, if any: its tile leaves the column. */
  center: string | null
  /** The order the user dragged the column into, or undefined for most recently active first. */
  order?: string[]
  onMove: (key: string, target: string | null, after: boolean) => void
  /** Back to most recently active first. */
  onRecent: () => void
  onNew: () => void
  onPick: () => void
}) {
  const sessions = state?.sessions ?? []
  const byId = new Map(sessions.map((s) => [s.id, s]))
  const open = columnOrder(state, order).map((id) => byId.get(id)!)
  const parked = sessions.filter((s) => !s.open)
  const keys = keysOf(state, order)
  const drag = useReorder('sessions', onMove)
  const pack = useAgents()
  const bands = new Map(open.filter((s) => s.id !== center).map((s, i) => [s.id, (i % HEADS) + 1]))
  // Tiles hear which colour each session wears (workshop.sessions' `band`), so a Git lane matches its tile.
  const bandKey = [...bands].map(([id, b]) => `${id}:${b}`).join(' ')
  useEffect(() => window.core.setSessionBands(Object.fromEntries(bands)), [bandKey])
  const pick = (s: SessionView): void => {
    onPick()
    void (s.open ? window.core.focusSession(s.id) : window.core.resume(s.id))
  }

  return (
    <aside className="col sessions">
      <div className="session-scroll">
        {open.flatMap((s, i) => {
          // A session's wolfpack right under it, or where it would be while its terminal is in the center.
          const agents = pack.agents.filter((a) => a.parent === s.id)
          // Heads cycle the theme's four colours (--ws-head-1…4) down the tiles shown, so the
          // column is not one wall of text; a pack wears its parent's.
          const band = bands.get(s.id) ?? (i % HEADS) + 1
          return [
            s.id !== center && <SessionTile key={s.id} s={s} n={keys.get(s.id)} band={band} usage={usage} onPick={() => pick(s)} drag={drag} />,
            agents.length > 0 && <PackTile key={`pack:${s.id}`} parent={s} band={band} agents={agents} leash={pack.leash} onPick={() => pick(s)} />
          ]
        })}
        <button className={`tile tile-plus session-plus ${drag.mark(null)}`} title="New session (⌘N)" onClick={onNew} {...drag.target(null)}>
          +
        </button>
        {order && open.length > 1 && (
          <button className="ghost session-recent" title="Stop keeping your order: most recently active first, and ⌘1–9 in the order sessions were started" onClick={onRecent}>
            most recent first
          </button>
        )}
        {parked.length > 0 && <ParkedCard parked={parked} onPick={pick} />}
      </div>
    </aside>
  )
}

/** How many head colours a theme has (ThemeVariant `heads`). */
const HEADS = 4

type Drag = ReturnType<typeof useReorder>

export function ParkButton({ id }: { id: string }) {
  return (
    <button
      className="ghost park"
      title="Close (it keeps running in tmux, and waits under Closed)"
      onClick={(e) => {
        e.stopPropagation()
        void window.core.park(id)
      }}
    >
      ×
    </button>
  )
}

/**
 * A session's tile: its head and the live tail of its conversation. A click opens its terminal in
 * the center, where you type to it. A file dropped on it is pasted into the session, which comes
 * into focus (deck's Tile).
 */
function SessionTile({ s, n, band, usage, onPick, drag }: { s: SessionView; n?: number; band: number; usage: Usage | null; onPick: () => void; drag: Drag }) {
  const t = useTranscript(s.id)
  const title = t?.title ?? s.title
  const drop = useFileDrop(s.id, onPick, drag.target(s.id))
  return (
    <article
      className={`tile session-tile ${s.attention ? 'attention' : ''} ${drag.mark(s.id)} ${drop.over ? 'file-over' : ''}`}
      data-session={s.id}
      data-band={band}
      title={n ? `Open the terminal (⌘${n})` : 'Open the terminal'}
      onClick={() => {
        // Selecting text in the conversation must not swap the session into focus on mouse-up.
        if (window.getSelection()?.toString()) return
        onPick()
      }}
      {...drop.handlers}
    >
      <header className={`head${s.worktree ? ' with-tree' : ''}`}>
        <span {...drag.grip(s.id, s.name)}>⠿</span>
        {n && <span className="key">⌘{n}</span>}
        <Mascot id={s.id} status={s.status} attention={s.attention} />
        {/* A worktree session is named for its worktree: the project leads, as on the others, and the worktree goes on a line of its own below. */}
        <span className="name" title={tilde(s.cwd)}>
          {s.worktree ? projectName(s.cwd) : s.name}
        </span>
        {title && title !== s.name && (
          <span className="subname" title={title}>
            {title}
          </span>
        )}
        {s.cli === 'codex' && (
          <span className="badge" title="A Codex session">
            codex
          </span>
        )}
        {s.cli === 'local' && (
          <span className="badge" title="A Local session: an open model on this Mac, offline">
            local
          </span>
        )}
        {s.cli === 'pi' && (
          <span className="badge" title="A Pi session: an open coding agent on Muse, offline. Workshop shows its terminal only. Pi runs commands without asking, confined to this folder and off the internet">
            pi
          </span>
        )}
        {s.model && (
          <span className="badge" title={`--model ${s.model}`}>
            {s.cli === 'pi' ? (PI_MODELS.find((m) => m.id === s.model)?.label ?? s.model) : s.cli === 'local' ? localModelLabel(s.model) : s.cli === 'codex' ? codexModelLabel(s.model) : modelLabel(s.model)}
          </span>
        )}
        <SessionUsage id={s.id} usage={usage} />
        {s.cli === 'pi' ? null : onCodex(s.cli) ? <StopButton s={s} /> : <PauseButton s={s} />}
        <ParkButton id={s.id} />
        {s.worktree && (
          <span className="tree-line" title="In a git worktree of its own">
            <span aria-hidden="true">⑂</span> {s.name}
          </span>
        )}
      </header>
      <div className="session-body">
        <Guard what="This conversation" reset={t}>
          <ChatView id={s.id} status={s.status} attention={s.attention} />
        </Guard>
        <Guard what="This prompt" reset={s.leash}>
          <SessionAsks s={s} where="tile" />
        </Guard>
      </div>
    </article>
  )
}

/** The Closed card's arm for its End All button (session ids are UUIDs, so this never matches one). */
const ALL = '*'

/** Closed sessions: still running in tmux, or resumable with --resume after a reboot. A click brings one back. */
function ParkedCard({ parked, onPick }: { parked: SessionView[]; onPick: (s: SessionView) => void }) {
  const [arm, setArm] = useState<string | null>(null)
  useEffect(() => {
    if (!arm) return
    const t = window.setTimeout(() => setArm(null), 3000)
    return () => window.clearTimeout(t)
  }, [arm])
  return (
    <section className="parked">
      <header className="head">
        <span className="name">Closed</span>
        <span className="muted">{parked.length}</span>
        <button
          className={`ghost parked-end-all ${arm === ALL ? 'armed' : ''}`}
          title={arm === ALL ? 'Click again to end every closed session for good' : 'End every closed session (their conversations are kept)'}
          onClick={() => {
            if (arm !== ALL) return setArm(ALL)
            setArm(null)
            for (const s of parked) void window.core.kill(s.id)
          }}
        >
          {arm === ALL ? 'end all?' : 'End All'}
        </button>
      </header>
      {parked.map((s) => (
        <div key={s.id} className="session" data-session={s.id} title={`${s.title ? `${s.title}\n` : ''}${tilde(s.cwd)}\nClick to bring it back`} onClick={() => onPick(s)}>
          <Mascot id={s.id} status={s.status} attention={s.attention} />
          <span className="session-text">
            <span className="session-name">{s.name}</span>
            <span className="session-folder">{s.worktree ? <>{projectName(s.cwd)} <span aria-hidden="true">⑂</span></> : base(s.cwd)}</span>
          </span>
          <button
            className={`ghost ${arm === s.id ? 'armed' : ''}`}
            title={arm === s.id ? 'Click again to end it for good' : 'End this session (its conversation is kept)'}
            onClick={(e) => {
              e.stopPropagation()
              if (arm !== s.id) return setArm(s.id)
              setArm(null)
              void window.core.kill(s.id)
            }}
          >
            {arm === s.id ? 'end' : '⌫'}
          </button>
        </div>
      ))}
    </section>
  )
}
