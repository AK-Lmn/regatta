// The carry-over brief of "Continue in <agent>": a slow-starting agent must get it as one paste,
// and an agent that never opens its input must get nothing typed, with the user told and the brief kept.
// Drives the real SessionManager and RelayService against fake agent programs in a real terminal.

import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import type { DetectedAgent } from '../shared/types'
import { Checkpoints } from './checkpoints'
import { RelayService } from './relay-service'
import { SessionManager } from './sessions'

vi.setConfig({ testTimeout: 60_000 })

/**
 * A fake agent CLI. It prints its banner at once and reads its input from the start, in raw mode.
 * AGENT_PASTE_DELAY_MS says when it switches bracketed paste on (its own sign that its input is
 * ready): 0 is at once, 6000 is six seconds later, -1 is never. AGENT_LIMIT makes it print a usage
 * limit line, so the pane really carries a limit card. AGENT_QUESTION makes it show a trust
 * question ("Do you trust the files in this folder? Press enter to continue") instead of its
 * prompt first, with paste already on: the first submitted input answers the question. A bracketed
 * paste is one input; a line break outside a paste submits the line, like a readline does. Every
 * submitted input is appended to AGENT_LOG as one JSON line.
 */
const AGENT = String.raw`
const { appendFileSync } = require('node:fs')
const delay = Number(process.env.AGENT_PASTE_DELAY_MS)
const log = process.env.AGENT_LOG
const MARKS = ['\x1b[200~', '\x1b[201~']
process.stdout.write('Test Agent 1.0\r\n')
if (process.env.AGENT_LIMIT) process.stdout.write("You've hit your usage limit.\r\n")
if (process.env.AGENT_QUESTION) process.stdout.write('Do you trust the files in this folder?\r\nPress enter to continue\r\n')
else process.stdout.write('> ')
let data = '', buf = '', pasting = false
function submit(line) {
  appendFileSync(log, JSON.stringify(line) + '\n')
  process.stdout.write('done\r\n> ')
}
function heldBack(s) {
  for (let len = Math.min(5, s.length); len > 0; len--) {
    const suf = s.slice(-len)
    if (MARKS.some((m) => m !== suf && m.startsWith(suf))) return len
  }
  return 0
}
function pump() {
  const keep = heldBack(data)
  const run = keep ? data.slice(0, data.length - keep) : data
  data = keep ? data.slice(data.length - keep) : ''
  let i = 0
  while (i < run.length) {
    if (run.startsWith('\x1b[200~', i)) { pasting = true; i += 6; continue }
    if (run.startsWith('\x1b[201~', i)) { pasting = false; i += 6; continue }
    const ch = run[i++]
    if (pasting) { buf += ch; continue }
    if (ch === '\r' || ch === '\n') { submit(buf); buf = ''; continue }
    buf += ch
  }
}
process.stdin.on('data', (chunk) => { data += chunk.toString(); pump() })
process.stdin.setRawMode(true)
if (delay >= 0) setTimeout(() => process.stdout.write('\x1b[?2004h'), delay)
`

const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
const made: string[] = []
const open: (() => Promise<void>)[] = []

function temp(): string {
  const dir = mkdtempSync(join(tmpdir(), 'regatta-handover-'))
  made.push(dir)
  return dir
}

afterEach(async () => {
  // Panes first, then their folders: a live process must not lose its cwd under it.
  for (const close of open.splice(0)) await close()
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true })
})

/** A real SessionManager and RelayService; `agent(duration)` runs the fake agent with a paste delay. */
function harness() {
  const base = temp()
  const script = join(temp(), 'agent.cjs')
  writeFileSync(script, AGENT)
  let nextDelay = '0'
  let nextLog = join(temp(), 'log')
  let nextLimit = ''
  let nextQuestion = ''
  const c = new Checkpoints({ baseDir: () => base, emitChanged: () => undefined, log: () => undefined })
  const agent = (kind: 'gemini' | 'codex'): DetectedAgent =>
    ({ kind, name: kind, short: kind, command: kind, args: [script], monogram: 'T', color: '#000000', signals: 'output', installed: true, path: process.execPath, version: null }) as DetectedAgent
  const manager = new SessionManager({
    env: () => ({ ...(process.env as Record<string, string>), AGENT_PASTE_DELAY_MS: nextDelay, AGENT_LOG: nextLog, AGENT_LIMIT: nextLimit, AGENT_QUESTION: nextQuestion }),
    agents: () => [agent('gemini'), agent('codex')],
    hooks: {} as never,
    workspaceRoot: () => base,
    emit: () => undefined,
    quietAfterSec: () => 60,
    createWorktree: () => Promise.reject(new Error('not used')),
    steps: {
      start: (id, kind, cwd, label) => c.stepStart(id, kind, cwd, label),
      end: (id) => c.stepEnd(id),
      relabel: (id, label) => c.relabelStep(id, label),
      unprotected: (id, reason) => c.markUnprotected(id, reason)
    }
  })
  open.push(async () => {
    manager.disposeAll()
    await c.quit()
  })
  /** A pane of the fast agent in a git project of its own, back at its prompt. With `limit`, its screen really shows a usage limit. */
  const oldPane = async (limit = false): Promise<{ id: string; cwd: string }> => {
    const cwd = temp()
    execFileSync('git', ['init', '-q', '-b', 'main'], { cwd })
    writeFileSync(join(cwd, 'note.txt'), 'one\n')
    execFileSync('git', ['add', 'note.txt'], { cwd })
    execFileSync('git', ['-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'init'], { cwd })
    writeFileSync(join(cwd, 'note.txt'), 'two\n')
    nextDelay = '0'
    nextLimit = limit ? '1' : ''
    nextQuestion = ''
    const { id } = await manager.create({ agent: 'gemini', cols: 80, rows: 24, cwd })
    await vi.waitUntil(() => manager.screenText(id).includes('Test Agent'), { timeout: 15_000, interval: 100 })
    return { id, cwd }
  }
  /** The log of the pane the handover opened, one parsed input per line. */
  const inputs = (log: string): string[] =>
    existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l) as string) : []
  return {
    manager,
    oldPane,
    inputs,
    /** The next pane created runs the fake agent with this paste delay and logs here. With `question` it shows a trust question first, paste already on. */
    nextPane: (delayMs: number, question = false): string => {
      nextDelay = String(delayMs)
      nextLimit = ''
      nextQuestion = question ? '1' : ''
      nextLog = join(temp(), 'log')
      return nextLog
    }
  }
}

