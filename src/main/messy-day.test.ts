// One long, messy day: panes in two projects, driven through the real sessions, hook server, checkpoints and settings, with
// invented agent programs in real terminals. Every test goes on where the one before it stopped.

import { execFileSync } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { CheckpointStep } from '../shared/checkpoints'
import type { AgentKind, DetectedAgent, SessionState } from '../shared/types'
import { Checkpoints } from './checkpoints'
import { HookServer } from './hooks'
import { SessionManager } from './sessions'

vi.mock('electron', () => ({ Notification: class {} }))
const { Notifier } = await import('./notifier')

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 })

/** What both programs share. A prompt is "<what> <file>"; most of them write that file first. */
const COMMON = String.raw`
const { appendFileSync } = require('node:fs')
const { spawn } = require('node:child_process')
const say = (text) => process.stdout.write(text.replace(/\n/g, '\r\n'))
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
let keys = [], onKey = null
process.stdin.setRawMode(true)
process.stdin.on('data', (chunk) => { keys.push(...chunk.toString()); onKey?.() })
const key = async () => { while (!keys.length) await new Promise((r) => (onKey = r)); return keys.shift() }
/** Until one of these keys comes. */
const spin = async (label, until) => {
  for (let s = 0; ; s++) {
    if (keys.some((k) => until.includes(k))) return void (keys = [])
    say('\r\x1b[2K' + label.replace('%', s))
    await wait(100)
  }
}
const line = async () => {
  let text = ''
  for (;;) {
    const k = await key()
    if (k === '\r') return text
    if (k === '\x03') process.exit(130)
    text += k
    say(k)
  }
}
`
/**
 * Behaves as the documentation of Claude Code 2.1.358 says (code.claude.com/docs/en/hooks): Stop runs when it has finished,
 * Interrupt instead of it after Escape, and StopFailure after an error of the server.
 */
const CLAUDE = `${COMMON}
const { hooks } = JSON.parse(process.argv[process.argv.indexOf('--settings') + 1])
const hook = async (event, more = {}) => {
  for (const { hooks: list } of hooks[event] ?? []) for (const { command } of list) {
    await new Promise((done) => {
      const child = spawn('sh', ['-c', command], { stdio: ['pipe', 'ignore', 'ignore'] })
      child.on('close', done)
      child.stdin.end(JSON.stringify({ hook_event_name: event, ...more }))
    })
  }
}
const rule = '─'.repeat(60)
const write = async (file) => {
  await hook('PreToolUse', { tool_name: 'Write' })
  appendFileSync(file, 'by claude\\n')
  await hook('PostToolUse', { tool_name: 'Write' })
}
void (async () => {
  await hook('SessionStart')
  for (;;) {
    say('\\n' + rule + '\\n❯ \\n' + rule + '\\n  ? for shortcuts\\n')
    const prompt = await line()
    const [what, file] = prompt.split(' ')
    say('\\n\\n')
    await hook('UserPromptSubmit', { prompt })
    if (what === 'ask' || what === 'odd') {
      say('Something needs you\\n')
      await hook('Notification', what === 'ask' ? { notification_type: 'permission_prompt', message: 'Claude needs your permission' } : { notification_type: 'made_up_next_year', message: 'Something new' })
      await key()
    }
    await write(file)
    if (what === 'slow') {
      await spin('✻ Thinking… (%s · esc to interrupt)', ['\\x1b'])
      say('\\n  ⎿  Interrupted · What should Claude do instead?\\n')
      await hook('Interrupt', { source: 'user', reason: 'stop', via: 'terminal' })
    } else if (what === 'offline') {
      say('  ⎿  API Error: Unable to connect to API\\n')
      await hook('StopFailure', { error: 'unknown' })
    } else {
      say('Done.\\n')
      await hook('Stop')
    }
  }
})()
`
/** An agent that reports nothing, so that only its screen tells what it does. */
const PLAIN = `${COMMON}
void (async () => {
  for (;;) {
    say('\\n> ')
    const [what, file] = (await line()).split(' ')
    say('\\n')
    if (what === 'ask') {
      say('Allow this change? (y/n) ')
      await key()
      say('\\r\\x1b[2K')
    }
    appendFileSync(file, 'by the plain agent\\n')
    if (what === 'fail') process.exit(3)
    if (what === 'slow') await spin('⠋ Working… (%s, esc to cancel)', ['\\x1b'])
    if (what === 'offline') {
      say('⠋ Fetching…')
      await wait(300)
      say('\\nError: getaddrinfo ENOTFOUND example.invalid\\n')
    }
    if (what === 'flood') for (let i = 0; i < 400; i++) if (!process.stdout.write(('a line of a long log '.repeat(4) + '\\r\\n').repeat(1000))) await new Promise((r) => process.stdout.once('drain', r))
    say('done\\n')
  }
})()
`

