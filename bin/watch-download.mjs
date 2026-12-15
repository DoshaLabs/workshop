#!/usr/bin/env node
// Watch a growing partial file. Pass a verified destination only when the
// producer publishes it by rename after a successful checksum check.
import { statSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { setTimeout as wait } from 'node:timers/promises'
const [name, part, bytes, verified, pid] = process.argv.slice(2)
const total = Number(bytes)
if (!name || !part || !Number.isSafeInteger(total) || total <= 0)
  throw Error('Usage: node bin/watch-download.mjs LABEL PART TOTAL_BYTES [VERIFIED_PATH [PID]]')
const cli = fileURLToPath(new URL('./workshop-tile.mjs',import.meta.url))
const sizeOf = path => path && statSync(path,{throwIfNoEntry:false})?.size
let samples = [], lastChange = Date.now(), lastError = ''
for (;;) {
  const now = Date.now()
  const size = sizeOf(part)
  const done = size === undefined && sizeOf(verified) === total
  const n = done ? total : size ?? samples.at(-1)?.n ?? 0
  let stopped = false
  if (pid) try { process.kill(Number(pid),0) } catch { stopped = true }
  if (n !== samples.at(-1)?.n) lastChange = now
  if (n < samples.at(-1)?.n) samples = []
  samples.push({now,n})
  samples = samples.filter(s => now-s.now <= 45000)
  const rate = Math.round(1000*(n-samples[0].n)/Math.max(1,now-samples[0].now))
  const state = done ? 'Verified' : n > total ? 'Size mismatch' :
    n === total && !verified ? 'Complete' : stopped ? 'Stopped' :
    size === undefined ? 'Waiting for file' : n === total ? 'Checking checksum' :
    now-lastChange > 60000 ? 'No movement' : 'Downloading'
  try {
    execFileSync(process.execPath,[cli,'downloads','update',name,String(Math.min(n,total)),bytes,String(rate),state],
      {timeout:8000,stdio:'pipe'})
    lastError = ''
    if (['Complete','Verified','Stopped','Size mismatch'].includes(state)) {
      console.log(name,state)
      break
    }
  } catch (err) {
    const message = err.stderr?.toString() || err.message
    if (lastError !== message) console.error(message)
    lastError = message
  }
  await wait(lastError ? 15000 : 5000)
}
