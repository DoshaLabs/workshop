// Core's side of the Strata relay (bin/workshop-strata.mjs, where the rules are): a process of its own,
// one per Mac, because sessions outlive the app. Core only asks it whether the PC can take a session,
// and starts it again if it died under one.
import { execFile } from 'node:child_process'
import { dirname, join } from 'node:path'

/** The relay's script, beside the door's CLI (WORKSHOP_TILE), wherever this build keeps its bin/. */
export function strataScript(tileCli: string | undefined): string {
  return join(dirname(tileCli ?? ''), 'workshop-strata.mjs')
}

/** Resolves once the PC has agreed and is loading the model; rejects with the reason, in words for the launcher. */
export function strataCheck(script: string, env: NodeJS.ProcessEnv): Promise<void> {
  return new Promise((done, fail) =>
    execFile('node', [script, 'check'], { env, timeout: 90_000 }, (err, _out, stderr) => (err ? fail(new Error(stderr.trim() || 'The Strata relay did not answer')) : done()))
  )
}

/** Start the relay again if sessions still hold it and it is gone; nothing is loaded until a request comes. */
export function strataKeep(script: string, env: NodeJS.ProcessEnv): void {
  execFile('node', [script, 'keep'], { env, timeout: 15_000 }, (err) => err && console.warn('[strata]', err.message))
}
