#!/usr/bin/env node
// Strata for Local sessions (docs/progress/2026-12-15-strata.md): the model runs on a PC at home, and
// Codex on this Mac talks to this relay at 127.0.0.1:18082 as if it were always there.
//
//   workshop-strata.mjs check          start loading; exit 0 once the PC has agreed, 1 with the reason
//   workshop-strata.mjs up <pid>       keep the relay while that process (a session's Codex server) lives
//   workshop-strata.mjs keep           start the relay again if sessions hold it and it died
//   workshop-strata.mjs status | stop
//   workshop-strata.mjs run            the relay itself (started by the others, detached)
//
// One relay per Mac, whatever the profile: whoever holds the port is it. It is not part of the app,
// because sessions outlive the app. It starts Strata and the SSH tunnel on the first request, starts them
// again if they are lost, stops them after IDLE_MS without a request, or as soon as it is idle and Ollama
// on that PC wants the GPU, and ends itself when the last session does. It never falls back to another
// model: a request that cannot be served fails with the reason.
//
// Which PC: ~/.workshop/strata.json (an example is in the notes above). Nothing personal is here.
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdirSync, openSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const HOME = process.env.WORKSHOP_STRATA_HOME || join(homedir(), '.workshop', 'strata')
const CONFIG = process.env.WORKSHOP_STRATA_CONFIG || join(homedir(), '.workshop', 'strata.json')
const PORT = Number(process.env.WORKSHOP_STRATA_PORT) || 18082
const LEASES = join(HOME, 'leases')
const SOCK = join(HOME, 'up.sock')
const IDLE_MS = Number(process.env.WORKSHOP_STRATA_IDLE_MS) || 10 * 60_000
/** With no session left, the relay waits this long (a check's session is about to arrive). */
const LINGER_MS = Number(process.env.WORKSHOP_STRATA_LINGER_MS) || 30_000
const BEAT_MS = 10_000
const BODY_MAX = 64 * 1024 * 1024

export const MODEL = 'qwen4-35b-a3b-custom-unbound'
export const CONTEXT = 262144

/** The config file, checked: these reach an ssh command line and a cmd.exe one. Throws with the reason. */
export function readConfig(text) {
  let c
  try {
    c = JSON.parse(text)
  } catch {
    throw new Error('strata.json is not JSON')
  }
  const hosts = Array.isArray(c?.hosts) ? c.hosts : []
  if (!hosts.length || !hosts.every((h) => typeof h === 'string' && /^[A-Za-z0-9][A-Za-z0-9.-]*$/.test(h))) throw new Error('strata.json needs "hosts", the PC’s addresses')
  if (typeof c.computer !== 'string' || !/^[A-Za-z0-9-]{1,63}$/.test(c.computer)) throw new Error('strata.json needs "computer", the PC’s own name')
  const folder = c.folder ?? 'Strata-Qwen4'
  // By window, so a file written for one window is never loaded for another ("profile", 128K's, is an older relay's).
  const profile = c.profiles?.[CONTEXT] ?? 'config\\workshop-256k.json'
  const alias = c.hostKeyAlias
  if (!/^[\w-]+$/.test(folder) || !/^[\w.\\-]+$/.test(profile) || (alias !== undefined && !/^[\w.-]+$/.test(alias))) throw new Error('strata.json has a folder, profile or hostKeyAlias that is not a plain name')
  const port = c.port ?? 18081
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('strata.json has a bad port')
  return { hosts, computer: c.computer, folder, profile, port, ...(alias ? { hostKeyAlias: alias } : {}) }
}

export function sshArgs(c, host, sock) {
  return [
    '-T', '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes', ...(c.hostKeyAlias ? ['-o', `HostKeyAlias=${c.hostKeyAlias}`] : []),
    '-o', 'ConnectTimeout=6', '-o', 'ServerAliveInterval=10', '-o', 'ServerAliveCountMax=2', '-o', 'ExitOnForwardFailure=yes', '-o', 'StreamLocalBindUnlink=yes',
    '-L', `${sock}:127.0.0.1:${c.port}`, host,
    `cd /d %USERPROFILE%\\${c.folder} && python\\python.exe -I -u -c "import sys,base64;exec(base64.b64decode(sys.stdin.readline()))"`
  ]
}

/** What went wrong, in words for the launcher and for Codex's error line. */
export function explain(e, computer = 'the PC') {
  if (e.code === 'busy') return `Ollama on ${computer} is using the GPU (${e.models.join(', ')}). Try again when it has unloaded, about 5 minutes after its last answer, or start a session with Qwen4 Unbound (Ollama).`
  if (e.code === 'unsure') return `Ollama on ${computer} did not say whether it is using the GPU, so Strata was not started. Try again in a moment; if it goes on, restart Ollama there.`
  if (e.code === 'offline') return `${computer} cannot be reached. Check that it is on and that this Mac is on the home network.`
  return `Strata could not start: ${e.message}. You can start a session with Qwen4 Unbound (Ollama) instead.`
}

