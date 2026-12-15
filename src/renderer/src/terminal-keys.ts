// Capture before xterm's textarea handler so Chromium can't move focus backwards
// and xterm can't send a second backtab.
export function terminalKeyDown(event: KeyboardEvent, input: (data: string) => void): void {
  if (event.key !== 'Tab' && event.code !== 'Tab') return
  if (!event.shiftKey || event.ctrlKey || event.altKey || event.metaKey || event.isComposing) return
  event.preventDefault()
  event.stopPropagation()
  input('\x1b[Z')
}
