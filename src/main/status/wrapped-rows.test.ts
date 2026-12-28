import { describe, expect, it } from 'vitest'
import { Terminal as HeadlessTerminal } from '@xterm/headless'
import { readRows } from './rows'
import { StatusTracker } from './tracker'

// Aider 0.86.2 io.py confirm_ask builds one logical line. At 40 columns the terminal wraps it
// onto two physical rows, and the reader must join them back before the tracker searches.
const AIDER_SHELL_WRAPPED = "npm test\r\nRun shell command? (Y)es/(N)o/(S)kip all/(D)on't ask again [Yes]: "

async function terminal(text: string): Promise<HeadlessTerminal> {
  const term = new HeadlessTerminal({ cols: 40, rows: 10, allowProposedApi: true })
  await new Promise<void>((done) => term.write(text, done))
  return term
}

describe('wrapped rows in a narrow pane', () => {
  it('joins the physical rows a 40-column terminal wraps into one logical row', async () => {
    const term = await terminal(AIDER_SHELL_WRAPPED)
    const { text } = readRows(term.buffer.active, term.rows)
    const rows = text.split('\n').filter((r) => r.trim().length > 0)
    expect(rows).toHaveLength(2)
    // The blank after the colon is part of what aider prints.
    expect(rows[1]!.trimEnd()).toBe("Run shell command? (Y)es/(N)o/(S)kip all/(D)on't ask again [Yes]:")
  })

  it('aider: reads the wrapped prompt at 40 columns through the real reader', async () => {
    const term = await terminal(AIDER_SHELL_WRAPPED)
    const { text, cursorRow } = readRows(term.buffer.active, term.rows)
    const s = new StatusTracker('aider', 'output', { now: () => 1_000_000 })
    s.onInput('run it\r')
    s.onScreen(text, cursorRow)
    expect(s.get().state).toBe('waiting')
  })

  it('keeps the blank at the edge, so two words do not grow together', async () => {
    const line = `${'x'.repeat(39)} next word`
    const term = await terminal(line)
    expect(readRows(term.buffer.active, term.rows).text.trimEnd()).toBe(line)
  })
})
