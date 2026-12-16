// The Downloads tile's rules, run against the file the tile ships (tiles/downloads/dist/model.js).
import { describe, expect, it } from 'vitest'
// @ts-expect-error plain JavaScript, as a tile's page is
import { MAX_ROWS, STALE_MS, bytes, check, eta, isDone, isLive, isStale, percent, record } from '../tiles/downloads/dist/model.js'

const T0 = new Date(2026, 11, 15, 12).getTime()
const row = (over: Record<string, unknown> = {}) => ({ size: 500, total: 1000, rate: 100, state: 'Downloading', time: T0, ...over })

describe('downloads model', () => {
  it('formats bytes from B to TB, at most two decimals', () => {
    expect(bytes(0)).toBe('0 B')
    expect(bytes(1)).toBe('1 B')
    expect(bytes(999)).toBe('999 B')
    expect(bytes(1000)).toBe('1 KB')
    expect(bytes(1500)).toBe('1.5 KB')
    expect(bytes(1234567)).toBe('1.23 MB')
    expect(bytes(999_994)).toBe('999.99 KB')
    expect(bytes(999_999)).toBe('1 MB') // the unit follows the rounding
    expect(bytes(2 ** 30)).toBe('1.07 GB')
    expect(bytes(5e12)).toBe('5 TB')
    // Past the top unit the divisor stops at TB.
    expect(bytes(5e15)).toBe('5000 TB')
  })

  it('formats percent with one decimal at most', () => {
    expect(percent(0, 1000)).toBe('0%')
    expect(percent(500, 1000)).toBe('50%')
    expect(percent(1, 3)).toBe('33.3%')
    expect(percent(1000, 1000)).toBe('100%')
  })

  it('gives time left in minutes, or hours and minutes past an hour', () => {
    expect(eta(100, 0, 6000)).toBe('1m')       // 60 s rounds up to a minute
    expect(eta(100, 0, 6001)).toBe('2m')
    expect(eta(100, 0, 354000)).toBe('59m')
    expect(eta(100, 0, 354001)).toBe('1h 0m')
    expect(eta(100, 0, 360000)).toBe('1h 0m')
    expect(eta(100, 0, 360001)).toBe('1h 1m')
    expect(eta(100, 0, 720000)).toBe('2h 0m')
  })

  it('knows which states are finished', () => {
    expect(isDone('Verified')).toBe(true)
    expect(isDone('Complete')).toBe(true)
    expect(isDone('Downloading')).toBe(false)
    expect(isDone('No movement')).toBe(false)
  })

  it('marks a row stale 30 s after its last update, unless it is finished', () => {
    expect(isStale(row(), T0 + STALE_MS)).toBe(false)
    expect(isStale(row(), T0 + STALE_MS + 1)).toBe(true)
    expect(isStale(row({ state: 'Verified' }), T0 + 10 * STALE_MS)).toBe(false)
    expect(isStale(row({ state: 'Complete' }), T0 + 10 * STALE_MS)).toBe(false)
  })

  it('is live only while downloading, moving, and not stale', () => {
    expect(isLive(row(), T0)).toBe(true)
    expect(isLive(row({ rate: 0 }), T0)).toBe(false)
    expect(isLive(row({ state: 'Checking checksum' }), T0)).toBe(false)
    expect(isLive(row(), T0 + STALE_MS + 1)).toBe(false)
    expect(isLive(row({ state: 'Verified' }), T0 + STALE_MS + 1)).toBe(false)
  })

  it('checks an update, taking the numbers as the door sends them: strings', () => {
    expect(check('film.mp4', '500', '1000', '100', 'Downloading')).toEqual({ size: 500, total: 1000, rate: 100, state: 'Downloading' })
    expect(check('x', '0', '1', '0', 'Waiting for file')).toEqual({ size: 0, total: 1, rate: 0, state: 'Waiting for file' })
  })

  it('refuses malformed updates', () => {
    const bad: [string, string, string, string, string][] = [
      ['', '1', '2', '1', 'Downloading'],            // no name
      ['a'.repeat(121), '1', '2', '1', 'Downloading'], // name too long
      ['x', 'abc', '2', '1', 'Downloading'],          // size not a number
      ['x', '1.5', '2', '1', 'Downloading'],          // size not an integer
      ['x', '1', '0', '1', 'Downloading'],            // total zero
      ['x', '1', '-2', '1', 'Downloading'],           // total negative
      ['x', '-1', '2', '1', 'Downloading'],           // size negative
      ['x', '3', '2', '1', 'Downloading'],            // size past total
      ['x', '1', '2', 'fast', 'Downloading'],         // rate not a number
      ['x', '1', '2', '-1', 'Downloading'],           // rate negative
      ['x', '1', '2', '1', ''],                       // no state
      ['x', '1', '2', '1', 's'.repeat(41)],           // state too long
    ]
    for (const args of bad) expect(() => check(...args)).toThrow('Invalid progress')
    expect('a'.repeat(120)).toHaveLength(120)
    expect(() => check('a'.repeat(120), '1', '2', '1', 'Downloading')).not.toThrow()
  })

  it('records an update with its time, and keeps at most 12 rows', () => {
    const rows = new Map()
    record(rows, 'a.mp4', '1', '2', '1', 'Downloading', T0)
    expect(rows.get('a.mp4')).toEqual({ size: 1, total: 2, rate: 1, state: 'Downloading', time: T0 })
    record(rows, 'a.mp4', '2', '2', '0', 'Complete', T0 + 1)
    expect(rows.size).toBe(1)
    expect(rows.get('a.mp4')).toMatchObject({ size: 2, state: 'Complete', time: T0 + 1 })
    for (let i = 1; i < MAX_ROWS; i++) record(rows, `f${i}`, '1', '2', '1', 'Downloading', T0 + 1 + i)
    expect(rows.size).toBe(MAX_ROWS)
    record(rows, 'a.mp4', '2', '2', '0', 'Verified', T0 + 100)
    expect([...rows.keys()][0]).toBe('a.mp4') // an update leaves its row where it is
    record(rows, 'new.mp4', '1', '2', '1', 'Downloading', T0 + 101)
    expect(rows.size).toBe(MAX_ROWS)
    expect(rows.has('f1')).toBe(false) // updated longest ago, though a.mp4 was added first
    expect(rows.has('a.mp4') && rows.has('new.mp4')).toBe(true)
    expect(() => record(rows, '', '1', '2', '1', 'Downloading')).toThrow('Invalid progress')
    expect(rows.size).toBe(MAX_ROWS) // a refused update changes nothing
  })
})
