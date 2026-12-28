// Relay: a pane that hit its usage limit offers to resume at reset or to continue in another agent.

import { launch } from './lib.mjs'

export default async function relay() {
  const t = await launch('relay')
  const { win } = t
  // The end of the brief without its blanks: a row of the terminal can end inside a word.
  const end = 'Carryonfromhere.'

  await t.step('two agents start', async () => {
    await t.startAgent('Test Agent')
    await t.startAgent('Test Agent')
    t.check('two panes open', (await win.locator('[data-testid=pane]').count()) === 2)
  })

  await t.step('a usage limit shows the relay card', async () => {
    await t.waitForState(0, 'idle', 10000)
    await t.typeInto(0, 'limit')
    await win.waitForSelector('[data-testid=relay-card]', { timeout: 20000 })
    await t.waitForState(0, 'waiting', 10000)
    await t.shot('01-relay-card')
    const card = t.pane(0).locator('[data-testid=relay-card]')
    const text = await card.innerText()
    t.check('the card says the agent hit its usage limit', text.includes('hit its usage limit'), text.replace(/\n/g, ' | '))
    t.check('the card gives the reset time', text.includes('resets at 11:58 PM'), text.replace(/\n/g, ' | '))
    t.check('the resume button names the time', (await t.pane(0).locator('[data-testid=relay-resume]').innerText()).includes('Resume at 11:58 PM'))
    t.check('the continue menu is offered', (await t.pane(0).locator('[data-testid=relay-continue]').count()) === 1)
  })

  await t.step('resume at reset can be scheduled', async () => {
    await t.pane(0).locator('[data-testid=relay-resume]').click()
    await win.waitForTimeout(400)
    const label = await t.pane(0).locator('[data-testid=relay-resume]').innerText()
    t.check('the button shows the scheduled resume and how to cancel', label.includes('Resuming at 11:58 PM') && label.includes('Cancel'), label)
    await t.shot('02-resume-scheduled')
    await t.pane(0).locator('[data-testid=relay-resume]').click()
    await win.waitForTimeout(400)
    t.check('clicking again cancels the schedule', (await t.pane(0).locator('[data-testid=relay-resume]').innerText()).includes('Resume at 11:58 PM'))
  })

  await t.step('continue now in another agent', async () => {
    await t.pane(0).locator('[data-testid=relay-continue]').click()
    await win.waitForSelector('[data-testid=relay-continue-menu]', { timeout: 5000 })
    await win.waitForTimeout(300)
    await t.shot('03-continue-menu')
    const menuBox = await win.locator('[data-testid=relay-continue-menu]').boundingBox()
    const paneBox = await t.pane(0).boundingBox()
    const fits = menuBox !== null && paneBox !== null && menuBox.y >= paneBox.y && menuBox.y + menuBox.height <= paneBox.y + paneBox.height
    t.check('the menu opens inside the pane', fits, `menu ${JSON.stringify(menuBox)} in pane ${JSON.stringify(paneBox)}`)
    const items = await win.locator('[data-testid=relay-continue-menu] button').count()
    t.check('the menu lists the installed agents, never the Terminal', items > 0 && !(await win.locator('[data-testid=relay-continue-menu] button', { hasText: 'Terminal' }).count()), `${items} items`)
    await win.locator('[data-testid=relay-continue-menu] button', { hasText: 'Test Agent' }).first().click()
    await win.waitForFunction(() => document.querySelectorAll('[data-testid=pane]').length === 3, undefined, { timeout: 20000 })
    // The carried-over prompt is typed once the new agent is ready. A fake world starts with no checkpoint store, so the
    // first step in it takes a couple of seconds longer than in a used home; wait for the text instead of a fixed pause.
    let text = ''
    for (let i = 0; i < 30 && !text.includes(end); i++) {
      await win.waitForTimeout(500)
      text = (await t.textOf(2)).replace(/\s+/g, '')
    }
    await t.shot('04-continued')
    t.check('the new pane carries the work over', text.includes(end), text.slice(0, 100))
    // The card goes once Enter is out, a moment after the text.
    const dropped = await t.pane(0).locator('[data-testid=relay-card]').waitFor({ state: 'detached', timeout: 15000 }).then(() => true, () => false)
    t.check('the old pane drops the card', dropped)
    t.check('the new pane is its own session', (await t.pane(2).getAttribute('data-session')) !== (await t.pane(0).getAttribute('data-session')))
  })

  await t.step('an agent whose input box nobody knows gets the brief by a click', async () => {
    const [old, note] = [t.pane(1).locator('[data-testid=relay-card]'), win.locator('[data-testid=pane-notice]')]
    await t.typeInto(1, 'limit')
    await old.waitFor({ timeout: 20000 })
    await t.pane(1).locator('[data-testid=relay-continue]').click()
    await win.locator('[data-testid=relay-continue-menu] button', { hasText: 'Grok' }).click()
    await note.waitFor({ timeout: 20000 })
    await win.waitForTimeout(2500)
    await t.shot('05-brief-offered')
    t.check('the note keeps the text', (await note.innerText()).includes('Carry on from here.'))
    t.check('nothing was typed', !(await t.textOf(3)).includes('Continuing work'))
    t.check('the old pane keeps its card', (await old.count()) === 1)
    await win.locator('[data-testid=pane-notice-send]').click()
    const sent = await old.waitFor({ state: 'detached', timeout: 15000 }).then(() => true, () => false)
    await t.shot('06-brief-sent')
    t.check('the click sends it and the old pane drops the card', sent && (await t.textOf(3)).replace(/\s+/g, '').includes(end))
    t.check('the note is gone', (await note.count()) === 0)
  })

  return t.close()
}
