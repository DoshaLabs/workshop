import { expect, test, vi } from 'vitest'
import { terminalKeyDown } from '../src/renderer/src/terminal-keys'

function press(overrides: Partial<KeyboardEvent>) {
  const event = {
    key: 'Tab', code: 'Tab', shiftKey: true,
    preventDefault: vi.fn(), stopPropagation: vi.fn(), ...overrides
  } as KeyboardEvent
  const input = vi.fn()
  terminalKeyDown(event, input)
  return { event, input }
}

test('Shift+Tab sends one backtab and consumes the key', () => {
  const { event, input } = press({})
  expect(input.mock.calls).toEqual([['\x1b[Z']])
  expect(event.preventDefault).toHaveBeenCalledOnce()
  expect(event.stopPropagation).toHaveBeenCalledOnce()
})

test('other terminal keys pass through', () => {
  for (const keys of [{ shiftKey: false }, { ctrlKey: true }, { altKey: true }, { metaKey: true },
    { key: 'A', code: 'KeyA' }, { isComposing: true }]) {
    const { event, input } = press(keys)
    expect(input).not.toHaveBeenCalled()
    expect(event.preventDefault).not.toHaveBeenCalled()
    expect(event.stopPropagation).not.toHaveBeenCalled()
  }
})
