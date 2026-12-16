// The Drives tile as it ships: what it lists, what it may stop, and that it never forces an eject.
// The Mac is a stand-in: no drive is touched. tiles/drives/lib/drives.mjs, dist/model.js.

import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { checkManifest } from '@shared/manifest'
// @ts-expect-error plain JavaScript, no types
import { createDrives, drivesIn, known, nameOf } from '../tiles/drives/lib/drives.mjs'
// @ts-expect-error plain JavaScript, no types
import { row, size, words } from '../tiles/drives/dist/model.js'

const LIST = {
  WholeDisks: ['disk10', 'disk21'],
  AllDisksAndPartitions: [
    { DeviceIdentifier: 'disk10', Size: 4000753467904, Partitions: [
      { DeviceIdentifier: 'disk10s1', VolumeName: 'EFI', DiskUUID: 'A' },
      { DeviceIdentifier: 'disk10s2', DiskUUID: 'B' },
      { DeviceIdentifier: 'disk10s3', VolumeName: 'Library', MountPoint: '/Volumes/Library', DiskUUID: 'C' }] },
    { DeviceIdentifier: 'disk21', APFSPhysicalStores: [{ DeviceIdentifier: 'disk10s2' }], APFSVolumes: [
      { VolumeName: 'Photos', MountPoint: '/Volumes/Photos' }, { VolumeName: 'Locked' }] },
    { DeviceIdentifier: 'disk30', APFSPhysicalStores: [{ DeviceIdentifier: 'disk29s1' }], APFSVolumes: [{ VolumeName: 'Other', MountPoint: '/Volumes/Other' }] }
  ]
}
const KEY = drivesIn(LIST, ['disk10'])[0].key
const KIWIX = '/Volumes/Library/bin/macos-arm64/kiwix-serve --port 8090 /Volumes/Library/zim/a.zim'

/** A Mac with one drive and these processes holding it. `stubborn` ones ignore SIGTERM. */
function mac(procs: Record<number, { short: string; command: string; ppid?: number; holds?: boolean; stubborn?: boolean }>, o: { eject?: { code: number; out: string }; tm?: string } = {}) {
  const ran: string[] = [], killed: number[] = []
  let plugged = true
  const run = async (program: string, args: string[], opt: { input?: string } = {}) => {
    const line = [program.split('/').at(-1), ...args].join(' ')
    const ok = (out: string) => ({ code: 0, out, err: '' })
    if (line.startsWith('plutil')) return ok(opt.input!)
    ran.push(line)
    if (line.startsWith('diskutil list')) return ok(JSON.stringify(!plugged ? { WholeDisks: [], AllDisksAndPartitions: [] } : line.endsWith('physical') ? { WholeDisks: ['disk10'] } : LIST))
    if (line.startsWith('lsof')) return { code: 1, out: Object.entries(procs).filter(([, p]) => p.holds !== false).map(([pid, p]) => `p${pid}\nc${p.short}\nf3\n`).join(''), err: '' }
    if (line.startsWith('ps')) return ok(Object.entries(procs).map(([pid, p]) => ` ${pid} ${p.ppid ?? 1} ${p.command}`).join('\n'))
    if (line.startsWith('tmutil')) return ok(o.tm ?? 'Running = 0;')
    if (line.startsWith('diskutil eject')) {
      if (!o.eject) plugged = false
      return { code: 0, out: '', err: '', ...o.eject }
    }
    return ok('')
  }
  const kill = (pid: number) => {
    killed.push(pid)
    if (procs[pid]?.stubborn) return
    for (const [k, p] of Object.entries(procs)) if (Number(k) === pid || p.ppid === pid) delete procs[Number(k)]
  }
  return { ran, killed, drives: createDrives({ run, kill, sleep: async () => {} }) }
}

