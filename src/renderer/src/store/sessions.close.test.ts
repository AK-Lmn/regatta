import { beforeEach, expect, it, vi } from 'vitest'
import type { SessionInfo, SessionState } from '@shared/types'

const invoke = vi.hoisted(() => vi.fn(async (channel: string) => {
  if (channel === 'prefs:get') return { confirmClosePane: false }
  if (channel === 'session:foreground') return null
  return undefined
}))
const confirm = vi.hoisted(() => vi.fn(() => true))

vi.mock('../lib/bridge', () => ({ bridge: { invoke, on: () => () => undefined } }))
vi.mock('../terminal/registry', () => ({
  disposeTerminal: () => undefined,
  ensureTerminal: () => undefined,
  terminalSize: () => ({ cols: 80, rows: 24 }),
  writeToTerminal: () => undefined
}))

// The close confirmation goes through the UI store, not window.confirm.
const setCloseConfirm = vi.hoisted(() => vi.fn())
vi.mock('./ui', () => ({
  useUi: {
    getState: () => ({
      setCloseConfirm,
      maximizedId: null,
      toggleMaximize: () => undefined
    }),
    setState: () => undefined
  }
}))

import { useSessions, shouldAskBeforeClose, mayStillWork } from './sessions'

function session(id: string, state: SessionState, overrides: Partial<SessionInfo> = {}): SessionInfo {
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
    account: null,
    ...overrides
  }
}

beforeEach(() => {
  invoke.mockClear()
  setCloseConfirm.mockClear()
  useSessions.setState({ confirmClosePane: false, sessions: {} as never })
})

// --- Point 2: draft and saving are protected ---

it('asks before closing a pane with an unsent draft, even when idle', async () => {
  const s = session('a', 'idle', { draft: true })
  const { ask, message } = await shouldAskBeforeClose(s, false)
  expect(ask).toBe(true)
  expect(message).toContain('not been sent')
})

it('asks before closing a pane that is saving, even when idle', async () => {
  const s = session('a', 'idle', { saving: true })
  const { ask, message } = await shouldAskBeforeClose(s, false)
  expect(ask).toBe(true)
  expect(message).toContain('not been sent')
})

it('mayStillWork returns true for a pane with a draft', () => {
  expect(mayStillWork(session('a', 'idle', { draft: true }))).toBe(true)
  expect(mayStillWork(session('a', 'idle', { saving: true }))).toBe(true)
})

// --- Point 1: shell quiet state checks the foreground process ---

it('asks before closing a quiet shell when the foreground is not the shell', async () => {
  invoke.mockImplementation(async (channel: string) => {
    if (channel === 'session:foreground') return 'sleep'
    return undefined
  })
  const s = session('a', 'quiet', { agent: 'shell' })
  const { ask, message } = await shouldAskBeforeClose(s, false)
  expect(ask).toBe(true)
  expect(message).toContain('sleep')
  expect(message).toContain('still running')
})

it('closes a quiet shell at once when the shell itself is in front', async () => {
  invoke.mockImplementation(async (channel: string) => {
    if (channel === 'session:foreground') return '/bin/zsh'
    return undefined
  })
  const s = session('a', 'quiet', { agent: 'shell' })
  const { ask } = await shouldAskBeforeClose(s, false)
  expect(ask).toBe(false)
})

it('closes a quiet shell at once when bash is in front', async () => {
  invoke.mockImplementation(async (channel: string) => {
    if (channel === 'session:foreground') return 'bash'
    return undefined
  })
  const s = session('a', 'quiet', { agent: 'shell' })
  const { ask } = await shouldAskBeforeClose(s, false)
  expect(ask).toBe(false)
})

it('asks before closing a quiet shell when the foreground process is unknown', async () => {
  invoke.mockImplementation(async (channel: string) => {
    if (channel === 'session:foreground') return null
    return undefined
  })
  const s = session('a', 'quiet', { agent: 'shell' })
  const { ask, message } = await shouldAskBeforeClose(s, false)
  expect(ask).toBe(true)
  expect(message).toContain('may still be running')
})

it('asks before closing a starting shell when a command runs in front', async () => {
  invoke.mockImplementation(async (channel: string) => {
    if (channel === 'session:foreground') return 'node'
    return undefined
  })
  const s = session('a', 'starting', { agent: 'shell' })
  const { ask, message } = await shouldAskBeforeClose(s, false)
  expect(ask).toBe(true)
  expect(message).toContain('node')
})

it('closes an idle shell at once without asking the foreground process', async () => {
  const s = session('a', 'idle', { agent: 'shell' })
  const { ask } = await shouldAskBeforeClose(s, false)
  expect(ask).toBe(false)
  // The foreground IPC is not called for an idle shell.
  expect(invoke).not.toHaveBeenCalledWith('session:foreground', 'a')
})

it('closes an idle shell with an unusual prompt at once', async () => {
  // An unusual prompt still reads as idle; the state alone decides.
  const s = session('a', 'idle', { agent: 'shell' })
  const { ask } = await shouldAskBeforeClose(s, false)
  expect(ask).toBe(false)
})

// --- Point 3: the preference applies at one place ---

it('asks for a done pane when the preference is on', async () => {
  const s = session('a', 'done')
  const { ask } = await shouldAskBeforeClose(s, true)
  expect(ask).toBe(true)
})

