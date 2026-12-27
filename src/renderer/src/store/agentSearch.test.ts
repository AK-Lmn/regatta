import { beforeEach, expect, it, vi } from 'vitest'
import type { DetectedAgent } from '@shared/types'
import { useAgentSearch } from './agentSearch'
import { useSessions } from './sessions'

const invoke = vi.hoisted(() => vi.fn())
// The terminals need a window.
vi.mock('../terminal/registry', () => ({}))
vi.mock('../lib/bridge', () => ({ bridge: { on: () => () => undefined, invoke } }))

const agents = (...installed: string[]): DetectedAgent[] =>
  ['claude', 'codex', 'gemini'].map((kind) => ({ kind, name: kind.toUpperCase(), installed: installed.includes(kind) }) as DetectedAgent)
const state = (): object => {
  const { running, problem, found } = useAgentSearch.getState()
  return { running, problem, found }
}

beforeEach(() => {
  invoke.mockReset()
  useAgentSearch.setState({ running: false, problem: null, found: '' })
  useSessions.setState({ agents: agents('claude') })
})

it('names only the agents that were missing before', async () => {
  invoke.mockResolvedValue({ agents: agents('claude', 'codex', 'gemini'), problem: null })
  await useAgentSearch.getState().search()
  expect(state()).toEqual({ running: false, problem: null, found: 'Found CODEX, GEMINI' })
  expect(useSessions.getState().agents).toEqual(agents('claude', 'codex', 'gemini'))
  await useAgentSearch.getState().search()
  expect(state()).toEqual({ running: false, problem: null, found: '' })
})

it('says why a search failed, keeps the list, and can search again', async () => {
  invoke.mockRejectedValueOnce(new Error("Error invoking remote method 'agents:rescan': Error: no more processes"))
  await useAgentSearch.getState().search()
  expect(state()).toEqual({ running: false, problem: 'Could not look for agents: no more processes', found: '' })
  expect(useSessions.getState().agents).toEqual(agents('claude'))
  invoke.mockResolvedValue({ agents: agents('claude'), problem: 'The shell could not be read.' })
  await useAgentSearch.getState().search()
  expect(state()).toEqual({ running: false, problem: 'The shell could not be read.', found: '' })
})

it('runs one search at a time', async () => {
  let done = (_: object): void => undefined
  invoke.mockReturnValue(new Promise((resolve) => (done = resolve)))
  const first = useAgentSearch.getState().search()
  await useAgentSearch.getState().search()
  expect(invoke).toHaveBeenCalledOnce()
  expect(state()).toMatchObject({ running: true })
  done({ agents: agents('claude'), problem: null })
  await first
  expect(state()).toMatchObject({ running: false })
})