it('a brief carried into an agent that opens its input after six seconds arrives as one paste', async () => {
  const h = harness()
  const old = await h.oldPane(true)
  // The limit is read off the screen, so the old pane really carries its card.
  await vi.waitUntil(() => h.manager.get(old.id)?.limit !== null, { timeout: 5000, interval: 100 })
  const log = h.nextPane(6000)
  const relay = new RelayService({ sessions: h.manager, emitLimit: () => undefined })
  const created = await relay.continueIn(old.id, 'codex')
  await vi.waitUntil(() => h.inputs(log).length > 0, { timeout: 25_000, interval: 200 })
  const lines = h.inputs(log)
  // One input, the whole brief with its line breaks, not one input per line of the brief.
  expect(lines).toHaveLength(1)
  expect(lines[0]).toContain('Continuing work that')
  expect(lines[0]).toContain('Carry on from here.')
  expect(lines[0]).toContain('\n')
  // The old pane's card is dropped once the brief arrived.
  await vi.waitUntil(() => h.manager.get(old.id)?.limit === null, { timeout: 5000, interval: 100 })
  expect(h.manager.get(created.id)?.notice).toBeUndefined()
})

it('an agent that never opens its input gets nothing typed, and the user is told and keeps the brief', async () => {
  const h = harness()
  const old = await h.oldPane(true)
  await vi.waitUntil(() => h.manager.get(old.id)?.limit !== null, { timeout: 5000, interval: 100 })
  const log = h.nextPane(-1)
  const relay = new RelayService({ sessions: h.manager, emitLimit: () => undefined, readyCeilingMs: 1500 })
  const created = await relay.continueIn(old.id, 'codex')
  await wait(2500)
  // Nothing was typed into the new pane: no loose lines, no half brief.
  expect(h.inputs(log)).toEqual([])
  // The user is told in the pane, and the brief is kept there for him to copy.
  const notice = h.manager.get(created.id)?.notice
  expect(notice?.text).toContain('did not get ready for input')
  expect(notice?.brief).toContain('Carry on from here.')
  // The old pane keeps its card, so the handover can be tried again.
  expect(h.manager.get(old.id)?.limit).not.toBeNull()
})

it('nothing is typed later when the user types into the new pane first', async () => {
  const h = harness()
  const old = await h.oldPane()
  const log = h.nextPane(6000)
  const relay = new RelayService({ sessions: h.manager, emitLimit: () => undefined })
  const created = await relay.continueIn(old.id, 'codex')
  // The user clicks into the new pane and types while the brief is still waiting.
  h.manager.write(created.id, 'x', true)
  await wait(7000)
  expect(h.inputs(log)).toEqual([])
  expect(h.manager.get(created.id)?.notice?.brief).toContain('Carry on from here.')
})

it('waits while the new agent asks a question first, then sends the brief as one paste', async () => {
  const h = harness()
  const old = await h.oldPane(true)
  await vi.waitUntil(() => h.manager.get(old.id)?.limit !== null, { timeout: 5000, interval: 100 })
  // Bracketed paste is on from the first moment, but the agent shows a trust question before its prompt.
  const log = h.nextPane(0, true)
  const relay = new RelayService({ sessions: h.manager, emitLimit: () => undefined, readyCeilingMs: 5000 })
  const created = await relay.continueIn(old.id, 'codex')
  // The question is on screen and the pane says it is waiting.
  await vi.waitUntil(() => h.manager.get(created.id)?.status.state === 'waiting', { timeout: 15_000, interval: 100 })
  // Nothing is typed into the question, and the ceiling does not run while the pane waits.
  await wait(7000)
  expect(h.inputs(log)).toEqual([])
  expect(h.manager.get(created.id)?.notice).toBeUndefined()
  // The user answers the question; that keypress must not cancel the brief.
  h.manager.write(created.id, '\r', true)
  await vi.waitUntil(() => h.inputs(log).some((l) => l.includes('Carry on from here.')), { timeout: 25_000, interval: 200 })
  const lines = h.inputs(log)
  // The answer itself, then the whole brief as ONE input with its line breaks.
  expect(lines[0]).toBe('')
  const briefs = lines.filter((l) => l.includes('Carry on from here.'))
  expect(briefs).toHaveLength(1)
  expect(briefs[0]).toContain('\n')
})