const alive = (pid) => {
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    return err.code === 'EPERM'
  }
}
/** When a process started, as ps says it: a pid alone may be another process after a restart. */
const startedAt = (pid) => {
  try {
    return execFileSync('/bin/ps', ['-o', 'lstart=', '-p', String(pid)], { encoding: 'utf8', env: { LC_ALL: 'C' } }).trim()
  } catch {
    return ''
  }
}
function addLease(pid) {
  mkdirSync(LEASES, { recursive: true, mode: 0o700 })
  writeFileSync(join(LEASES, String(pid)), startedAt(pid), { mode: 0o600 })
}
function liveLeases() {
  let n = 0
  for (const f of existsSync(LEASES) ? readdirSync(LEASES) : []) {
    const pid = Number(f)
    let was = ''
    try {
      was = readFileSync(join(LEASES, f), 'utf8')
    } catch {
      continue
    }
    if (pid > 1 && alive(pid) && startedAt(pid) === was) n++
    else rmSync(join(LEASES, f), { force: true })
  }
  return n
}

// ---- the relay ------------------------------------------------------------------------------------

function run() {
  mkdirSync(HOME, { recursive: true, mode: 0o700 })
  const log = (...a) => console.log(new Date().toISOString(), ...a)
  let cfg = null
  let ssh = null // the running ssh: the tunnel and the PC's host live and end with it
  let state = 'off' // off | connecting | loading | ready
  let starting = null // the promise every waiting request shares
  let error = null
  let owned = false
  let wanted = [] // models Ollama holds while Strata is up
  let active = 0
  let answering = 0 // requests whose reply has begun: proof that the tunnel works
  let used = Date.now()
  let leased = Date.now()
  let ending = false

  const set = (s) => {
    if (s !== state) log(s)
    state = s
  }

  /** One address: resolves when the model is ready, rejects with { code, ... }. */
  const connect = (host) =>
    new Promise((done, fail) => {
      set('connecting')
      const p = spawn(process.env.WORKSHOP_STRATA_SSH || 'ssh', sshArgs(cfg, host, SOCK), { stdio: ['pipe', 'pipe', 'pipe'] })
      ssh = p
      let said = false
      let err = ''
      let buf = ''
      const beat = setInterval(() => p.stdin.write('beat\n'), BEAT_MS)
      p.stdin.on('error', () => {})
      p.stdin.write(readFileSync(join(HERE, 'strata-host.py')).toString('base64') + '\n')
      p.stdin.write(JSON.stringify({ computer: cfg.computer, port: cfg.port, profile: cfg.profile, model: MODEL, context: CONTEXT }) + '\n')
      p.stderr.on('data', (d) => (err = (err + d).slice(-2000)))
      p.stdout.on('data', (d) => {
        buf += d
        const lines = buf.split('\n')
        buf = lines.pop()
        for (const l of lines) {
          if (!l.startsWith('@strata ')) continue
          const m = JSON.parse(l.slice(8))
          said = true
          if (m.state === 'loading') set('loading')
          else if (m.state === 'ready') {
            owned = m.owned
            wanted = []
            used = Date.now()
            set('ready')
            done()
          } else if (m.state === 'ollama') {
            wanted = m.models
            log('Ollama holds', wanted.join(', ') || 'nothing')
          } else if (m.state === 'busy') fail({ code: 'busy', models: m.models })
          else if (m.state === 'unsure') fail({ code: 'unsure' })
          else if (m.state === 'failed') {
            log('failed:', m.message)
            fail({ code: 'failed', message: m.message })
          }
        }
      })
      p.on('error', (e) => fail({ code: 'failed', message: e.message }))
      p.on('close', (code) => {
        clearInterval(beat)
        if (ssh === p) {
          ssh = null
          set('off')
        }
        // ssh's own failures are 255. A refused key is not a PC that is off: say which.
        const refused = /host key|permission denied|identification has changed/i.test(err)
        fail(said ? { code: 'failed', message: 'the connection to the PC was lost' } : code === 255 && !refused ? { code: 'offline' } : { code: 'failed', message: err.trim().split('\n').pop() || `ssh ended (${code})` })
      })
    })

  const ensure = () => {
    if (state === 'ready') return Promise.resolve()
    starting ??= (async () => {
      error = null
      try {
        cfg = readConfig(readFileSync(CONFIG, 'utf8'))
      } catch (e) {
        throw { code: 'failed', message: e.code === 'ENOENT' ? `no PC is set up in ${CONFIG}` : e.message }
      }
      let last
      for (const host of cfg.hosts) {
        while (ssh) await new Promise((r) => setTimeout(r, 50)) // the one before has to let go of the socket
        try {
          return await connect(host)
        } catch (e) {
          last = e
          if (e.code !== 'offline') break
        }
      }
      throw last
    })()
      .catch((e) => {
        error = { code: e.code ?? 'failed', message: explain(e.code ? e : { message: String(e) }, cfg?.computer) }
        log(error.message)
        throw error
      })
      .finally(() => (starting = null))
    return starting
  }

  /** Let go of the PC. A server someone else started there is left running (the host knows). */
  const release = async (why) => {
    const p = ssh
    if (!p) return
    log('release:', why)
    set('off')
    const gone = new Promise((r) => p.once('close', r))
    p.stdin.write('stop\n')
    const t = setTimeout(() => p.kill('SIGKILL'), 8000) // its host then ends on the missing beats
    await gone
    clearTimeout(t)
  }

  const refuse = (res, code, message) => {
    if (res.headersSent) return res.destroy()
    res.writeHead(code, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ error: { message, type: 'strata' } }))
  }

  /** One request to Strata. Resolves true if it never got an answer to pass on (a dead tunnel). */
  const forward = (req, res, body) =>
    new Promise((done) => {
      const up = http.request({ socketPath: SOCK, path: req.url, method: 'POST', headers: { 'content-type': 'application/json', 'content-length': body.length, accept: req.headers.accept ?? '*/*', host: '127.0.0.1' } }, (r) => {
        answering++
        res.writeHead(r.statusCode, { 'content-type': r.headers['content-type'] ?? 'application/json' })
        r.pipe(res)
        // Lost half way: end the reply as broken, not as complete, and Codex asks again.
        r.on('error', () => res.destroy())
        r.on('aborted', () => res.destroy())
        r.on('close', () => {
          answering--
          done(false)
        })
      })
      up.on('error', () => {
        if (res.headersSent || res.destroyed) {
          res.destroy()
          done(false)
        } else done(true)
      })
      res.on('close', () => up.destroy()) // Stop in the session: Strata cancels on a hang-up
      up.end(body)
    })

  /** Whether Strata answers at all through the tunnel: one request that failed says nothing of the others. */
  const answers = () =>
    new Promise((done) => {
      const r = http.get({ socketPath: SOCK, path: '/v1/models', headers: { host: '127.0.0.1' }, timeout: 5000 }, (res) => {
        res.resume()
        done(res.statusCode === 200)
      })
      r.on('timeout', () => r.destroy())
      r.on('error', () => done(false))
    })

  const respond = async (req, res) => {
    const parts = []
    let size = 0
    for await (const d of req) {
      size += d.length
      if (size > BODY_MAX) return refuse(res, 413, 'request too large')
      parts.push(d)
    }
    const body = Buffer.concat(parts)
    let model
    try {
      model = JSON.parse(body).model
    } catch {
      return refuse(res, 400, 'not JSON')
    }
    if (model !== MODEL) return refuse(res, 400, `this relay serves only ${MODEL}`)
    active++
    try {
      for (let again = 0; again < 2; again++) {
        // 400, not 5xx: Codex shows the reason at once instead of retrying behind a spinner.
        try {
          await ensure()
        } catch (e) {
          return refuse(res, 400, e.message)
        }
        const through = ssh
        if (res.destroyed || !(await forward(req, res, body))) return
        log('a request got no answer')
        // The tunnel is every session's. It goes only if it is still the one this request used, nobody is
        // being answered through it, and it fails a question of its own, asked twice.
        if (through && through === ssh && !answering && !(await answers()) && !(await answers()) && through === ssh && !answering) await release('the tunnel is dead')
      }
      refuse(res, 502, 'the connection to the PC was lost')
    } finally {
      active--
      used = Date.now()
    }
  }

  const server = http.createServer((req, res) => {
    // A web page in a browser must not reach the model: it sends an Origin, or another Host by DNS rebinding.
    if (req.headers.origin || req.headers.host !== `127.0.0.1:${PORT}`) return refuse(res, 403, 'not for browsers')
    const route = `${req.method} ${req.url.split('?')[0]}`
    const json = (o) => {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify(o))
    }
    if (route === 'POST /v1/responses') return void respond(req, res).catch(() => res.destroy())
    if (route === 'GET /v1/models') return json({ object: 'list', data: [{ id: MODEL, object: 'model', owned_by: 'strata', context_length: CONTEXT }] })
    if (route === 'GET /relay') return json({ relay: 'workshop-strata', context: CONTEXT, pid: process.pid, state, owned, error, active, leases: liveLeases(), idleMs: Date.now() - used })
    if (route === 'POST /relay/load') {
      ensure().catch(() => {})
      return json({ ok: true })
    }
    if (route === 'POST /relay/stop') {
      json({ ok: true })
      return void end('asked to')
    }
    refuse(res, 404, 'not served here')
  })
  server.requestTimeout = 0
  server.on('error', (e) => {
    log(e.code === 'EADDRINUSE' ? 'another relay has the port' : String(e))
    process.exit(e.code === 'EADDRINUSE' ? 0 : 1)
  })

  const end = async (why) => {
    if (ending) return
    ending = true
    log('ending:', why)
    server.close()
    await release(why)
    process.exit(0)
  }
  for (const s of ['SIGTERM', 'SIGINT']) process.on(s, () => void end(s))
  process.on('SIGHUP', () => {})

  server.listen(PORT, '127.0.0.1', () => log('relay', process.pid))
  setInterval(() => {
    if (liveLeases()) leased = Date.now()
    if (active || starting) return
    if (Date.now() - leased > LINGER_MS) return void end('no sessions left')
    if (state !== 'ready') return
    if (wanted.length) void release(`Ollama wants the GPU (${wanted.join(', ')})`)
    else if (Date.now() - used > IDLE_MS) void release('idle')
  }, Math.min(5000, LINGER_MS / 2)).unref?.()
}

