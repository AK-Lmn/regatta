// The foreground process name of a pane's terminal, from node-pty's process property.

import { expect, it, vi } from 'vitest'
import type { DetectedAgent } from '../shared/types'

// The mock reads the current value from this variable, so each test can set its own.
let mockProcess: string | null = 'zsh'

vi.mock('@lydell/node-pty', () => ({
  spawn: () => ({
    pid: 123,
    get process() { return mockProcess ?? '' },
    onData: () => {},
    onExit: () => {},
    kill: () => {},
    write: () => {},
    resize: () => {}
  })
}))

import { SessionManager } from './sessions'

function makeManager(): SessionManager {
  const agent = {
    kind: 'shell',
    name: 'Terminal',
    short: 'sh',
    command: 'sh',
    args: [],
    monogram: 'T',
    color: '#000000',
    signals: 'output',
    installed: true,
    path: '/bin/sh',
    version: null
  } as DetectedAgent
  return new SessionManager({
    env: () => ({}),
    agents: () => [agent],
    hooks: {} as never,
    workspaceRoot: () => '/tmp',
    emit: () => undefined,
    quietAfterSec: () => 60,
    createWorktree: async () => {
      throw new Error('unused')
    }
  })
}

it('returns the foreground process name from the pty', async () => {
  mockProcess = 'zsh'
  const manager = makeManager()
  const { id } = await manager.create({ agent: 'shell', cols: 80, rows: 24 })
  expect(manager.foregroundProcess(id)).toBe('zsh')
  manager.disposeAll()
})

it('returns null for a session that does not exist', () => {
  mockProcess = 'zsh'
  const manager = makeManager()
  expect(manager.foregroundProcess('missing')).toBeNull()
  manager.disposeAll()
})

it('returns null when the pty process name is empty', async () => {
  mockProcess = ''
  const manager = makeManager()
  const { id } = await manager.create({ agent: 'shell', cols: 80, rows: 24 })
  expect(manager.foregroundProcess(id)).toBeNull()
  manager.disposeAll()
})

it('returns null when the pty has exited', async () => {
  mockProcess = 'zsh'
  const manager = makeManager()
  const { id } = await manager.create({ agent: 'shell', cols: 80, rows: 24 })
  manager.remove(id)
  expect(manager.foregroundProcess(id)).toBeNull()
  manager.disposeAll()
})
