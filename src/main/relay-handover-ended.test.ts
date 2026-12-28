// The handover note when the new agent ends mid-handover: the pane says what happened, the brief stays
// copyable, and nothing is sent twice. Drives the real SessionManager and RelayService against
// scripts/fake-agent.mjs in a real terminal, so the process exit is real too.

import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, describe, expect, it, vi } from 'vitest'
import type { AgentKind, DetectedAgent } from '../shared/types'
import { RelayService } from './relay-service'
import { SessionManager } from './sessions'

vi.setConfig({ testTimeout: 60_000 })

/** The pretend agent of scripts/, run with node like every other agent CLI in the tests. */
const FAKE_AGENT = fileURLToPath(new URL('../../scripts/fake-agent.mjs', import.meta.url))

const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
const made: string[] = []
const open: (() => Promise<void>)[] = []

function temp(): string {
  const dir = mkdtempSync(join(tmpdir(), 'regatta-handover-ended-'))
  made.push(dir)
  return dir
}

afterAll(async () => {
  await Promise.all(open.map((close) => close()))
  for (const dir of made) rmSync(dir, { recursive: true, force: true })
})

/**
 * A pane at its limit (aider) and a relay ready to hand over to a new pane that runs scripts/fake-agent.mjs.
 * With `holdEnterOf`, the opening checkpoint of that agent's pane never finishes until `releaseStart` is
 * called, so its Enter waits in the input queue instead of racing a timer.
 */
