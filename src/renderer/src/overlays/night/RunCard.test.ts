// What the night watch run card shows in its result box after a merge and after a retry, rendered to
// static markup (no browser).

import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { Night, NightTaskRun } from '@shared/nightwatch'

// bridge.ts reads window.regatta when it is imported, so the window is stubbed before RunCard is.
vi.stubGlobal('window', {
  regatta: { invoke: async () => undefined, on: () => () => undefined },
  addEventListener: () => undefined,
  matchMedia: () => ({ matches: false, addEventListener: () => undefined })
})

vi.mock('../../lib/bridge', () => ({ bridge: { invoke: vi.fn(), on: () => () => {} } }))

// The sessions store pulls in the terminal registry (xterm), which a node test does not need.
vi.mock('../../store/sessions', () => ({
  useSessions: (pick: (state: unknown) => unknown) => pick({ workspace: null, createSession: async () => null })
}))

// renderToStaticMarkup asks a hook for its server snapshot, which zustand answers with the store's
// INITIAL state, so a test that sets state would not be seen. The hook reads getState() directly
// instead; the store itself (setState included) is unchanged.
vi.mock('../../store/night', async (original) => {
  const { useNight: store } = await original<typeof import('../../store/night')>()
  type State = ReturnType<typeof store.getState>
  return { useNight: Object.assign((pick: (state: State) => unknown) => pick(store.getState()), store) }
})

function runOf(partial: Partial<NightTaskRun>): NightTaskRun {
  return {
    id: 'r1',
    taskId: 't1',
    prompt: 'Fix the bug',
    agent: 'claude',
    status: 'merged',
    worktree: null,
    branch: null,
    base: null,
    startedAt: 1,
    endedAt: 2,
    exitCode: 0,
    durationMs: 1,
    diff: { files: 1, added: 1, removed: 0 },
    tokens: null,
    latest: '',
    checkSpecs: [],
    checks: [],
    gates: [],
    tests: null,
    note: '',
    ...partial
  }
}

const night: Night = { id: 'n1', root: '/repo', startAt: 1, status: 'finished', runs: [], finishedAt: 2 }

async function render(run: NightTaskRun, merged: Record<string, string>): Promise<string> {
  const { RunCard } = await import('./RunCard')
  const { useNight } = await import('../../store/night')
  useNight.setState({ merged })
  return renderToStaticMarkup(createElement(RunCard, { night, run }))
}

describe('the result box of a run', () => {
  it("shows the run's own note after a retry worked, not the summary the merge returned", async () => {
    // The merge kept the lane, and its summary named the program. The retry moved the lane, and the
    // engine rebuilt the run's note without the old reason. The stored summary was never rebuilt.
    const html = await render(
      runOf({
        note: "Merged into main with 1 commit (+1 -0 in 1 file). Removed 0 worktrees and 0 branches. Moved its worktree to Regatta's trash (/w/.regatta-trash/r1)."
      }),
      { r1: 'Merged into main with 1 commit (+1 -0 in 1 file). Removed 0 worktrees and 0 branches. Kept: /w/r1 was kept: it is in use by sleep (pid 893).' }
    )
    expect(html).toContain('data-testid="night-result"')
    expect(html).not.toContain('is in use by')
    expect(html).toContain('Moved its worktree to Regatta&#x27;s trash')
  })

  it("shows the summary the merge returned while the run's new state has not arrived", async () => {
    const html = await render(runOf({ status: 'ready' }), {
      r1: 'Fast-forwarded main by 1 commit (+1 -0 in 1 file). Removed 1 worktree and 1 branch.'
    })
    expect(html).toContain('data-testid="night-result"')
    expect(html).toContain('Fast-forwarded main by 1 commit')
  })
})
