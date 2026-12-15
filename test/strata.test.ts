// The Strata relay (bin/workshop-strata.mjs) as shipped, run as its own process against a stand-in ssh.
import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { createServer as http, request } from 'node:http'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { LOCAL_MODELS, REMOTE_STRATA } from '@shared/cli'
// @ts-expect-error plain JS, as shipped
import { CONTEXT, explain, MODEL, readConfig, sshArgs } from '../bin/workshop-strata.mjs'

const SCRIPT = resolve('bin/workshop-strata.mjs')
const PC = { hosts: ['dead.local', 'pc.local'], computer: 'PC', hostKeyAlias: 'pc' }
let dir: string
let port: number
let env: NodeJS.ProcessEnv
let session: ChildProcess

const freePort = (): Promise<number> =>
  new Promise((done) => {
    const s = createServer().listen(0, '127.0.0.1', () => {
      const { port: p } = s.address() as { port: number }
      s.close(() => done(p))
    })
  })
const cli = (...args: string[]): Promise<{ code: number; out: string; err: string }> =>
  new Promise((done) => execFile('node', [SCRIPT, ...args], { env }, (e, out, err) => done({ code: e ? Number(e.code) : 0, out, err: err.trim() })))
const status = async (): Promise<{ state: string; leases: number; active: number }> => JSON.parse((await cli('status')).out)
const post = (input: string, headers: Record<string, string> = {}, model = MODEL): Promise<{ code: number; body: string; whole: boolean }> =>
  new Promise((done, fail) => {
    const r = request({ host: '127.0.0.1', port, path: '/v1/responses', method: 'POST', headers }, (res) => {
      let body = ''
      res.on('data', (d) => (body += d))
      res.on('error', () => {})
      res.on('close', () => done({ code: res.statusCode!, body, whole: res.complete }))
    })
    r.on('error', fail)
    r.end(JSON.stringify({ model, input }))
  })
const log = (): string => (existsSync(join(dir, 'log')) ? readFileSync(join(dir, 'log'), 'utf8') : '')
const mode = (m: string): void => writeFileSync(join(dir, 'mode'), m)
async function until(ok: () => boolean | Promise<boolean>, what: string): Promise<void> {
  for (let i = 0; i < 100; i++) {
    if (await ok()) return
    await new Promise((r) => setTimeout(r, 50))
  }
  throw new Error(`never: ${what}\n${log()}`)
}

beforeEach(async () => {
  dir = mkdtempSync('/tmp/ws-strata-') // short: macOS caps a socket path near 104 bytes
  port = await freePort()
  mode('ok')
  writeFileSync(join(dir, 'strata.json'), JSON.stringify(PC))
  env = { ...process.env, FAKE_STRATA: dir, WORKSHOP_STRATA_SSH: resolve('test/fixtures/fake-strata/ssh'), WORKSHOP_STRATA_HOME: dir, WORKSHOP_STRATA_CONFIG: join(dir, 'strata.json'), WORKSHOP_STRATA_PORT: String(port), WORKSHOP_STRATA_LINGER_MS: '600', WORKSHOP_STRATA_IDLE_MS: '60000' }
  session = spawn('sleep', ['60'])
})
afterEach(async () => {
  session.kill()
  await cli('stop')
  await until(async () => (await status()).state === 'no relay', 'the relay ended')
  rmSync(dir, { recursive: true, force: true })
})

