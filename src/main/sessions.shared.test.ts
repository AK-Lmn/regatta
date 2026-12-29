// Two agents in one folder, in real terminals with real checkpoints. While one works, the user does something in the pane of the
// other. Whatever that is, a roll back must never take a file of the other agent with it.

import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it, vi } from 'vitest'
import type { DetectedAgent } from '../shared/types'
import { Checkpoints } from './checkpoints'
import { SessionManager } from './sessions'

vi.setConfig({ testTimeout: 60_000 })

/**
 * `hold a b` makes a, is busy until the test says go, and then makes b. `make a` makes a. After `on KEY a` that key alone makes a,
 * with a word about it above the prompt; `menu KEY a` shows a choice to press it at. After `later a` it makes a by itself, once the
 * test says so. `dialog KEY a` shows a question of its kind of agent that goes when KEY makes a, and takes no notice of other keys. `silent KEY a`
 * asks on one line, and after KEY it makes a once the test says so, without a word: the question stays. Anything else changes nothing.
 */
const AGENT = `
const { existsSync, writeFileSync } = require('node:fs')
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
const out = (text) => process.stdout.write(text)
let typed = '', busy = false, on = null, asks = null
const prompt = () => out('\\r\\n> ' + typed)
const until = async (file, dots) => { while (!existsSync(file)) { if (dots) out('.'); await wait(50) } }
async function run(line) {
  busy = true
  out('\\r\\n')
  const [word, a, b] = line.split(' ')
  if (word === 'hold') {
    writeFileSync(a, line)
    await until(process.env.AGENT_GO, true)
    writeFileSync(b, line)
  } else if (word === 'make') writeFileSync(a, line)
  else if (word === 'on') {
    on = [a === 'ctrl-y' ? '\\x19' : a, b]
    out('Press ' + a + ' to apply')
  } else if (word === 'menu') {
    on = [a, b]
    busy = false
    return out('Apply it?\\r\\n  2. No\\x1b[1A\\r\\n\\u203a 1. Yes\\r\\x1b[2C')
  } else if (word === 'dialog' || word === 'silent') {
    asks = [a, b, word]
    busy = false
    if (word === 'silent') return out('Run it? (y/n) ')
    if (process.env.AGENT_KIND === 'opencode') return out('Edit page\\r\\n Allow once   Always allow   Reject   \u21c6 select  enter confirm')
    return out('Apply this change?\\r\\n\u25cf 1. Allow once\\r\\n  2. No, suggest changes (esc)')
  } else if (word === 'later') {
    void until(process.env.AGENT_LATER).then(() => { writeFileSync(a, line); out('\\r\\nmade ' + a); prompt() })
  } else out('nothing to do')
  busy = false
  prompt()
}
process.stdin.setRawMode(true)
out('hello\\x1b[?1004h')
prompt()
process.stdout.on('resize', () => { if (!busy) prompt() })
process.stdin.on('data', (data) => {
  for (const key of String(data).split(/(\\x1b\\[[0-9;<?]*[A-Za-z~]|[^])/).filter(Boolean)) {
    if (asks) {
      if (key !== asks[0]) continue
      const [, file, word] = asks
      asks = null
      if (word === 'silent') void until(process.env.AGENT_LATER).then(() => writeFileSync(file, 'by a key'))
      else {
        writeFileSync(file, 'by a key')
        out('\\x1b[2J\\x1b[Happlied')
        prompt()
      }
    } else if (on && key === on[0]) {
      writeFileSync(on[1], 'by a key')
      on = null
      out('\\r\\napplied')
      prompt()
    } else if (key.startsWith('\\x1b')) { if (!busy) prompt() }
    else if (key === '\\r') { const line = typed; typed = ''; void run(line) }
    else if (key === '\\x7f') { typed = typed.slice(0, -1); out('\\b \\b') }
    else if (key >= ' ') { typed += key; out(key) }
  }
})
`
const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
const made: string[] = []
const open: (() => Promise<void>)[] = []
function temp(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'regatta-shared-')))
  made.push(dir)
  return dir
}
// The tests run at the same time, each in a project of its own: most of the time goes to waiting for agents.
afterAll(async () => {
  for (const close of open) await close()
  for (const dir of made) rmSync(dir, { recursive: true, force: true })
})

