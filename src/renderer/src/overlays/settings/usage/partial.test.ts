import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, expect, it, vi } from 'vitest'
import type { AgentUsage, UsageSummary } from '@shared/usage'
import { UsageSection } from '../UsageSection'
import { BudgetsPanel } from './BudgetsPanel'

// One component instance: its state by position. Effects run after the first render only.
let state: unknown[] = []
let slot = 0
let effects: (() => unknown)[] = []
vi.mock('react', async (original) => ({
  ...await original<typeof import('react')>(),
  useState: (first: unknown) => {
    const at = slot++
    if (!(at in state)) state[at] = first
    return [state[at], (next: unknown) => { state[at] = next }]
  },
  useMemo: (make: () => unknown) => make(),
  useCallback: (fn: unknown) => fn,
  useEffect: (run: () => unknown) => { effects.push(run) }
}))
vi.mock('../../../lib/useNow', () => ({ useNow: () => 0 }))
vi.mock('../../../store/sessions', () => ({
  useSessions: () => [
    { kind: 'claude', name: 'Claude Code', installed: true },
    { kind: 'codex', name: 'Codex', installed: true }
  ]
}))
const replies = vi.hoisted(() => ({}) as Record<string, unknown>)
vi.mock('../../../lib/bridge', () => ({
  bridge: {
    invoke: async (channel: string) => {
      const reply = replies[channel]
      if (reply instanceof Error) throw reply
      return reply
    },
    on: () => () => {}
  }
}))

const usage = (agent: 'claude' | 'codex'): AgentUsage =>
  ({ agent, runs: 1, tokensToday: 500, tokensMonth: 500, daily: [500], reported: true })
const summary = (over: Partial<UsageSummary> = {}): UsageSummary =>
  ({ agents: [usage('claude'), usage('codex')], limits: [], checkedAt: 0, ...over })

/** What the component shows once its first requests were answered. */
async function show(component: () => React.JSX.Element): Promise<string> {
  component()
  for (const run of effects) run()
  await new Promise((done) => setTimeout(done, 0))
  slot = 0
  return renderToStaticMarkup(component())
}
/** The part of the page from one marker to the next. */
const part = (html: string, from: string, to: string): string => html.split(from)[1]!.split(to)[0]!

beforeEach(() => {
  state = []
  slot = 0
  effects = []
  replies['budgets:get'] = { daily: { claude: 1000 } }
  replies['budgets:states'] = [{ agent: 'claude', budget: 1000, usedToday: 500, level: 'ok' }]
})

it('says in Daily budgets which total is partial, and only for that agent', async () => {
  const html = await show(() => BudgetsPanel({ summary: summary({ incomplete: ['claude'] }) }))
  expect(part(html, 'budget-row-claude', 'budget-row-codex')).toContain('Could not read all usage')
  expect(html.split('budget-row-codex')[1]).not.toContain('Could not read all usage')
})

it('says in Daily budgets when the saved budgets could not be read, and where the old file is', async () => {
  expect(await show(() => BudgetsPanel({ summary: summary() }))).not.toContain('could not be read')

  for (const [copy, text] of [
    ['/data/budgets.json.broken', 'Your old budgets could not be read. The file is kept at /data/budgets.json.broken.'],
    [null, 'Your saved budgets could not be read or copied, so new budgets last only until you quit Regatta.']
  ]) {
    state = []
    slot = 0
    effects = []
    replies['budgets:get'] = { daily: {}, broken: { copy } }
    expect(await show(() => BudgetsPanel({ summary: summary() }))).toContain(text)
  }
})

it('says nothing about partial totals in Daily budgets when all usage was read', async () => {
  const html = await show(() => BudgetsPanel({ summary: summary() }))
  expect(html).toContain('budget-row-claude')
  expect(html).toContain('Within budget')
  expect(html).not.toContain('Could not read all usage')
})

it('names the unreadable folder on the usage card, also when nothing could be read', async () => {
  replies['usage:summary'] = summary({
    agents: [usage('claude')], incomplete: ['claude', 'codex'], unreadable: { claude: '/a/claude', codex: '/a/codex' }
  })
  const html = await show(UsageSection)
  const claude = part(html, 'data-agent="claude"', 'data-agent="codex"')
  expect(claude).toContain('500 tokens this month')
  expect(claude).toContain('Could not read all usage')
  expect(claude).toContain('/a/claude')
  const codex = part(html, 'data-agent="codex"', 'budgets-panel')
  expect(codex).toContain('/a/codex')
  expect(codex).not.toContain('Not reported by this CLI')
})

it('leaves complete usage cards as they were', async () => {
  replies['usage:summary'] = summary({ agents: [usage('claude')] })
  const html = await show(UsageSection)
  expect(html).not.toContain('Could not read all usage')
  expect(html).toContain('Not reported by this CLI')
})

it('reports a failed usage request without claiming a successful empty check', async () => {
  replies['usage:summary'] = new Error('request failed')
  const html = await show(UsageSection)
  expect(html).toContain('Could not load usage')
  expect(html).toContain('usage-refresh')
  expect(html).not.toContain('Checked ')
  expect(html).not.toContain('Not reported by this CLI')
  expect(html).not.toContain('No CLI records yet')
})

it('warns about a partial budget total even after the separate usage summary recovered', async () => {
  replies['budgets:states'] = [{ agent: 'claude', budget: 1000, usedToday: 100, level: 'ok', incomplete: true }]
  const html = await show(() => BudgetsPanel({ summary: summary() }))
  const row = part(html, 'budget-row-claude', 'budget-row-codex')
  expect(row).toContain('100 today')
  expect(row).toContain('Could not read all usage')
  expect(row).not.toContain('Within budget')
})
