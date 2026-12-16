// Ending a Codex session ends its server too, even one that ignores the hang-up (real tmux, private socket).
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { endSession, shq, SERVER_WINDOW, Tmux } from '../src/main/tmux'

const hasTmux = (() => {
  try {
    return !!execFileSync('tmux', ['-V'])
  } catch {
    return false
  }
})()
const alive = (pid: number): boolean => {
  try {
    return process.kill(pid, 0)
  } catch {
    return false
  }
}
async function until(ok: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 100; i++) {
    if (ok()) return
    await new Promise((r) => setTimeout(r, 50))
  }
  throw new Error(`never: ${what}`)
}

describe.skipIf(!hasTmux)('ending a session', () => {
  let dir: string
  let tmux: Tmux
  beforeEach(() => {
    dir = mkdtempSync('/tmp/ws-end-') // short: a socket path
    tmux = new Tmux('end', '/dev/null', { ...process.env, TMUX: undefined, TMUX_TMPDIR: dir })
  })
  afterEach(async () => {
    await tmux.killServer()
    rmSync(dir, { recursive: true, force: true })
  })
  /** A server with a child; `trap` makes both ignore the hang-up, as Codex does while a model answers. */
  const start = async (tui: string, trap: boolean): Promise<number[]> => {
    const file = join(dir, 'pids')
    await tmux.newSession({ name: 'ws-a', cwd: dir, command: tui, cols: 80, rows: 24 })
    const body = `${trap ? "trap '' HUP; " : ''}sleep 300 & echo $$ $! > ${file}.new; mv ${file}.new ${file}; wait`
    await tmux.newWindow({ session: 'ws-a', name: SERVER_WINDOW, cwd: dir, command: `exec sh -c ${shq(body)}` })
    const read = (): number[] => {
      try {
        return readFileSync(file, 'utf8').trim().split(' ').map(Number)
      } catch {
        return []
      }
    }
    await until(() => read().length === 2, 'the server started')
    return read()
  }

  it.each([true, false])('from the window (server ignores the hang-up: %s)', async (trap) => {
    const pids = await start('sleep 300', trap)
    await tmux.killSession('ws-a')
    await until(() => !pids.some(alive), 'server and child gone')
    expect(await tmux.hasSession('ws-a')).toBe(false)
  })

  it('from its own terminal, when Codex is quit', async () => {
    const pids = await start(`while [ ! -f ${join(dir, 'quit')} ]; do sleep 0.1; done; sh -c ${shq(endSession('ws-a'))}`, true)
    execFileSync('touch', [join(dir, 'quit')])
    await until(() => !pids.some(alive), 'server and child gone')
    for (let i = 0; i < 40 && (await tmux.hasSession('ws-a')); i++) await new Promise((r) => setTimeout(r, 50))
    expect(await tmux.hasSession('ws-a')).toBe(false)
  })

  it('leaves the other sessions alone, and ends one with no server', async () => {
    const pids = await start('sleep 300', true)
    await tmux.newSession({ name: 'ws-b', cwd: dir, command: 'sleep 300', cols: 80, rows: 24 })
    await tmux.killSession('ws-b')
    expect([await tmux.hasSession('ws-a'), await tmux.hasSession('ws-b')]).toEqual([true, false])
    expect(pids.every(alive)).toBe(true)
    await tmux.killSession('ws-a')
  })
})