const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
const HOUR = 3_600_000

describe('one messy day', () => {
  let world: string
  const at = (...parts: string[]): string => join(world, ...parts)
  const git = (cwd: string, ...args: string[]): string => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()

  /** How far the clock of the computer is from the real time. */
  let ahead = 0
  const realNow = Date.now

  let hooks: HookServer
  let sessions: SessionManager
  let checkpoints: Checkpoints
  let told: string[] = []
  /** Ends the copy of the app that runs as a crash does: nothing more is written down. */
  let crash: () => void

  const openCheckpoints = (): Checkpoints => new Checkpoints({ baseDir: () => at('store'), emitChanged: () => undefined, log: () => undefined })

  /** As src/main/index.ts puts them together. */
  async function openApp(): Promise<void> {
    checkpoints = openCheckpoints()
    const mine = checkpoints
    let runs = true
    crash = () => {
      runs = false
      mine.stop()
      hooks.stop()
    }
    hooks = new HookServer((id, event, payload) => sessions.onHook(id, event, payload))
    await hooks.start()
    const agent = (kind: AgentKind, signals: DetectedAgent['signals'], script: string): DetectedAgent => ({
      kind, name: kind, short: kind, command: kind, args: [at(script)], monogram: 'X', color: '#000000', signals, installed: true, path: process.execPath, version: '2.1.358 (Claude Code)'
    })
    const last = new Map<string, SessionState>()
    const notifier = new Notifier(
      { prefs: () => ({ notifications: true }), session: (id) => sessions.get(id), windowFocused: () => false, focusSession: () => undefined },
      ({ title }) => ({ show: () => void told.push(title), onclick: null })
    )
    sessions = new SessionManager({
      env: () => ({ ...(process.env as Record<string, string>), HOME: at('home') }),
      agents: () => [agent('claude', 'hooks', 'claude.cjs'), agent('grok', 'output', 'plain.cjs')],
      hooks,
      workspaceRoot: () => at('one'),
      emit: (channel, payload) => {
        if (channel !== 'session:status') return
        const { id, status } = payload as { id: string; status: NonNullable<ReturnType<SessionManager['get']>>['status'] }
        const before = last.get(id)
        notifier.onStatus(id, status, before ? { ...status, state: before } : null)
        last.set(id, status.state)
      },
      quietAfterSec: () => 2,
      createWorktree: () => Promise.reject(new Error('not used')),
      steps: {
        prepare: (id, cwd) => void mine.prepare(id, cwd),
        release: (id) => mine.release(id),
        start: (id, kind, cwd, label) => mine.stepStart(id, kind, cwd, label).catch(() => undefined),
        end: (id) => (runs ? mine.stepEnd(id).catch(() => undefined) : undefined),
        relabel: (id, label) => mine.relabelStep(id, label),
        unprotected: (id, reason) => mine.markUnprotected(id, reason)
      }
    })
  }

  beforeAll(async () => {
    world = realpathSync(mkdtempSync(join(tmpdir(), 'regatta-day-')))
    vi.spyOn(Date, 'now').mockImplementation(() => realNow() + ahead)
    for (const dir of ['home', 'store', 'one', 'two']) mkdirSync(at(dir))
    writeFileSync(at('claude.cjs'), CLAUDE)
    writeFileSync(at('plain.cjs'), PLAIN)
    for (const project of ['one', 'two']) {
      git(at(project), 'init', '-q', '-b', 'main')
      writeFileSync(at(project, 'notes.md'), 'morning\n')
      git(at(project), 'add', '.')
      git(at(project), 'commit', '-qm', 'first')
    }
    await openApp()
  })

  afterAll(async () => {
    sessions?.disposeAll()
    await checkpoints?.quit()
    hooks?.stop()
    vi.restoreAllMocks()
    rmSync(world, { recursive: true, force: true })
  })

  interface Pane {
    id: string
    cwd: string
  }
  const state = (pane: Pane): SessionState => sessions.get(pane.id)!.status.state
  const file = (pane: Pane, name: string): string | null => (existsSync(join(pane.cwd, name)) ? readFileSync(join(pane.cwd, name), 'utf8') : null)

  async function open(kind: AgentKind, project: string): Promise<Pane> {
    const { id } = await sessions.create({ agent: kind, cols: 90, rows: 30, cwd: at(project) })
    await vi.waitUntil(() => state({ id, cwd: '' }) === 'idle', { timeout: 15_000 })
    return { id, cwd: at(project) }
  }

  /** Sends the prompt and waits until the agent has written its file, or for `until`. */
  async function send(pane: Pane, prompt: string, until?: () => boolean): Promise<void> {
    sessions.write(pane.id, prompt)
    await wait(60)
    sessions.write(pane.id, '\r')
    const name = prompt.split(' ')[1]!
    await vi.waitUntil(until ?? (() => file(pane, name) !== null), { timeout: 15_000 })
  }

  const ready = (pane: Pane): Promise<unknown> => vi.waitUntil(() => ['idle', 'quiet'].includes(state(pane)), { timeout: 10_000 })
  const steps = (pane: Pane, from = checkpoints): CheckpointStep[] => from.list(pane.id)
  const stepOf = async (pane: Pane, label: string): Promise<CheckpointStep> => {
    await vi.waitUntil(() => steps(pane).some((s) => s.label === label && s.endedAt > 0), { timeout: 10_000 }).catch(() => undefined)
    const found = steps(pane).find((s) => s.label === label)
    if (!found) throw new Error(`no step "${label}", only ${JSON.stringify(steps(pane).map((s) => s.label))}`)
    return found
  }
  const paths = (step: CheckpointStep): string[] => step.files.map((f) => f.path)

  let one: Pane[]
  let two: Pane[]

  it('9:00 six panes in two projects, a turn in each', async () => {
    one = [await open('claude', 'one'), await open('grok', 'one'), await open('grok', 'one')]
    two = [await open('claude', 'two'), await open('grok', 'two'), await open('grok', 'two')]
    for (const [i, pane] of [...one, ...two].entries()) {
      await send(pane, `write morning-${i}`)
      await ready(pane)
      const step = await stepOf(pane, `write morning-${i}`)
      expect(paths(step)).toEqual([`morning-${i}`])
      expect(step.blockedReason).toBeUndefined()
    }
  })

  it('9:30 Escape ends a turn of Claude Code, and what the person writes after it is theirs', async () => {
    const [claude, other] = one as [Pane, Pane]
    await send(claude, 'slow stopped.txt')
    await vi.waitUntil(() => state(claude) === 'working')
    sessions.write(claude.id, '\x1b')
    await vi.waitUntil(() => sessions.screenText(claude.id).includes('Interrupted'))
    await vi.waitUntil(() => state(claude) !== 'working', { timeout: 8000 })
    expect(paths(await stepOf(claude, 'slow stopped.txt'))).toEqual(['stopped.txt'])
    // The other agent has long been done, and this one does nothing any more.
    expect((await checkpoints.rollback((await stepOf(other, 'write morning-1')).id)).refused).toBeUndefined()
    expect((await checkpoints.redo((await stepOf(other, 'write morning-1')).id)).refused).toBeUndefined()

    appendFileSync(join(claude.cwd, 'notes.md'), 'by hand after the stop\n')
    await send(claude, 'write after-stop.txt')
    const next = await stepOf(claude, 'write after-stop.txt')
    expect(paths(next)).toEqual(['after-stop.txt'])
    await checkpoints.rollback(next.id)
    expect(file(claude, 'notes.md')).toBe('morning\nby hand after the stop\n')
    expect(file(claude, 'after-stop.txt')).toBeNull()
  })

  it('9:45 the server cannot be reached: the turn of Claude Code ends, and is a step of its own', async () => {
    const claude = two[0]!
    await send(claude, 'offline no-net.txt')
    await vi.waitUntil(() => sessions.screenText(claude.id).includes('API Error'))
    await vi.waitUntil(() => state(claude) !== 'working', { timeout: 8000 })
    expect(paths(await stepOf(claude, 'offline no-net.txt'))).toEqual(['no-net.txt'])
    await send(claude, 'write back.txt')
    expect(paths(await stepOf(claude, 'write back.txt'))).toEqual(['back.txt'])
  })

  it('10:00 the network is gone: the turn ends and is a step', async () => {
    const plain = two[1]!
    await send(plain, 'offline plain-no-net.txt')
    await ready(plain)
    const step = await stepOf(plain, 'offline plain-no-net.txt')
    expect(paths(step)).toEqual(['plain-no-net.txt'])
    expect((await checkpoints.rollback(step.id)).verified).toBe(true)
    expect(file(plain, 'plain-no-net.txt')).toBeNull()
  })

  it('11:00 questions wait through a sleep of six hours, also one of a kind nobody knows yet', async () => {
    const [claude, plain] = two as [Pane, Pane]
    await send(claude, 'odd odd.txt', () => state(claude) === 'waiting')
    await send(one[1]!, 'ask asked.txt', () => state(one[1]!) === 'waiting')
    ahead += 6 * HOUR
    await wait(2500)
    expect([state(claude), state(one[1]!)]).toEqual(['waiting', 'waiting'])
    // A pane at work before the sleep is not idle after it.
    await send(one[2]!, 'slow asleep.txt')
    ahead += 6 * HOUR
    await wait(1500)
    expect(['working', 'quiet']).toContain(state(one[2]!))
    // An agent that waits in one project holds up nothing in the other.
    sessions.write(claude.id, '1')
    await vi.waitUntil(() => file(claude, 'odd.txt') !== null)
    await vi.waitUntil(() => state(claude) === 'idle')
    expect(paths(await stepOf(claude, 'odd odd.txt'))).toEqual(['odd.txt'])
    expect((await checkpoints.rollback((await stepOf(plain, 'write morning-4')).id)).verified).toBe(true)
    sessions.write(one[2]!.id, '\x1b')
    await ready(one[2]!)
    sessions.write(one[1]!.id, 'y')
    await vi.waitUntil(() => file(one[1]!, 'asked.txt') !== null)
    await ready(one[1]!)
  })

  it('12:00 an agent fails, and a pane is closed while it works: what they wrote is in a step', async () => {
    const failing = await open('grok', 'two')
    await send(failing, 'fail broken.txt')
    await vi.waitUntil(() => state(failing) === 'failed')
    expect(paths(await stepOf(failing, 'fail broken.txt'))).toEqual(['broken.txt'])
    const closed = await open('claude', 'two')
    await send(closed, 'slow half.txt')
    await wait(200)
    sessions.remove(closed.id)
    const step = await stepOf(closed, 'slow half.txt')
    expect(paths(step)).toEqual(['half.txt'])
    expect((await checkpoints.rollback(step.id)).verified).toBe(true)
    expect(file(closed, 'half.txt')).toBeNull()
  })

  it('13:00 thirty megabytes of output: the other panes go on, and the end is seen', async () => {
    const [noisy, plain] = [two[1]!, two[2]!]
    await send(noisy, 'flood flood.txt')
    await send(plain, 'write beside.txt')
    await vi.waitUntil(() => state(noisy) === 'idle', { timeout: 40_000 })
    await ready(plain)
    expect(sessions.screenText(noisy.id)).toContain('done')
  })

  it('14:00 the clock is set back twelve hours: a turn still ends, and the person is still told', async () => {
    const [claude, plain] = one as [Pane, Pane]
    await send(claude, 'ask before-clock.txt', () => state(claude) === 'waiting')
    ahead -= 12 * HOUR
    told = []
    sessions.write(claude.id, '1')
    await vi.waitUntil(() => state(claude) === 'idle')
    await send(claude, 'ask after-clock.txt', () => state(claude) === 'waiting')
    expect(told).toEqual(['Claude Code needs you'])
    sessions.write(claude.id, '1')
    await vi.waitUntil(() => state(claude) === 'idle')
    // Before the next agent begins: two steps at once are nobody's to roll back.
    const step = await stepOf(claude, 'ask after-clock.txt')
    await send(plain, 'write plain-clock.txt')
    await vi.waitUntil(() => steps(plain).some((s) => paths(s).includes('plain-clock.txt')), { timeout: 10_000 })
    expect((await checkpoints.rollback(step.id)).verified).toBe(true)
  })

  it('15:00 a merge that is not finished stays as it is through a turn and its roll back', async () => {
    const cwd = at('two')
    git(cwd, 'add', '-A')
    git(cwd, 'commit', '-qm', 'morning')
    git(cwd, 'switch', '-qc', 'side')
    writeFileSync(join(cwd, 'notes.md'), 'side\n')
    git(cwd, 'commit', '-qam', 'side')
    git(cwd, 'switch', '-q', 'main')
    writeFileSync(join(cwd, 'notes.md'), 'main\n')
    git(cwd, 'commit', '-qam', 'main')
    expect(() => git(cwd, 'merge', 'side')).toThrow()
    const before = [git(cwd, 'ls-files', '-u'), git(cwd, 'rev-parse', 'MERGE_HEAD'), readFileSync(join(cwd, 'notes.md'), 'utf8')]
    await send(two[1]!, 'write notes.md', () => readFileSync(join(cwd, 'notes.md'), 'utf8').includes('plain agent'))
    await ready(two[1]!)
    expect((await checkpoints.rollback((await stepOf(two[1]!, 'write notes.md')).id)).verified).toBe(true)
    expect([git(cwd, 'ls-files', '-u'), git(cwd, 'rev-parse', 'MERGE_HEAD'), readFileSync(join(cwd, 'notes.md'), 'utf8')]).toEqual(before)
    git(cwd, 'merge', '--abort')
    git(cwd, 'branch', '-D', 'side')
  })

  it('16:00 the project is renamed and gets its name back', async () => {
    const plain = one[2]!
    const step = await stepOf(plain, 'write morning-2')
    renameSync(at('one'), at('one-old'))
    expect((await checkpoints.rollback(step.id)).refused).toMatch(/cannot be read|not the one/)
    renameSync(at('one-old'), at('one'))
    expect((await checkpoints.rollback(step.id)).verified).toBe(true)
    expect((await checkpoints.redo(step.id)).verified).toBe(true)
  })

  it('17:00 Regatta is killed in the middle of a turn: the new one has all steps, and says that this turn is none', async () => {
    const plain = one[1]!
    await send(plain, 'slow killed.txt')
    await wait(500)
    const known = one.flatMap((pane) => steps(pane).map((s) => s.id))
    crash()
    sessions.disposeAll()
    await openApp()
    const listed = checkpoints.project(at('one'))
    expect(listed.map((s) => s.id)).toEqual(expect.arrayContaining(known))
    expect(listed.find((s) => s.label === 'slow killed.txt')).toMatchObject({ files: [], failed: expect.stringContaining('Regatta ended before this turn was saved') })
    const again = await open('grok', 'one')
    await send(again, 'write evening.txt')
    await ready(again)
    expect((await checkpoints.rollback((await stepOf(again, 'write evening.txt')).id)).verified).toBe(true)
    expect(file(again, 'killed.txt')).toBe('by the plain agent\n')
  })

  it('18:00 nothing a person wrote is gone', () => {
    expect(readFileSync(at('one', 'notes.md'), 'utf8')).toBe('morning\nby hand after the stop\n')
    expect(readFileSync(at('two', 'notes.md'), 'utf8')).toBe('main\n')
  })
})
