// What the heat card offers in each state, rendered to static markup (no browser).

import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { HeatState } from '@shared/heats'

// bridge.ts reads window.regatta when it is imported, so the window is stubbed before HeatView is.
vi.stubGlobal('window', {
  regatta: { invoke: async () => undefined, on: () => () => undefined },
  addEventListener: () => undefined,
  matchMedia: () => ({ matches: false, addEventListener: () => undefined })
})

function heatOf(partial: Partial<HeatState>): HeatState {
  return {
    id: 'h1',
    task: 'Try both',
    root: '/repo',
    base: null,
    createdAt: 1,
    status: 'merged',
    checks: [],
    baseline: [],
    baselineTests: null,
    lanes: [],
    decision: null,
    error: null,
    ...partial
  }
}

async function render(heat: HeatState): Promise<string> {
  const { HeatView } = await import('./HeatView')
  return renderToStaticMarkup(createElement(HeatView, { heat }))
}

describe('HeatView discard offers', () => {
  it('shows Try removing again on a merged heat that kept something', async () => {
    const html = await render(heatOf({ status: 'merged', leftovers: true }))
    expect(html).toContain('data-testid="heat-discard"')
    expect(html).toContain('Try removing again')
  })

  it('shows no discard button on a merged heat that kept nothing', async () => {
    const html = await render(heatOf({ status: 'merged' }))
    expect(html).not.toContain('data-testid="heat-discard"')
  })

  it('labels the button Try removing again on a cancelled heat that kept something', async () => {
    const html = await render(heatOf({ status: 'cancelled', leftovers: true }))
    expect(html).toContain('data-testid="heat-discard"')
    expect(html).toContain('Try removing again')
  })

  it('keeps the plain Discard label on a decided heat that kept nothing', async () => {
    const html = await render(heatOf({ status: 'decided', decision: { kind: 'winner', laneIds: ['claude-1'], note: 'Winner' } }))
    expect(html).toContain('data-testid="heat-discard"')
    expect(html).toContain('>Discard<')
    expect(html).not.toContain('Try removing again')
  })
})

describe('the question the discard button asks', () => {
  it('asks its own question on a heat that kept something: another try moves what was kept, it discards nothing', async () => {
    const { discardQuestion } = await import('./HeatView')
    expect(discardQuestion(heatOf({ status: 'merged', leftovers: true }))).toBe(
      "Try to move what was kept to Regatta's trash? A copy of each lane's commits stays in the repository."
    )
    expect(discardQuestion(heatOf({ status: 'cancelled', leftovers: true }))).toBe(
      "Try to move what was kept to Regatta's trash? A copy of each lane's commits stays in the repository."
    )
  })

  it('keeps the discard question on a heat that kept nothing', async () => {
    const { discardQuestion } = await import('./HeatView')
    expect(discardQuestion(heatOf({ status: 'decided' }))).toBe(
      "Discard this heat? Lanes with nothing new are removed; a copy of each lane's commits stays in the repository."
    )
    expect(discardQuestion(heatOf({ status: 'merged' }))).toBe(
      "Discard this heat? Lanes with nothing new are removed; a copy of each lane's commits stays in the repository."
    )
  })
})