/** Two panes in one project, each with a turn behind it. */
async function two(kind: 'gemini' | 'opencode' = 'gemini') {
  const cwd = temp()
  const base = temp()
  const script = join(temp(), 'agent.cjs')
  const signals = temp()
  writeFileSync(script, AGENT)
  writeFileSync(join(cwd, 'page'), '1')
  const c = new Checkpoints({ baseDir: () => base, emitChanged: () => undefined, log: () => undefined })
  const agent = { kind, name: 'g', short: 'g', command: 'g', args: [script], monogram: 'G', color: '#000000', signals: 'output', installed: true, path: process.execPath, version: null } as DetectedAgent
  const manager = new SessionManager({
    env: () => ({ ...(process.env as Record<string, string>), AGENT_GO: join(signals, 'go'), AGENT_LATER: join(signals, 'later'), AGENT_KIND: kind }),
    agents: () => [agent],
    hooks: {} as never,
    workspaceRoot: () => cwd,
    emit: () => undefined,
    quietAfterSec: () => 2,
    createWorktree: () => Promise.reject(new Error('not used')),
    steps: {
      start: (id, kind, folder, label, maybe) => c.stepStart(id, kind, folder, label, maybe).catch(() => undefined),
      answered: (id) => c.stepAnswered(id),
      end: (id, unanswered, missedEnd) => c.stepEnd(id, unanswered, missedEnd).catch(() => undefined),
      relabel: (id, label) => c.relabelStep(id, label),
      unprotected: (id, reason) => c.markUnprotected(id, reason)
    }
  })
  open.push(async () => {
    manager.disposeAll()
    await c.quit()
  })
  const read = (name: string): string | null => (existsSync(join(cwd, name)) ? readFileSync(join(cwd, name), 'utf8') : null)
  const there = (name: string): Promise<unknown> => vi.waitUntil(() => read(name) !== null, { timeout: 15_000, interval: 20 })
  /** No step is open or being saved, in one pane or in both. */
  const saved = (id?: string): Promise<unknown> =>
    vi.waitUntil(() => ![...c['regs']].some((reg) => id === undefined || reg.sessionId === id), { timeout: 20_000, interval: 20 })
  const pane = async () => {
    const { id } = await manager.create({ agent: kind, cols: 80, rows: 24, cwd })
    const write = (data: string): void => manager.write(id, data)
    const writeAndWait = (data: string): Promise<void> => new Promise((delivered) => manager.write(id, data, true, { delivered }))
    const type = async (text: string): Promise<void> => {
      for (const key of text) {
        write(key)
        await wait(15)
      }
    }
    const send = async (text: string): Promise<void> => {
      await type(text)
      write('\r')
    }
    await vi.waitUntil(() => manager.screenText(id).includes('hello'), { timeout: 15_000 })
    await wait(300)
    return { id, write, writeAndWait, type, send, resize: (cols: number) => manager.resize(id, cols, 24), text: () => manager.screenText(id), state: () => manager.get(id)!.status.state }
  }
  const a = await pane()
  const b = await pane()
  return { a, b, c, cwd, read, there, saved, signal: (name: 'go' | 'later') => writeFileSync(join(signals, name), '') }
}
type Two = Awaited<ReturnType<typeof two>>

/**
 * The last prompt of pane B is `first`. Then agent A makes a1, the user does something in pane B, and A makes a2. A's step must
 * be a shared one, and nothing of B may be gone after the try to roll it back.
 */
async function refused(first: string, use: (t: Two) => Promise<void> | void, file: string | null): Promise<void> {
  const t = await two()
  await t.a.send('make a0')
  await t.there('a0')
  await t.b.send(first)
  await wait(200)
  await t.saved()
  await t.a.send('hold a1 a2')
  await t.there('a1')
  await wait(200)
  await use(t)
  if (file) await t.there(file)
  await wait(300)
  t.signal('go')
  await t.there('a2')
  await wait(200)
  await t.saved()
  const step = t.c.project(t.cwd).find((s) => s.label === 'hold a1 a2')!
  expect(step.shared).toBe(true)
  expect((await t.c.rollback(step.id)).refused).toBeTruthy()
  expect(['a1', 'a2', ...(file ? [file] : [])].map((name) => t.read(name))).not.toContain(null)
}

const asked = (t: Two): Promise<unknown> => vi.waitUntil(() => t.b.state() === 'waiting', { timeout: 15_000, interval: 20 })

