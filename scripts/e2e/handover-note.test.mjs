// The handover note on a pane whose agent ended: the ended pane says what happened, keeps the brief to
// copy, and offers no button that could send it twice. The old pane keeps its card.

import { launch } from './lib.mjs'

export default async function handoverNote() {
  const t = await launch('handover-note')
  const { win } = t

  await t.step('a pane at its limit hands over to an agent whose input box nobody knows', async () => {
    await t.startAgent('Test Agent')
    await t.waitForState(0, 'idle', 10000)
    await t.typeInto(0, 'limit')
    await win.waitForSelector('[data-testid=relay-card]', { timeout: 20000 })
    await t.pane(0).locator('[data-testid=relay-continue]').click()
    await win.waitForSelector('[data-testid=relay-continue-menu]', { timeout: 5000 })
    await win.locator('[data-testid=relay-continue-menu] button', { hasText: 'Grok' }).click()
    await win.waitForFunction(() => document.querySelectorAll('[data-testid=pane]').length === 2, undefined, { timeout: 20000 })
    await win.waitForSelector('[data-testid=pane-notice]', { timeout: 20000 })
    t.check('the new pane offers the brief with a button', (await win.locator('[data-testid=pane-notice-send]').count()) === 1)
    t.check('nothing was typed into the new pane', !(await t.textOf(1)).includes('Continuing work'))
  })

  await t.step('the new agent quits, and the ended pane shows the note', async () => {
    await t.typeInto(1, 'quit')
    await t.waitForState(1, 'done', 15000)
    const note = t.pane(1).locator('[data-testid=pane-notice]')
    await note.waitFor({ timeout: 15000 })
    const text = await note.innerText()
    t.check('the note says the agent ended before it got the brief', text.includes('ended before it got the handover brief'), text.replace(/\n/g, ' | '))
    t.check('the note keeps the brief to copy', text.includes('Carry on from here.'))
    t.check('no button could send the brief twice', (await t.pane(1).locator('[data-testid=pane-notice-send]').count()) === 0)
    t.check('the old pane keeps its card', (await t.pane(0).locator('[data-testid=relay-card]').count()) === 1)
    await t.shot('01-ended-note')
  })

  return t.close()
}