describe('the relay', () => {
  it('serves what the catalog promises', () => {
    const m = LOCAL_MODELS.find((x) => x.remote === 'strata')!
    expect([m.id, m.context]).toEqual([MODEL, CONTEXT])
    expect(REMOTE_STRATA).toBe('http://127.0.0.1:18082/v1')
  })

  it('tries the next address, loads once for two requests, and stops with the last session', async () => {
    await cli('up', String(session.pid))
    const [a, b] = await Promise.all([post('one'), post('two')])
    expect([a.body, b.body]).toEqual(['data: hello\n\n', 'data: hello\n\n'])
    expect(log().match(/ssh .*/g)).toEqual(['ssh dead.local', 'ssh pc.local'])
    expect(log()).toContain(`"model":"${MODEL}","context":${CONTEXT}`)
    session.kill()
    await until(async () => (await status()).state === 'no relay', 'ended by itself')
    expect(log()).toContain('stop')
  })

  it('connects again after a tunnel lost mid-answer, and never passes half an answer off as whole', async () => {
    await cli('up', String(session.pid))
    expect((await post('die')).whole).toBe(false)
    expect((await post('again')).body).toContain('hello')
    expect(log().match(/ssh pc.local/g)).toHaveLength(2)
  })

  it('keeps the tunnel for the others when one request fails', async () => {
    await cli('up', String(session.pid))
    await post('warm')
    const long = post('long')
    await until(() => log().includes('request long'), 'the long answer began')
    expect((await post('drop once')).body).toContain('hello') // asked again, on the same tunnel
    expect((await post('drop')).code).toBe(502)
    expect(await long).toMatchObject({ body: 'data: 1\n\ndata: end\n\n', whole: true })
    // With nobody being answered, the tunnel is asked first, and kept because it works.
    expect((await post('drop')).code).toBe(502)
    expect(log()).toContain('probe')
    expect(log()).not.toContain('stop')
    expect(log().match(/ssh pc.local/g)).toHaveLength(1)
  })

  it('replaces a tunnel that answers nothing', async () => {
    await cli('up', String(session.pid))
    await post('warm')
    mode('dead')
    const r = post('x')
    await until(() => log().includes('stop'), 'let go')
    mode('ok')
    expect((await r).body).toContain('hello')
    expect(log().match(/ssh pc.local/g)).toHaveLength(2)
  })

  it('hangs up on the PC when the session does', async () => {
    await cli('up', String(session.pid))
    const r = request({ host: '127.0.0.1', port, path: '/v1/responses', method: 'POST' }, (res) => res.once('data', () => r.destroy()))
    r.on('error', () => {})
    r.end(JSON.stringify({ model: MODEL, input: 'slow' }))
    await until(() => log().includes('cancelled'), 'cancelled')
  })

  it('says why it cannot start, and starts once it can', async () => {
    mode('busy')
    const busy = await cli('check')
    expect([busy.code, busy.err]).toEqual([1, explain({ code: 'busy', models: ['gemma:x'] }, 'PC')])
    await cli('up', String(session.pid))
    const r = await post('x')
    expect([r.code, r.body.includes('gemma:x')]).toEqual([400, true])
    mode('unsure')
    expect((await cli('check')).err).toBe(explain({ code: 'unsure' }, 'PC'))
    mode('offline')
    expect((await cli('check')).err).toBe('PC cannot be reached. Check that it is on and that this Mac is on the home network.')
    mode('ok')
    expect((await cli('check')).code).toBe(0)
    expect((await post('x')).body).toContain('hello')
  })

  it('gives the GPU to Ollama when idle, and lets go when nobody asks', async () => {
    env.WORKSHOP_STRATA_IDLE_MS = '500'
    await cli('up', String(session.pid))
    await post('x')
    await until(async () => (await status()).state === 'off', 'idle')
    env.WORKSHOP_STRATA_IDLE_MS = '60000'
    await post('x')
    expect((await status()).state).toBe('ready')
    mode('ollama')
    await until(async () => (await status()).state === 'off', 'yielded')
    expect((await status()).leases).toBe(1)
  })

  it('is kept for the sessions that hold it, and only for them', async () => {
    await cli('keep')
    expect((await status()).state).toBe('no relay')
    await cli('up', String(session.pid))
    const { pid } = JSON.parse((await cli('status')).out)
    process.kill(pid, 'SIGKILL')
    await until(async () => (await status()).state === 'no relay', 'killed')
    await cli('keep')
    expect((await status()).leases).toBe(1)
  })

  it('replaces an idle relay from before an update, and never cuts off one that is answering', async () => {
    const old = { relay: 'workshop-strata', active: 1 }
    const asked: string[] = []
    const was = http((q, r) => {
      asked.push(`${q.method} ${q.url}`)
      r.end(JSON.stringify(old), () => q.url === '/relay/stop' && (was.close(), was.closeAllConnections())) // the real one exits
    })
    await new Promise<void>((r) => was.listen(port, '127.0.0.1', r))
    expect((await cli('check')).err).toContain('before Workshop was updated')
    expect(asked).not.toContain('POST /relay/stop')
    old.active = 0
    expect((await cli('up', String(session.pid))).code).toBe(0)
    expect(asked).toContain('POST /relay/stop')
    expect((await post('x')).body).toContain('hello')
  })

  it('refuses web pages and other models', async () => {
    await cli('up', String(session.pid))
    expect((await post('x', { origin: 'https://a.example' })).code).toBe(403)
    expect((await post('x', { host: 'a.example' })).code).toBe(403)
    expect((await post('x', {}, 'other')).code).toBe(400)
  })
})

describe('the PC’s half, asking Ollama about the GPU', () => {
  // Run as shipped, up to where it needs Windows: a free GPU takes it on to the Windows job, which fails here.
  const ask = async (reply: string | null, status = 200): Promise<string> => {
    const ollama = http((_q, r) => r.writeHead(status).end(reply))
    const p = await new Promise<number>((done) => ollama.listen(0, '127.0.0.1', () => done((ollama.address() as { port: number }).port)))
    if (reply === null) await new Promise((r) => ollama.close(r))
    const out = await new Promise<string>((done) => {
      const c = execFile('python3', ['-I', resolve('bin/strata-host.py')], { env: { ...process.env, COMPUTERNAME: 'PC' } }, (_e, o, err) => done(o + err))
      c.stdin!.write(JSON.stringify({ computer: 'PC', port, ollama: p, model: MODEL, context: CONTEXT, profile: 'x' }) + '\n')
    })
    ollama.close()
    return out
  }
  it('takes only a clear answer, or nothing listening, for a free GPU', async () => {
    expect(await ask('{"models":[{"name":"gemma:x"}]}')).toContain('"state": "busy"')
    expect(await ask('oops', 500)).toContain('"state": "unsure"')
    expect(await ask('not json')).toContain('"state": "unsure"')
    expect(await ask('{"error":"x"}')).toContain('"state": "unsure"')
    for (const free of [await ask('{"models":[]}'), await ask(null)]) {
      expect(free).toContain('WinDLL')
      expect(free).not.toMatch(/busy|unsure/)
    }
  }, 20_000)
})

describe('strata.json', () => {
  it('takes plain names only: they reach two command lines', () => {
    const c = readConfig(JSON.stringify(PC))
    expect(c).toMatchObject({ folder: 'Strata-Qwen4', port: 18081, profile: 'config\\workshop-256k.json' })
    expect(readConfig(JSON.stringify({ ...PC, profile: 'config\\trial-128k.json' })).profile).toBe('config\\workshop-256k.json')
    expect(sshArgs(c, 'pc.local', '/s')).toContain('StrictHostKeyChecking=yes')
    for (const bad of [{ hosts: ['-oProxyCommand=x'] }, { hosts: [] }, { computer: 'a b' }, { folder: 'x & del' }, { profiles: { [CONTEXT]: 'a"b' } }, { hostKeyAlias: 'a b' }, { port: 80 }])
      expect(() => readConfig(JSON.stringify({ ...PC, ...bad }))).toThrow('strata.json')
    expect(() => readConfig('{')).toThrow('not JSON')
  })
})
