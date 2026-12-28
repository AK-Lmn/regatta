import { describe, expect, it } from 'vitest'
import { Terminal as HeadlessTerminal } from '@xterm/headless'
import { readRows } from './rows'
import { StatusTracker } from './tracker'

// Aider 0.86.2 io.py confirm_ask builds one logical line. At 40 columns the terminal wraps it
// onto two physical rows, and the reader must join them back before the tracker searches.
// Only aider gets the join: every other agent draws its own lines, and for them the isWrapped
// bit can survive an in-place repaint, so their rows stay as they are.
const AIDER_SHELL_WRAPPED = "npm test\r\nRun shell command? (Y)es/(N)o/(S)kip all/(D)on't ask again [Yes]: "

async function terminal(text: string, cols = 40): Promise<HeadlessTerminal> {
  const term = new HeadlessTerminal({ cols, rows: 10, allowProposedApi: true })
  await new Promise<void>((done) => term.write(text, done))
  return term
}

describe('wrapped rows in a narrow pane', () => {
  it('aider: joins the physical rows a 40-column terminal wraps into one logical row', async () => {
    const term = await terminal(AIDER_SHELL_WRAPPED)
    const { text } = readRows(term.buffer.active, term.rows, true)
    const rows = text.split('\n').filter((r) => r.trim().length > 0)
    expect(rows).toHaveLength(2)
    // The blank after the colon is part of what aider prints.
    expect(rows[1]!.trimEnd()).toBe("Run shell command? (Y)es/(N)o/(S)kip all/(D)on't ask again [Yes]:")
  })

  it('aider: reads the wrapped prompt at 40 columns through the real reader', async () => {
    const term = await terminal(AIDER_SHELL_WRAPPED)
    const { text, cursorRow } = readRows(term.buffer.active, term.rows, true)
    const s = new StatusTracker('aider', 'output', { now: () => 1_000_000 })
    s.onInput('run it\r')
    s.onScreen(text, cursorRow)
    expect(s.get().state).toBe('waiting')
  })

  it('aider: keeps the blank at the edge, so two words do not grow together', async () => {
    const line = `${'x'.repeat(39)} next word`
    const term = await terminal(line)
    expect(readRows(term.buffer.active, term.rows, true).text.trimEnd()).toBe(line)
  })

  it('gemini: does not join rows, so an in-place repaint cannot corrupt the screen', async () => {
    // The reviewer's repaint probe: write a wrapped logical line, then repaint the physical rows
    // as independent rows by absolute cursor positioning. The isWrapped bit survives the repaint,
    // but the rows are independent. Without the join, the tracker reads them row by row.
    const term = new HeadlessTerminal({ cols: 20, rows: 10, allowProposedApi: true })
    // A 20-column wrapped logical line: "answer done" wraps onto two physical rows.
    await new Promise<void>((done) => term.write('answer done\r\n> ', done))
    // Repaint row 1 and row 2 as independent rows by absolute cursor positioning.
    // Row 1 (0-indexed) gets "answer done", row 2 gets "> " overwriting the wrapped continuation.
    await new Promise<void>((done) => term.write('\x1b[2;1Hanswer done\x1b[3;1H> ', done))
    const { text } = readRows(term.buffer.active, term.rows, false)
    const rows = text.split('\n').filter((r) => r.trim().length > 0)
    // The rows stay separate: "answer done" and "> " are two rows, not one joined row.
    expect(rows).toContain('answer done')
    expect(rows.some((r) => r.trim() === '>')).toBe(true)
    // The tracker reads the repainted screen row by row and reaches the agent prompt.
    const s = new StatusTracker('gemini', 'output', { now: () => 1_000_000 })
    s.onInput('do the task\r')
    s.onScreen(text)
    expect(s.get().state).toBe('idle')
  })
})