it('does not ask for a done pane when the preference is off', async () => {
  const s = session('a', 'done')
  const { ask } = await shouldAskBeforeClose(s, false)
  expect(ask).toBe(false)
})

it('asks for an idle agent pane when the preference is on', async () => {
  const s = session('a', 'idle', { agent: 'claude' })
  const { ask } = await shouldAskBeforeClose(s, true)
  expect(ask).toBe(true)
})

it('does not ask for an idle agent pane when the preference is off', async () => {
  const s = session('a', 'idle', { agent: 'claude' })
  const { ask } = await shouldAskBeforeClose(s, false)
  expect(ask).toBe(false)
})

it('asks for an idle shell when the preference is on', async () => {
  const s = session('a', 'idle', { agent: 'shell' })
  const { ask } = await shouldAskBeforeClose(s, true)
  expect(ask).toBe(true)
})

it('still asks for a working pane when the preference is off', async () => {
  const s = session('a', 'working')
  const { ask } = await shouldAskBeforeClose(s, false)
  expect(ask).toBe(true)
})

// --- removeSession integration ---

it('removeSession shows the close dialog and closes on confirm', async () => {
  useSessions.setState({
    sessions: { a: session('a', 'working') } as never,
    confirmClosePane: false
  })
  // Simulate the user confirming in the dialog.
  setCloseConfirm.mockImplementation((state: { resolve: (v: boolean) => void }) => {
    state.resolve(true)
  })
  await useSessions.getState().removeSession('a')
  expect(setCloseConfirm).toHaveBeenCalled()
  expect(invoke).toHaveBeenCalledWith('session:remove', 'a')
})

it('removeSession does not close when the user cancels the dialog', async () => {
  useSessions.setState({
    sessions: { a: session('a', 'working') } as never,
    confirmClosePane: false
  })
  setCloseConfirm.mockImplementation((state: { resolve: (v: boolean) => void }) => {
    state.resolve(false)
  })
  await useSessions.getState().removeSession('a')
  expect(setCloseConfirm).toHaveBeenCalled()
  expect(invoke).not.toHaveBeenCalledWith('session:remove', 'a')
})

it('removeSession with force skips the question entirely', async () => {
  useSessions.setState({
    sessions: { a: session('a', 'working') } as never,
    confirmClosePane: true
  })
  await useSessions.getState().removeSession('a', { force: true })
  expect(setCloseConfirm).not.toHaveBeenCalled()
  expect(invoke).toHaveBeenCalledWith('session:remove', 'a')
})

it('removeSession closes an idle pane at once when the preference is off', async () => {
  useSessions.setState({
    sessions: { a: session('a', 'idle') } as never,
    confirmClosePane: false
  })
  await useSessions.getState().removeSession('a')
  expect(setCloseConfirm).not.toHaveBeenCalled()
  expect(invoke).toHaveBeenCalledWith('session:remove', 'a')
})

it('removeSession asks for an idle pane when the preference is on', async () => {
  useSessions.setState({
    sessions: { a: session('a', 'idle') } as never,
    confirmClosePane: true
  })
  setCloseConfirm.mockImplementation((state: { resolve: (v: boolean) => void }) => {
    state.resolve(true)
  })
  await useSessions.getState().removeSession('a')
  expect(setCloseConfirm).toHaveBeenCalled()
  expect(invoke).toHaveBeenCalledWith('session:remove', 'a')
})

it('removeSession asks for a pane with an unsent draft', async () => {
  useSessions.setState({
    sessions: { a: session('a', 'idle', { draft: true }) } as never,
    confirmClosePane: false
  })
  setCloseConfirm.mockImplementation((state: { resolve: (v: boolean) => void }) => {
    state.resolve(true)
  })
  await useSessions.getState().removeSession('a')
  expect(setCloseConfirm).toHaveBeenCalledWith(
    expect.objectContaining({ message: expect.stringContaining('not been sent') })
  )
})

it('removeSession asks for a quiet shell running a silent command', async () => {
  invoke.mockImplementation(async (channel: string) => {
    if (channel === 'session:foreground') return 'sleep'
    return undefined
  })
  useSessions.setState({
    sessions: { a: session('a', 'quiet', { agent: 'shell' }) } as never,
    confirmClosePane: false
  })
  setCloseConfirm.mockImplementation((state: { resolve: (v: boolean) => void }) => {
    state.resolve(true)
  })
  await useSessions.getState().removeSession('a')
  expect(setCloseConfirm).toHaveBeenCalledWith(
    expect.objectContaining({ message: expect.stringContaining('sleep') })
  )
})

it('removeSession closes a quiet shell at its prompt without a question', async () => {
  invoke.mockImplementation(async (channel: string) => {
    if (channel === 'session:foreground') return 'zsh'
    return undefined
  })
  useSessions.setState({
    sessions: { a: session('a', 'quiet', { agent: 'shell' }) } as never,
    confirmClosePane: false
  })
  await useSessions.getState().removeSession('a')
  expect(setCloseConfirm).not.toHaveBeenCalled()
  expect(invoke).toHaveBeenCalledWith('session:remove', 'a')
})

it('removeSession closes a pane the store does not know about without a question', async () => {
  useSessions.setState({ sessions: {} as never })
  await useSessions.getState().removeSession('missing')
  expect(setCloseConfirm).not.toHaveBeenCalled()
  expect(invoke).toHaveBeenCalledWith('session:remove', 'missing')
})
