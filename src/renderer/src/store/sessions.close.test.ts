import { beforeEach, expect, it, vi } from 'vitest'
import type { SessionInfo, SessionState } from '@shared/types'

const invoke = vi.hoisted(() => vi.fn(async () => undefined))
const confirm = vi.hoisted(() => vi.fn(() => true))

vi.mock('../lib/bridge', () => ({ bridge: { invoke, on: () => () => undefined } }))
vi.mock('../terminal/registry', () => ({
  disposeTerminal: () => undefined,
  ensureTerminal: () => undefined,
  terminalSize: () => ({ cols: 80, rows: 24 }),
  writeToTerminal: () => undefined
}))
vi.stubGlobal('window', { confirm })

import { useSessions } from './sessions'

function session(id: string, state: SessionState): SessionInfo {
  return {
    id,
    agent: 'claude',
    title: id,
    cwd: '/work/regatta',
    command: 'claude',
    args: [],
    createdAt: 0,
    pid: 1,
    status: { state, since: 0, reason: state, source: 'output' },
    exitCode: null,
    signals: 'hooks',
    worktree: null,
    branch: null,
    limit: null,
    transcriptPath: null,
    account: null
  }
}

beforeEach(() => {
  invoke.mockClear()
  confirm.mockClear()
  confirm.mockReturnValue(true)
})

it.each(['working', 'waiting', 'starting', 'quiet'] as SessionState[])(
  'asks before closing a pane whose agent is %s',
  async (state) => {
    useSessions.setState({ sessions: { a: session('a', state) } as never })
    confirm.mockReturnValue(false)
    await useSessions.getState().removeSession('a')
    expect(confirm).toHaveBeenCalledWith('Close this pane? The agent stops running.')
    expect(invoke).not.toHaveBeenCalledWith('session:remove', 'a')
  }
)

it.each(['working', 'waiting', 'starting', 'quiet'] as SessionState[])(
  'closes a %s pane when the user confirms',
  async (state) => {
    useSessions.setState({ sessions: { a: session('a', state) } as never })
    confirm.mockReturnValue(true)
    await useSessions.getState().removeSession('a')
    expect(confirm).toHaveBeenCalledWith('Close this pane? The agent stops running.')
    expect(invoke).toHaveBeenCalledWith('session:remove', 'a')
  }
)

it.each(['idle', 'done', 'failed'] as SessionState[])('closes a %s pane at once, without a question', async (state) => {
  useSessions.setState({ sessions: { a: session('a', state) } as never })
  await useSessions.getState().removeSession('a')
  expect(confirm).not.toHaveBeenCalled()
  expect(invoke).toHaveBeenCalledWith('session:remove', 'a')
})

it('closes a pane the store does not know about without a question', async () => {
  useSessions.setState({ sessions: {} as never })
  await useSessions.getState().removeSession('missing')
  expect(confirm).not.toHaveBeenCalled()
  expect(invoke).toHaveBeenCalledWith('session:remove', 'missing')
})

it.each(['quiet', 'starting'] as SessionState[])('closes a plain Terminal that is %s without a question', async (state) => {
  useSessions.setState({ sessions: { a: { ...session('a', state), agent: 'shell' } } as never })
  await useSessions.getState().removeSession('a')
  expect(confirm).not.toHaveBeenCalled()
  expect(invoke).toHaveBeenCalledWith('session:remove', 'a')
})

it('asks before closing a plain Terminal whose command is running', async () => {
  useSessions.setState({ sessions: { a: { ...session('a', 'working'), agent: 'shell' } } as never })
  confirm.mockReturnValue(false)
  await useSessions.getState().removeSession('a')
  expect(invoke).not.toHaveBeenCalled()
})
