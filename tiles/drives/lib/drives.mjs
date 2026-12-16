// What the Drives tile knows: which external drives are plugged in, which programs have files open on
// them, and how to eject one. Everything that touches the Mac goes through `run` and `kill`, handed in,
// so test/drives-tile.test.ts can drive it with canned answers.
//
// Ejecting is of a whole drive, every volume on it, as it is the drive that gets unplugged. It never
// forces: `diskutil eject` refuses while anything has a file open, and that refusal is the safety.
// Before it, the programs KNOWN below are asked to quit (SIGTERM, never SIGKILL). Anything else is
// named and left alone, for the user to close.

const DISKUTIL = '/usr/sbin/diskutil', LSOF = '/usr/sbin/lsof', PS = '/bin/ps', PLUTIL = '/usr/bin/plutil', TMUTIL = '/usr/bin/tmutil'

/** Programs that come and go by themselves and give way when macOS ejects. */
const QUIET = /^(mds|mds_stores|mdworker.*|mdbulkimport|fseventsd|Finder|QuickLook.*|quicklookd)$/

/**
 * Programs this tile may stop, by their command line. `mounts` are the drive's volumes. Each starts
 * again with one command or double click, and saves nothing on the drive that quitting could lose.
 */
export function known(command, mounts) {
  const on = (rest) => mounts.some((m) => command.includes(m + rest))
  if (/kiwix-serve/.test(command) && on('/')) return 'Library books'
  if (on('/start-library.sh') || on('/Start Library.command')) return 'Library books'
  if (/(^|\/)ollama( |$)/.test(command)) return 'Local models'
  if (/[Pp]ython\S* .*\batlas\.py\b/.test(command) || /\bjava .*\bgh\.jar\b/.test(command)) return 'Atlas maps'
  return null
}

/** A program's name for the user. */
export function nameOf(command, short) {
  if (/Start Qwen\.command|splash serve|\/pi\/pi /.test(command)) return 'Qwen4 chat (type /quit in it)'
  const app = /\/([^/]+)\.app\//.exec(command)
  if (app) return app[1]
  if (/^-?(zsh|bash|sh|fish|tmux.*|login)$/.test(short)) return `a terminal (${short.replace(/^-/, '')})`
  return short
}

/** The drives in `diskutil list -plist external`, each with the volumes mounted from it. */
export function drivesIn(list, physical) {
  const out = []
  for (const d of list.AllDisksAndPartitions ?? []) {
    if (!physical.includes(d.DeviceIdentifier)) continue
    const parts = [d, ...(d.Partitions ?? [])]
    const ids = parts.map((p) => p.DeviceIdentifier)
    const volumes = parts.filter((p) => p.MountPoint).map((p) => ({ name: p.VolumeName ?? p.MountPoint, mount: p.MountPoint }))
    // An APFS partition's volumes are listed under a disk of their own that names its partition.
    for (const c of list.AllDisksAndPartitions) {
      if (!(c.APFSPhysicalStores ?? []).some((s) => ids.includes(s.DeviceIdentifier))) continue
      for (const v of c.APFSVolumes ?? []) if (v.MountPoint) volumes.push({ name: v.VolumeName ?? v.MountPoint, mount: v.MountPoint })
    }
    // disk10 may be another drive after a replug, so the page also sends back which drive it meant.
    const key = [d.DeviceIdentifier, d.Size, ...(d.Partitions ?? []).map((p) => p.DiskUUID ?? p.VolumeUUID ?? '')].join(' ')
    if (volumes.length) out.push({ disk: d.DeviceIdentifier, key, size: d.Size ?? 0, volumes })
  }
  return out
}

/** `lsof -F pc` as [{ pid, short }]. */
export function holdersIn(text) {
  const out = []
  for (const line of text.split('\n')) {
    if (line[0] === 'p') out.push({ pid: Number(line.slice(1)), short: '' })
    else if (line[0] === 'c' && out.length) out.at(-1).short = line.slice(1)
  }
  return out
}

/** `ps -o pid=,ppid=,command=` as a map of pid to { ppid, command }. */
export function processesIn(text) {
  const out = new Map()
  for (const line of text.split('\n')) {
    const m = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line)
    if (m) out.set(Number(m[1]), { ppid: Number(m[2]), command: m[3] })
  }
  return out
}

/**
 * `run(program, args, { input, timeout })` resolves to { code, out, err } and never rejects for an exit code.
 * `images`: count disk images as drives too (for trying this on one).
 */
