import { expect, it } from 'vitest'
import { PANE_MENU_WIDTH } from './ui'

// The pane actions menu holds "Checkpoints…" with the hint "roll back a step".
// At 12.5px and 11px respectively, with the icon, gaps and padding, the row needs
// about 230px. The old width of 220 clipped the label to "Checkp...".
it('pane menu is wide enough for the Checkpoints label and its hint', () => {
  expect(PANE_MENU_WIDTH).toBeGreaterThanOrEqual(240)
})

it('pane menu width is a positive number', () => {
  expect(typeof PANE_MENU_WIDTH).toBe('number')
  expect(PANE_MENU_WIDTH).toBeGreaterThan(0)
})