// ---- the commands ---------------------------------------------------------------------------------

const ask = (method, path) =>
  new Promise((done) => {
    const r = http.request({ host: '127.0.0.1', port: PORT, method, path, timeout: 3000 }, (res) => {
      let b = ''
      res.on('data', (d) => (b += d))
      res.on('end', () => {
        try {
          done(JSON.parse(b))
        } catch {
          done({})
        }
      })
    })
    r.on('timeout', () => r.destroy())
    r.on('error', () => done(null))
    r.end()
  })
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/**
 * The relay's status, starting it first if nothing has the port. One left from before an update, with
 * another window, is replaced once it is idle: its sessions' leases are files, so the new one has them.
 */
async function relay() {
  let started = false
  for (let i = 0; i < 150; i++) {
    const s = await ask('GET', '/relay')
    if (s?.relay === 'workshop-strata') {
      if (s.context === CONTEXT) return s
      if (s.active) throw new Error('Strata is answering a session from before Workshop was updated. Try again when it has finished.')
      await ask('POST', '/relay/stop')
      await sleep(200)
      continue
    }
    if (s) throw new Error(`Port ${PORT} on this Mac is in use by something else`)
    if (!started) {
      started = true
      mkdirSync(HOME, { recursive: true, mode: 0o700 })
      const file = join(HOME, 'relay.log')
      const big = existsSync(file) && statSync(file).size > 1024 * 1024
      const out = openSync(file, big ? 'w' : 'a', 0o600)
      spawn(process.execPath, [fileURLToPath(import.meta.url), 'run'], { detached: true, stdio: ['ignore', out, out], cwd: HOME }).unref()
    }
    await sleep(100)
  }
  throw new Error('The Strata relay did not start; see ' + join(HOME, 'relay.log'))
}

