// The foreground process name of a pane's terminal, from node-pty's process property.

import { expect, it, vi } from 'vitest'
import type { DetectedAgent } from '../shared/types'
import { SessionManager } from './sessions'

vi.mock('@lydell/node-pty', () => ({
  spawn: () => ({
    pid: 123,
    process: 'zsh',
    onData: () => {},
    onExit: () => {},
    kill: () => {},
    write: () => {},
    resize: () => {}
  })
}))

function makeManager(ptyProcess: string | null) {
  vi.resetModules()
  vi.doMock('@lydell/node-pty', () => ({
    spawn: () => ({
      pid: 123,
      process: ptyProcess,
      onData: () => {},
      onExit: () => {},
      kill: () => {},
      write: () => {},
      resize: () => {}
    })
  }))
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
  const manager = makeManager('zsh')
  const { id } = await manager.create({ agent: 'shell', cols: 80, rows: 24 })
  expect(manager.foregroundProcess(id)).toBe('zsh')
  manager.disposeAll()
})

it('returns null for a session that does not exist', () => {
  const manager = makeManager('zsh')
  expect(manager.foregroundProcess('missing')).toBeNull()
  manager.disposeAll()
})

it('returns null when the pty process name is empty', async () => {
  const manager = makeManager('')
  const { id } = await manager.create({ agent: 'shell', cols: 80, rows: 24 })
  expect(manager.foregroundProcess(id)).toBeNull()
  manager.disposeAll()
})

it('returns null when the pty has exited', async () => {
  const manager = makeManager('zsh')
  const { id } = await manager.create({ agent: 'shell', cols: 80, rows: 24 })
  manager.remove(id)
  expect(manager.foregroundProcess(id)).toBeNull()
  manager.disposeAll()
})