export function createDrives({ run, kill, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), self = process.pid, images = false }) {
  let ejecting = null

  async function plist(program, args) {
    const r = await run(program, args)
    if (r.code !== 0) throw new Error(`${program.split('/').at(-1)} did not answer: ${(r.err || r.out).trim().slice(0, 200)}`)
    const j = await run(PLUTIL, ['-convert', 'json', '-o', '-', '-'], { input: r.out })
    if (j.code !== 0) throw new Error('diskutil answered something unreadable')
    return JSON.parse(j.out)
  }

  async function find() {
    const all = await plist(DISKUTIL, ['list', '-plist', 'external'])
    const physical = images ? all.WholeDisks : (await plist(DISKUTIL, ['list', '-plist', 'external', 'physical'])).WholeDisks
    return drivesIn(all, physical ?? [])
  }

  /** Who has files open on a drive: { stops: [{ name, pids }], others: [name] }. */
  async function users(drive) {
    const mounts = drive.volumes.map((v) => v.mount)
    // lsof exits 1 when a volume has nothing open, so what matters is whether it complained.
    const r = await run(LSOF, ['-nPw', '-F', 'pc', '+f', '--', ...mounts], { timeout: 30000 })
    if (r.code !== 0 && r.code !== 1) throw new Error('could not see what is using the drive')
    const held = holdersIn(r.out).filter((h) => h.pid !== self && !QUIET.test(h.short))
    const stops = new Map(), others = new Set()
    if (held.length) {
      const ps = processesIn((await run(PS, ['-axww', '-o', 'pid=,ppid=,command='])).out)
      for (const h of held) {
        const p = ps.get(h.pid)
        if (!p) continue // gone already
        const name = known(p.command, mounts)
        if (!name) { others.add(nameOf(p.command, h.short)); continue }
        // A loaded model is held by a child of `ollama serve`; it is the server that has to quit.
        let pid = h.pid
        if (name === 'Local models' && known(ps.get(p.ppid)?.command ?? '', mounts) === name) pid = p.ppid
        stops.set(name, (stops.get(name) ?? new Set()).add(pid))
      }
    }
    const tm = await run(TMUTIL, ['status'])
    if (/Running = 1/.test(tm.out) && (!/DestinationMountPoint/.test(tm.out) || mounts.some((m) => tm.out.includes(m)))) others.add('Time Machine (a backup is running)')
    return { stops: [...stops].map(([name, pids]) => ({ name, pids: [...pids] })), others: [...others] }
  }

  async function list() {
    const out = []
    for (const d of await find()) {
      const u = await users(d)
      out.push({ disk: d.disk, key: d.key, size: d.size, volumes: d.volumes.map((v) => v.name), stops: u.stops.map((s) => s.name), others: u.others })
    }
    return { drives: out, ejecting }
  }

  /** Resolves to { ok: true, volumes } once it is safe to unplug, else { ok: false, why }. Nothing is forced. */
  async function eject(key) {
    if (ejecting) return { ok: false, why: 'A drive is already being ejected.' }
    ejecting = key
    try {
      const drive = (await find()).find((d) => d.key === key)
      if (!drive) return { ok: false, why: 'That drive is no longer plugged in, or it changed. Look again.' }
      let u = await users(drive)
      if (u.others.length) return { ok: false, why: `Close these first: ${u.others.join(', ')}.` }
      for (const s of u.stops) for (const pid of s.pids) kill(pid)
      for (let i = 0; u.stops.length && i < 20; i++) {
        await sleep(1000)
        u = await users(drive)
      }
      if (u.stops.length) return { ok: false, why: `${u.stops.map((s) => s.name).join(', ')} didn't stop. Don't unplug the drive yet. Try again.` }
      if (u.others.length) return { ok: false, why: `Close these first: ${u.others.join(', ')}.` }
      const r = await run(DISKUTIL, ['eject', drive.disk], { timeout: 60000 })
      const left = (await find()).find((d) => d.key === key)
      if (r.code === 0 && !left) return { ok: true, volumes: drive.volumes.map((v) => v.name) }
      // Some volumes may have gone before one refused: put them back, so the drive is as it was.
      await run(DISKUTIL, ['mountDisk', drive.disk], { timeout: 20000 })
      const by = /dissented by PID \d+ \(([^)]+)\)/i.exec(r.out + r.err)
      return { ok: false, why: by ? `macOS says ${by[1].split('/').at(-1)} is still using it. Don't unplug the drive yet.` : "macOS wouldn't eject it. Don't unplug the drive yet. Wait a moment and try again." }
    } finally {
      ejecting = null
    }
  }

  return { list, eject }
}