async function main([cmd, arg]) {
  if (cmd === 'run') return run()
  if (cmd === 'status') return console.log(JSON.stringify((await ask('GET', '/relay')) ?? { state: 'no relay' }))
  if (cmd === 'stop') return void (await ask('POST', '/relay/stop'))
  if (cmd === 'keep') return void (liveLeases() && (await relay()))
  if (cmd === 'up') {
    if (!(Number(arg) > 1)) throw new Error('up needs a process id')
    addLease(Number(arg))
    await relay()
    return void (await ask('POST', '/relay/load'))
  }
  if (cmd === 'check') {
    addLease(process.pid)
    await relay()
    await ask('POST', '/relay/load')
    for (let i = 0; i < 300; i++) {
      const s = await ask('GET', '/relay')
      if (s?.error) throw new Error(s.error.message)
      if (s?.state === 'loading' || s?.state === 'ready') return
      await sleep(200)
    }
    throw new Error('The PC did not answer in time')
  }
  throw new Error('usage: workshop-strata.mjs check | up <pid> | keep | status | stop')
}

if (process.argv[1] && fileURLToPath(import.meta.url) === realpathSync(process.argv[1]))
  main(process.argv.slice(2)).catch((e) => {
    console.error(e.message)
    process.exit(1)
  })
