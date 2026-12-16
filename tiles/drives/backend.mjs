// The Drives tile's backend (the trusted tier: only tiles that ship with workshop may have one). It
// runs macOS's own diskutil, lsof, ps and tmutil, with fixed arguments: the page only ever names a drive
// this program listed. The rules are in lib/drives.mjs.

import { spawn } from 'node:child_process'
import { createDrives } from './lib/drives.mjs'

/** Runs a program to its end. A timeout ends it and counts as a failure (code -1). */
export function run(program, args, { input, timeout = 30000 } = {}) {
  return new Promise((resolve) => {
    const p = spawn(program, args, { cwd: '/', stdio: ['pipe', 'pipe', 'pipe'], env: { PATH: '/usr/bin:/bin:/usr/sbin:/sbin', LANG: 'en_US.UTF-8' } })
    let out = '', err = '', code = -1
    const timer = setTimeout(() => p.kill(), timeout)
    p.stdout.setEncoding('utf8').on('data', (d) => (out += d))
    p.stderr.setEncoding('utf8').on('data', (d) => (err += d))
    p.on('error', (e) => { clearTimeout(timer); resolve({ code: -1, out, err: e.message }) })
    p.on('close', (c) => { clearTimeout(timer); code = c ?? -1; resolve({ code, out, err }) })
    p.stdin.on('error', () => {})
    p.stdin.end(input ?? '')
  })
}

export const kill = (pid) => {
  try { process.kill(pid, 'SIGTERM') } catch { /* gone already, or not ours: the check after it says which */ }
}

export default function ({ handle }) {
  // The tile's own folder may be on a drive one day, and a working directory holds a drive open.
  process.chdir('/')
  const drives = createDrives({ run, kill })
  handle('list', () => drives.list())
  handle('eject', (body) => {
    if (typeof body?.key !== 'string') throw new Error('which drive?')
    return drives.eject(body.key)
  })
}
