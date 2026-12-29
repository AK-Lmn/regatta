// Checkpoints after a restart: the steps of yesterday's panes are listed for the project and come off in order.

import { closeSync, existsSync, mkdtempSync, openSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { launch } from './lib.mjs'

export default async function earlierSteps() {
  const repo = mkdtempSync(join(tmpdir(), 'regatta-e2e-earlier-'))
  const profile = mkdtempSync(join(tmpdir(), 'regatta-e2e-profile-'))
  const read = (name) => (existsSync(join(repo, name)) ? readFileSync(join(repo, name), 'utf8') : null)
  const write = (files) => Object.entries(files).forEach(([name, text]) => writeFileSync(join(repo, name), text))
  write({ 'page.html': 'one', 'style.css': 'one' })
  const results = []
  let t

  /** One turn of the agent in pane 0 that writes these files. */
  async function turn(prompt, files) {
    await t.typeInto(0, prompt)
    await t.waitForState(0, 'working', 6000)
    await t.win.waitForTimeout(1200)
    write(files)
    await t.waitForState(0, 'idle', 12000)
  }
  const step = (label) => t.win.locator('[data-testid=checkpoint-step]', { hasText: label })
  const plan = () => t.win.locator('[data-testid=checkpoint-plan]')
  /** Asks for the roll back of a step and waits for the plan. */
  async function ask(label, button = 'checkpoint-rollback') {
    await step(label).locator(`[data-testid=${button}]`).click()
    await t.win.waitForFunction(() => /file/.test(document.querySelector('[data-testid=checkpoint-plan]')?.textContent ?? '') && !/Checking/.test(document.querySelector('[data-testid=checkpoint-plan]').textContent), null, { timeout: 8000 })
    return plan().innerText()
  }
  /** Agrees, and waits for the result. */
  async function confirm(summary) {
    await t.win.locator('[data-testid=checkpoint-confirm]').click()
    await t.win.locator('[data-testid=checkpoint-result]', { hasText: summary }).waitFor({ timeout: 10000 })
  }

  try {
    t = await launch('earlier-steps', { cwd: repo, profile })
    await t.step('two panes work, one after the other, and are closed', async () => {
      await t.startAgent('Test Agent')
      await t.win.waitForTimeout(800)
      await turn('build the header', { 'page.html': 'two', 'style.css': 'two', 'logo.svg': 'new' })
      await t.win.locator('[data-testid=pane] button[aria-label="Close pane"]').first().click()
      await t.win.waitForSelector('[data-testid=pane]', { state: 'detached', timeout: 8000 })
      await t.startAgent('Test Agent')
      await t.win.waitForTimeout(800)
      await turn('add a footer', { 'page.html': 'three' })
    })
    // Right after the turn: quitting waits until it is recorded.
    results.push(...(await t.close()))

    t = await launch('earlier-steps', { cwd: repo, profile })
    const { win } = t
    await t.step('after a restart the steps are there without any pane', async () => {
      t.check('no pane is open', (await win.locator('[data-testid=pane]').count()) === 0)
      await win.keyboard.press('Meta+k')
      await win.waitForSelector('[data-testid=quick-input]')
      await win.keyboard.type('checkpoints')
      await win.keyboard.press('Enter')
      await step('build the header').waitFor({ timeout: 8000 })
      const rows = await win.locator('[data-testid=checkpoint-step]').allInnerTexts()
      t.check('both steps are listed, the newest first', rows.length === 2 && rows[0].includes('add a footer') && rows[1].includes('build the header'), rows.join(' | ').replace(/\n/g, ' '))
      t.check('a step says when, which agent and how many files', /\d\d:\d\d.*Test Agent · 3 files \+3 -2/s.test(rows[1]), rows[1].replace(/\n/g, ' '))
      await win.keyboard.press('Escape')
      await win.waitForSelector('[data-testid=checkpoints-panel]', { state: 'detached', timeout: 5000 })
    })

    await t.step('a new pane opens on them, by keyboard only', async () => {
      await t.startAgent('Test Agent')
      await win.locator('[data-testid=pane] button[aria-label="Pane actions"]').first().focus()
      await win.keyboard.press('Enter')
      // Copy everything shown, Clear the screen, Checkpoints.
      for (let i = 0; i < 3; i++) await win.keyboard.press('Tab')
      await win.keyboard.press('Enter')
      await step('build the header').waitFor({ timeout: 8000 })
      t.check('the whole project is chosen', (await win.locator('[data-testid=checkpoints-project]').getAttribute('aria-pressed')) === 'true')
      await win.keyboard.press('Tab')
      t.check('Tab goes on in the panel', (await win.evaluate(() => document.activeElement?.getAttribute('data-testid'))) === 'checkpoints-pane')
      await win.keyboard.press('Enter')
      await win.locator('[data-testid=checkpoints-panel]', { hasText: 'No steps yet' }).waitFor({ timeout: 5000 })
      t.check('the pane itself has none', (await win.locator('[data-testid=checkpoint-step]').count()) === 0)
      await win.locator('[data-testid=checkpoints-project]').click()
      await step('build the header').locator('[data-testid=checkpoint-files]').click()
      t.check('the files of a step open on request', (await step('build the header').innerText()).includes('style.css'))
      await t.shot('01-project')
    })

    await t.step('an earlier step gives back only what no later step changed', async () => {
      const text = await ask('build the header')
      t.check('it says before what will happen', text === 'Roll back this step? 2 files go back to how they were before it. 1 of them will be deleted. 1 file stays: page.html (a later step changed it).', text)
      const row = await step('build the header').innerText()
      t.check('it says which goes back, which goes away and which stays', /logo\.svg[^/]*will be deleted[^/]*page\.html[^/]*kept: a later step changed it[^/]*style\.css[^/]*goes back/.test(row), row.replace(/\n/g, ' '))
      const later = await win.locator('[data-testid=checkpoint-later]').innerText()
      t.check('it names the later step', later.includes('add a footer'), later)
      t.check('nothing has changed yet', read('page.html') === 'three' && read('style.css') === 'two')
      await t.shot('02-plan')
      await confirm('Rewound 2 of 3 files')
      t.check('style.css is back, logo.svg is gone and page.html is not touched', read('page.html') === 'three' && read('style.css') === 'one' && read('logo.svg') === null)
      t.check('the step says what it waits for', (await step('build the header').innerText()).includes('Roll that step back first, then Retry.'))
      await t.shot('03-waiting')
    })

    await t.step('in order everything goes back', async () => {
      await ask('add a footer')
      await confirm('Rewound 1 of 1 files')
      t.check('the later step is undone', read('page.html') === 'two')
      await ask('build the header', 'checkpoint-retry')
      await confirm('Rewound 3 of 3 files')
      t.check('the project is as before both', read('page.html') === 'one' && read('style.css') === 'one')
      await t.shot('04-all-back')
    })

    await t.step('redo goes the other way', async () => {
      await step('add a footer').locator('[data-testid=checkpoint-redo]').click()
      await win.waitForSelector('[data-testid=checkpoint-refused]', { timeout: 8000 })
      t.check('the older step comes first', (await win.locator('[data-testid=checkpoint-refused]').innerText()).includes('"build the header" came before this step'))
      for (const label of ['build the header', 'add a footer']) {
        await step(label).locator('[data-testid=checkpoint-redo]').click()
        await step(label).locator('[data-testid=checkpoint-rollback]').waitFor({ timeout: 8000 })
      }
      t.check('both steps are back', read('page.html') === 'three' && read('style.css') === 'two' && read('logo.svg') === 'new')
    })

    await t.step('a later turn that could not be recorded is named', async () => {
      await win.keyboard.press('Escape')
      await win.waitForSelector('[data-testid=checkpoints-panel]', { state: 'detached', timeout: 5000 })
      const base = join(profile, 'checkpoints')
      const lock = join(base, readdirSync(base)[0], 'index.lock')
      await t.typeInto(0, 'fix the menu')
      await t.waitForState(0, 'working', 6000)
      await win.waitForTimeout(1200)
      // Another git holds the index until the turn is over.
      const held = openSync(lock, 'wx')
      await t.waitForState(0, 'idle', 12000)
      await win.locator('[data-testid=pane] button[aria-label="Pane actions"]').first().click()
      await win.locator('[data-testid=pane] button', { hasText: 'Checkpoints' }).first().click()
      await win.locator('[data-testid=checkpoint-blocked]', { hasText: 'Checkpoint failed' }).waitFor({ timeout: 15000 })
      closeSync(held)
      rmSync(lock)
      await win.locator('[data-testid=checkpoints-project]').click()
      await ask('add a footer')
      const said = (await win.locator('[data-testid=checkpoint-unrecorded]').allInnerTexts()).join(' | ')
      t.check('the preview names it', said.startsWith('"fix the menu" ran later and could not be recorded'), said)
      await t.shot('05-not-recorded')
      await confirm('Rewound 1 of 1 files')
      t.check('it held nothing up', read('page.html') === 'two')
      const card = await win.locator('[data-testid=checkpoint-result] [data-testid=checkpoint-unrecorded]').innerText()
      t.check('the result names it too', card === said, card)
    })
  } finally {
    if (t) results.push(...(await t.close()))
    rmSync(repo, { recursive: true, force: true })
    rmSync(profile, { recursive: true, force: true })
  }
  return results
}