describe('drives', () => {
  it('has a manifest workshop loads, and answers every op it declares', async () => {
    const raw = JSON.parse(readFileSync('tiles/drives/tile.json', 'utf8'))
    expect(checkManifest(raw, { builtin: true })).toMatchObject({ ok: true })
    // @ts-expect-error plain JavaScript, no types
    const backend = (await import('../tiles/drives/backend.mjs')).default
    const ops: string[] = []
    const chdir = process.chdir
    process.chdir = () => {}
    try { backend({ handle: (op: string) => ops.push(op) }) } finally { process.chdir = chdir }
    expect(ops.sort()).toEqual([...raw.backend.ops].sort())
  })

  it('lists a drive with every volume mounted from it, APFS ones too, and no other drive’s', () => {
    expect(drivesIn(LIST, ['disk10'])).toMatchObject([{ disk: 'disk10', volumes: [{ name: 'Library' }, { name: 'Photos' }] }])
    expect(drivesIn(LIST, [])).toEqual([])
  })

  it('ejects an unused drive, without force', async () => {
    const m = mac({})
    expect(await m.drives.eject(KEY)).toEqual({ ok: true, volumes: ['Library', 'Photos'] })
    expect(m.ran).toContain('diskutil eject disk10')
    expect(m.ran.join('\n')).not.toMatch(/force/i)
    expect(m.killed).toEqual([])
  })

  it('stops the programs it knows first; for a loaded model that is the server', async () => {
    const m = mac({
      5: { short: 'kiwix-ser', command: KIWIX },
      6: { short: 'ollama', command: 'ollama serve', holds: false },
      7: { short: 'ollama', command: '/opt/homebrew/bin/ollama runner --model /Volumes/Library/models/x', ppid: 6 }
    })
    expect((await m.drives.list()).drives[0]).toMatchObject({ stops: ['Library books', 'Local models'], others: [] })
    expect((await m.drives.eject(KEY)).ok).toBe(true)
    expect(m.killed).toEqual([5, 6])
  })

  it('stops nothing and ejects nothing while a program it does not know is using the drive', async () => {
    const m = mac({ 5: { short: 'kiwix-ser', command: KIWIX }, 8: { short: 'rsync', command: 'rsync -a /x /Volumes/Photos' } })
    expect(await m.drives.eject(KEY)).toEqual({ ok: false, why: 'Close these first: rsync.' })
    expect(m.killed).toEqual([])
    expect(m.ran.some((l) => l.startsWith('diskutil eject'))).toBe(false)
  })

  it('does not eject when a program will not stop', async () => {
    const m = mac({ 5: { short: 'kiwix-ser', command: KIWIX, stubborn: true } })
    expect(await m.drives.eject(KEY)).toMatchObject({ ok: false, why: expect.stringContaining("didn't stop") })
    expect(m.ran.some((l) => l.startsWith('diskutil eject'))).toBe(false)
  })

  it('says who refused, and puts back what was unmounted', async () => {
    const m = mac({}, { eject: { code: 1, out: 'Unmount of disk10 failed: at least one volume could not be unmounted\nUnmount was dissented by PID 91 (/usr/sbin/cupsd)' } })
    expect(await m.drives.eject(KEY)).toMatchObject({ ok: false, why: expect.stringContaining('cupsd') })
    expect(m.ran.at(-1)).toBe('diskutil mountDisk disk10')
  })

  it('never says it is safe while the drive is still mounted', async () => {
    expect((await mac({}, { eject: { code: 0, out: 'ejected' } }).drives.eject(KEY)).ok).toBe(false)
  })

  it('refuses a drive it did not list, and waits for Time Machine', async () => {
    const m = mac({})
    expect((await m.drives.eject('disk10 something else')).ok).toBe(false)
    expect((await m.drives.eject('disk0')).ok).toBe(false)
    expect(m.ran.some((l) => l.startsWith('diskutil eject'))).toBe(false)
    expect(await mac({}, { tm: 'DestinationMountPoint = "/Volumes/Photos"; Running = 1;' }).drives.eject(KEY)).toMatchObject({ ok: false, why: expect.stringContaining('Time Machine') })
    expect((await mac({}, { tm: 'DestinationMountPoint = "/Volumes/Elsewhere"; Running = 1;' }).drives.eject(KEY)).ok).toBe(true)
  })

  it('knows only its own programs', () => {
    const on = ['/Volumes/Library']
    expect(known('python3 -B atlas.py --open', on)).toBe('Atlas maps')
    expect(known('sh /Volumes/Library/start-library.sh', on)).toBe('Library books')
    expect(known('/opt/kiwix-serve /Users/x/a.zim', on)).toBe(null)
    expect(known('vim /Volumes/Library/notes-about-ollama.txt', on)).toBe(null)
    expect(nameOf('/Applications/Preview.app/Contents/MacOS/Preview', 'Preview')).toBe('Preview')
    expect(nameOf('-zsh', 'zsh')).toBe('a terminal (zsh)')
  })

  it('says it in words', () => {
    const d = { volumes: ['Library', 'Photos', 'Backups'], size: 4000753467904, stops: [], others: [] }
    expect(words(d.volumes)).toBe('Library, Photos and Backups')
    expect(size(d.size)).toBe('4 TB')
    expect(row(d)).toMatchObject({ button: 'Eject', can: true })
    expect(row({ ...d, stops: ['Library books'] })).toMatchObject({ line: 'Will stop: Library books', button: 'Stop and eject' })
    expect(row({ ...d, others: ['Preview'] }, { why: 'x' })).toMatchObject({ can: false, line: 'Close first: Preview' })
    expect(row(d, { busy: true }).can).toBe(false)
  })
})