describe('while agent A works, its step is shared when the agent in the other pane', () => {
  it.concurrent.each<[string, string, (t: Two) => Promise<void> | void]>([
    ['takes a y for a yes', 'on y b1', (t) => t.b.write('y')],
    ['takes a number for a choice from a menu', 'menu 1 b1', (t) => t.b.write('1')],
    ['takes a key that prints nothing for a yes', 'on ctrl-y b1', (t) => t.b.write('\x19')],
    ['goes on by itself while the user writes there', 'later b1', async (t) => {
      await t.b.type('a new')
      t.signal('later')
      await t.b.type(' thought')
    }],
    ['goes on by itself right after a key', 'later b1', async (t) => {
      t.signal('later')
      for (let i = 0; i < 20 && t.read('b1') === null; i++) await t.b.type('x')
      await t.b.type('x')
    }],
    ['gets a prompt', 'nothing', (t) => t.b.send('make b1')],
    ['gets the answer to its question', 'dialog 1 b1', async (t) => {
      await asked(t)
      t.b.write('1')
    }],
    ['gets the answer, and the question stays on the screen', 'silent y b1', async (t) => {
      await asked(t)
      t.b.write('y')
      await wait(300)
      t.signal('later')
    }]
  ])('%s', (_, first, use) => refused(first, use, 'b1'))
})

describe('while agent A works, its step is shared as well, since nobody can tell that from the above, when the user', () => {
  it.concurrent.each<[string, (t: Two) => Promise<void> | void]>([
    ['writes there and does not send it', (t) => t.b.type('a new thought')],
    ['pastes something', (t) => t.b.write('\x1b[200~a new thought\x1b[201~')],
    ['clicks into the other pane', (t) => t.b.write('\x1b[I')],
    ['scrolls there', (t) => t.b.write('\x1b[<64;10;10M')],
    ['presses an arrow key', (t) => t.b.write('\x1b[A')],
    ['changes the size of the pane', (t) => t.b.resize(100)],
    ['presses Enter on an empty line', (t) => t.b.write('\r')],
    ['sends a command that changes nothing', (t) => t.b.send('/status')]
  ])('%s', (_, use) => refused('nothing', use, null))
})

it('a prompt written there after agent A is done takes nothing from it', async () => {
  const t = await two()
  await t.a.send('make a1')
  await t.there('a1')
  await wait(200)
  await t.saved()
  await t.b.send('make b1')
  await t.there('b1')
  await wait(200)
  await t.saved()
  expect(t.c.project(t.cwd).map((s) => [s.label, s.shared === true, s.files.map((f) => f.path)])).toEqual([
    ['make b1', false, ['b1']],
    ['make a1', false, ['a1']]
  ])
})

describe('while agent A works, its step is its own when the user answers nothing in the other pane, which asks something, but', () => {
  it.concurrent.each<[string, string, string]>([
    ['clicks into it', 'dialog 1 b1', '\x1b[<0;10;10M'],
    ['presses Tab', 'dialog 1 b1', '\t'],
    ['presses a letter', 'dialog 1 b1', 'j'],
    ['presses a number that is no choice', 'dialog 1 b1', '7'],
    ['presses a letter at a question that nobody knows', 'silent y b1', 'x']
  ])('%s', async (_, first, key) => {
    const t = await two(key.startsWith('\x1b[<') ? 'opencode' : 'gemini')
    await t.b.send(first)
    await asked(t)
    await t.saved()
    await t.a.send('hold a1 a2')
    await t.there('a1')
    await wait(200)
    // The checkpoint registers asynchronously. Wait for the key to reach the terminal before checking that its step is over.
    await t.b.writeAndWait(key)
    // A dialog that is known stands there as before, so nobody asks who changed what. For another one nothing may change meanwhile.
    if (first.startsWith('dialog')) await wait(300)
    else await t.saved(t.b.id)
    t.signal('go')
    await t.there('a2')
    await wait(200)
    await t.saved()
    expect(t.b.state()).toBe('waiting')
    const steps = t.c.project(t.cwd)
    expect(steps.map((s) => [s.label, s.shared === true])).toEqual([['hold a1 a2', false]])
    expect((await t.c.rollback(steps[0]!.id)).verified).toBe(true)
    expect(['a1', 'a2'].map(t.read)).toEqual([null, null])
  })
})