async function setup(opts: { holdEnterOf?: AgentKind } = {}) {
  const base = temp()
  let releaseStart: (() => void) | null = null
  const agent = (kind: AgentKind): DetectedAgent =>
    ({ kind, name: kind, short: kind, command: kind, args: [FAKE_AGENT], monogram: 'T', color: '#000000', signals: 'output', installed: true, path: process.execPath, version: null }) as DetectedAgent
  const manager = new SessionManager({
    env: () => ({ ...(process.env as Record<string, string>) }),
    agents: () => (['aider', 'grok', 'fake'] as AgentKind[]).map(agent),
    hooks: {} as never,
    workspaceRoot: () => base,
    emit: () => undefined,
    quietAfterSec: () => 1,
    createWorktree: () => Promise.reject(new Error('not used')),
    stepCeilingMs: 60_000,
    steps: opts.holdEnterOf
      ? {
          start: (_id, of) => (of === opts.holdEnterOf ? new Promise<void>((done) => { releaseStart = done }) : Promise.resolve()),
          end: () => Promise.resolve()
        }
      : undefined
  })
  open.push(() => {
    releaseStart?.()
    manager.disposeAll()
    return Promise.resolve()
  })
  const cwd = temp()
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd })
  writeFileSync(join(cwd, 'note.txt'), 'one\n')
  execFileSync('git', ['add', 'note.txt'], { cwd })
  execFileSync('git', ['-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'init'], { cwd })
  const old = await manager.create({ agent: 'aider', cols: 80, rows: 40, cwd })
  // A fresh pty is in canonical mode, which turns \r into \n, and the stand-in flattens \n into a space:
  // typed before the agent's raw mode, a line never submits. Its bracketed paste mark comes after raw mode.
  await vi.waitUntil(() => manager.pasteReady(old.id), { timeout: 15_000, interval: 50 })
  manager.write(old.id, 'limit\r')
  await vi.waitUntil(() => manager.get(old.id)?.limit, { timeout: 15_000, interval: 50 })
  const relay = new RelayService({ sessions: manager, emitLimit: () => undefined })
  return { manager, relay, oldId: old.id, releaseStart: () => releaseStart?.() }
}

/** The brief without its blanks: a terminal row can end inside a word. */
const flat = (text: string): string => text.replace(/\s+/g, '')

describe.concurrent('a handover whose new agent ends', () => {
  it('shows on the ended pane what happened when the agent quits while the brief is offered', async () => {
    const h = await setup()
    // Grok's input box is not known, so the brief is offered with a button and nothing is typed.
    const { id } = await h.relay.continueIn(h.oldId, 'grok')
    await vi.waitUntil(() => h.manager.get(id)?.notice?.send === true, { timeout: 15_000, interval: 50 })
    expect(flat(h.manager.screenText(id))).not.toContain('Continuingwork')
    // Same canonical-mode rule as in setup: wait for the agent's raw mode before typing quit.
    await vi.waitUntil(() => h.manager.pasteReady(id), { timeout: 15_000, interval: 50 })
    // The person types quit in the new pane; the agent exits on its own.
    h.manager.write(id, 'quit\r')
    await vi.waitUntil(() => h.manager.get(id)?.status.state === 'done', { timeout: 15_000, interval: 50 })
    await vi.waitUntil(() => h.manager.get(id)?.notice?.text.includes('had not sent it the handover brief'), { timeout: 15_000, interval: 50 })
    const notice = h.manager.get(id)?.notice
    expect(notice?.brief).toContain('Carry on from here.')
    // A dead pane takes no input, so the note offers no button that could send the brief twice.
    expect(notice?.send).toBeUndefined()
    // The old pane keeps its card, so the handover can be started again from there.
    expect(h.manager.get(h.oldId)?.limit).not.toBeNull()
    // Nothing reached the dead pane, also not through a late click.
    h.relay.sendBrief(id)
    await wait(500)
    expect(flat(h.manager.screenText(id))).not.toContain('Continuingwork')
    expect(h.manager.get(h.oldId)?.limit).not.toBeNull()
  })

  it('knows a brief the person pasted and sent, and keeps an unsent one through a restart', async () => {
    const h = await setup()
    const { id } = await h.relay.continueIn(h.oldId, 'grok')
    await vi.waitUntil(() => h.manager.get(id)?.notice?.send === true, { timeout: 15_000, interval: 50 })
    await vi.waitUntil(() => h.manager.pasteReady(id), { timeout: 15_000, interval: 50 })
    const brief = h.manager.get(id)!.notice!.brief!
    // Restarted before it was sent: the fresh pane still shows the brief to copy.
    const again = await h.manager.restart(id)
    expect(again.notice).toMatchObject({ brief })
    // In another pane the person pastes it, as the terminal does with a copy, and presses Enter.
    const second = await h.relay.continueIn(h.oldId, 'grok')
    await vi.waitUntil(() => h.manager.get(second.id)?.notice?.send === true, { timeout: 15_000, interval: 50 })
    await vi.waitUntil(() => h.manager.pasteReady(second.id), { timeout: 15_000, interval: 50 })
    const copied = h.manager.get(second.id)!.notice!.brief!
    h.manager.write(second.id, '\x1b[200~' + copied.replace(/\n/g, '\r') + '\x1b[201~')
    await wait(400)
    expect(h.manager.get(second.id)?.notice?.send).toBe(true)
    h.manager.write(second.id, '\r')
    await vi.waitUntil(() => flat(h.manager.screenText(second.id)).includes('Readingtheproject'), { timeout: 15_000, interval: 50 })
    expect(h.manager.get(second.id)?.notice).toBeUndefined()
    h.manager.kill(second.id)
    await vi.waitUntil(() => h.manager.get(second.id)?.status.state === 'failed', { timeout: 15_000, interval: 50 })
    expect(h.manager.get(second.id)?.notice).toBeUndefined()
  })

  it('keeps the brief when the person cleared the line and sent something else', async () => {
    // Regatta's own Enter waits behind the opening checkpoint, and the brief stands in the input.
    const h = await setup({ holdEnterOf: 'fake' })
    const { id } = await h.relay.continueIn(h.oldId, 'fake')
    await vi.waitUntil(() => flat(h.manager.screenText(id)).includes('Carryonfromhere.'), { timeout: 25_000, interval: 50 })
    await wait(400)
    // Ctrl-U empties the line, so the agent gets only what is typed after it.
    h.manager.write(id, '\x15')
    h.manager.write(id, 'show git status')
    h.manager.write(id, '\r')
    h.releaseStart()
    await vi.waitUntil(() => h.manager.get(id)?.notice?.text.includes('Check whether it was sent'), { timeout: 15_000, interval: 50 })
    expect(h.manager.get(id)?.notice?.brief).toContain('Carry on from here.')
    expect(h.manager.get(h.oldId)?.limit).not.toBeNull()
  })

  it('says the brief was not sent when the agent dies after the paste but before Enter', async () => {
    // The Test Agent's box is known, so the brief goes out by itself once the box has settled. Its Enter
    // waits in the input queue behind the opening checkpoint, which this test never finishes.
    const h = await setup({ holdEnterOf: 'fake' })
    const { id } = await h.relay.continueIn(h.oldId, 'fake')
    // The paste echoes into the input: it was delivered, and Enter is still on its way.
    await vi.waitUntil(() => flat(h.manager.screenText(id)).includes('Carryonfromhere.'), { timeout: 25_000, interval: 50 })
    await wait(400)
    h.manager.kill(id)
    await vi.waitUntil(() => h.manager.get(id)?.notice?.text.includes('before Enter was pressed'), { timeout: 15_000, interval: 50 })
    const notice = h.manager.get(id)?.notice
    expect(notice?.text).toContain('so it was not sent')
    expect(notice?.brief).toContain('Carry on from here.')
    expect(notice?.send).toBeUndefined()
    // Enter never reached the agent: it never started work, and the old pane keeps its card.
    await wait(500)
    expect(flat(h.manager.screenText(id))).not.toContain('Readingtheproject')
    expect(h.manager.get(h.oldId)?.limit).not.toBeNull()
    expect(h.manager.get(id)?.status.state).toBe('failed')
    h.releaseStart()
  })
})
