// Desktop Foxtrot's stage (main/fox.ts): its own small bridge, window.fox. Sandboxed, so one file
// requiring nothing but 'electron': the channel names are FOX_CH in main/fox.ts, spelled out here.

import { contextBridge, ipcRenderer } from 'electron'
import type { FoxAct, FoxCue } from '../shared/fox'
import type { ActiveMascot } from '../shared/mascot'

const listen = <T>(ch: string, cb: (v: T) => void): (() => void) => {
  const h = (_e: unknown, v: T): void => cb(v)
  ipcRenderer.on(ch, h)
  return () => void ipcRenderer.removeListener(ch, h)
}

const fox = {
  hello: (): Promise<{ mascot: ActiveMascot | null; vars: Record<string, string> } | null> => ipcRenderer.invoke('ws:fox:hello'),
  /** The pointer is over him (clicks reach the page) or not (they pass through to what is under). */
  hover: (over: boolean): void => ipcRenderer.send('ws:fox:hover', over),
  cue: (c: FoxCue): void => ipcRenderer.send('ws:fox:cue', c),
  onAct: (cb: (a: FoxAct) => void) => listen('ws:fox:act', cb),
  onMascot: (cb: (m: ActiveMascot | null) => void) => listen('ws:fox:mascot', cb),
  onTheme: (cb: (vars: Record<string, string>) => void) => listen('ws:fox:theme', cb)
}

export type FoxApi = typeof fox
contextBridge.exposeInMainWorld('fox', fox)
