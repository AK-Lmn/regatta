// Checkpoints: roll back an agent step from the pane menu, then redo.

import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, truncateSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { launch } from './lib.mjs'

function git(args, cwd) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', timeout: 15000 })
}

/** A file over the size limit that takes no room on the disk. */
function film(repo, name) {
  writeFileSync(join(repo, name), '')
  truncateSync(join(repo, name), 51 * 1024 * 1024)
}

/** A throwaway repository with notes.txt reading "one" and one commit. */
function makeRepo() {
  const repo = mkdtempSync(join(tmpdir(), 'regatta-e2e-cp-'))
  git(['init', '-b', 'main'], repo)
  writeFileSync(join(repo, 'notes.txt'), 'one')
  git(['add', '.'], repo)
  git(
    ['-c', 'user.name=Regatta Test', '-c', 'user.email=test@regatta.local', '-c', 'commit.gpgsign=false', 'commit', '-m', 'first commit'],
    repo
  )
  return repo
}

export default async function checkpoints() {
  const repo = makeRepo()
  film(repo, 'old.mov')
  const t = await launch('checkpoints', { cwd: repo })
  const { win } = t
  let results = []

  try {
    await t.step('start a test agent', async () => {
      await t.startAgent('Test Agent')
      t.check('a pane is open', (await win.locator('[data-testid=pane]').count()) === 1)
    })

    await t.step('work while changing two files', async () => {
      await win.waitForTimeout(800)
      await t.typeInto(0, 'build the app')
      await t.waitForState(0, 'working', 6000)
      // Give the step's opening snapshot a moment to capture notes.txt as it was.
      await win.waitForTimeout(1200)
      writeFileSync(join(repo, 'notes.txt'), 'two')
      writeFileSync(join(repo, 'new.txt'), 'added by the test\n')
      await t.waitForState(0, 'idle', 12000)
      t.check('the pane left working', (await t.stateOf(0)) === 'idle', String(await t.stateOf(0)))
    })

    await t.step('open Checkpoints from the pane menu', async () => {
      await win.locator('[data-testid=pane] button[aria-label="Pane actions"]').first().click()
      await win.locator('[data-testid=pane] button', { hasText: 'Checkpoints' }).first().click()
      await win.waitForSelector('[data-testid=checkpoints-panel]', { timeout: 8000 })
      await win.waitForSelector('[data-testid=checkpoint-step]', { timeout: 8000 })
      t.check('the panel opened', (await win.locator('[data-testid=checkpoints-panel]').count()) === 1)
      await t.shot('01-steps')
    })

    await t.step('one step lists both files', async () => {
      const steps = await win.locator('[data-testid=checkpoint-step]').count()
      t.check('exactly one step', steps === 1, `${steps} steps`)
      const text = await win.locator('[data-testid=checkpoint-step]').first().innerText()
      t.check('it lists notes.txt', text.includes('notes.txt'))
      t.check('it lists new.txt', text.includes('new.txt'))
      t.check('it says 2 files', /2 files/.test(text), text.replace(/\n/g, ' '))
      t.check('a protected step shows no blocked note', (await win.locator('[data-testid=checkpoint-blocked]').count()) === 0)
      t.check('it is silent about a large file that did not change', (await win.locator('[data-testid=checkpoint-left-out]').count()) === 0)
      t.check('a complete step offers no retry', (await win.locator('[data-testid=checkpoint-retry]').count()) === 0)
    })

    await t.step('roll back', async () => {
      await win.locator('[data-testid=checkpoint-rollback]').first().click()
      await win.waitForSelector('[data-testid=checkpoint-confirm]', { timeout: 5000 })
      t.check('a confirmation appears', (await win.locator('[data-testid=checkpoint-confirm]').count()) === 1)
      await t.shot('02-confirm')
      await win.locator('[data-testid=checkpoint-confirm]').first().click()
      await win.waitForSelector('[data-testid=checkpoint-result]', { timeout: 8000 })
      const summary = await win.locator('[data-testid=checkpoint-result]').innerText()
      t.check('the result says two files rewound', /Rewound 2 of 2 files/.test(summary), summary.split('\n')[0])
      t.check('the result notes HEAD was untouched', summary.includes('Your HEAD, index and branches were not touched.'))
      await win.waitForTimeout(400)
      t.check('notes.txt reads one again', readFileSync(join(repo, 'notes.txt'), 'utf8') === 'one')
      t.check('new.txt is gone', !existsSync(join(repo, 'new.txt')))
      await t.shot('03-rolled-back')
    })

    await t.step('redo', async () => {
      const redo = win.locator('[data-testid=checkpoint-result] [data-testid=checkpoint-redo]').first()
      await redo.click()
      // Redo puts the files back one by one. Wait until they are there instead of for a fixed 600 ms: on a busy
      // machine (a full run next to other agents' runs) it has taken over a second, and failed twice that way.
      const started = Date.now()
      let notes = ''
      for (let i = 0; i < 40 && !(notes === 'two' && existsSync(join(repo, 'new.txt'))); i++) {
        await win.waitForTimeout(250)
        notes = readFileSync(join(repo, 'notes.txt'), 'utf8')
      }
      t.check('notes.txt reads two again', notes === 'two', `${Date.now() - started} ms`)
      t.check('new.txt is back', existsSync(join(repo, 'new.txt')))
      await t.shot('04-redone')
    })

    await t.step('a step that could not record everything', async () => {
      await win.keyboard.press('Escape')
      await win.waitForSelector('[data-testid=checkpoints-panel]', { state: 'detached', timeout: 5000 })
      await t.typeInto(0, 'make a film')
      await t.waitForState(0, 'working', 6000)
      await win.waitForTimeout(1200)
      writeFileSync(join(repo, 'notes.txt'), 'three')
      writeFileSync(join(repo, 'secret.txt'), 'hidden')
      chmodSync(join(repo, 'secret.txt'), 0o000)
      for (const name of ['a.mov', 'b.mov', 'c.mov']) film(repo, name)
      await t.waitForState(0, 'idle', 12000)
      await win.locator('[data-testid=pane] button[aria-label="Pane actions"]').first().click()
      await win.locator('[data-testid=pane] button', { hasText: 'Checkpoints' }).first().click()
      const note = win.locator('[data-testid=checkpoint-step]').first().locator('[data-testid=checkpoint-left-out]')
      await note.waitFor({ timeout: 8000 })
      const text = await note.innerText()
      t.check(
        'it names what is not recorded and why',
        text === 'Not recorded: secret.txt (cannot be read), a.mov, b.mov (larger than 50 MB) and 1 more. A roll back leaves them as they are.',
        text
      )
      t.check('only that step says so', (await win.locator('[data-testid=checkpoint-left-out]').count()) === 1)
      await t.shot('05-left-out')
      await win.locator('[data-testid=checkpoint-rollback]').first().click()
      await win.locator('[data-testid=checkpoint-confirm]').first().click()
      await win.waitForSelector('[data-testid=checkpoint-result]', { timeout: 8000 })
      t.check('the rest is rolled back', readFileSync(join(repo, 'notes.txt'), 'utf8') === 'two')
      t.check('what was left out is still there', ['secret.txt', 'a.mov', 'b.mov', 'c.mov', 'old.mov'].every((name) => existsSync(join(repo, name))))
    })

    await t.step('a roll back that empties the folder', async () => {
      await win.keyboard.press('Escape')
      await win.waitForSelector('[data-testid=checkpoints-panel]', { state: 'detached', timeout: 5000 })
      for (const name of readdirSync(repo)) if (name !== '.git') rmSync(join(repo, name), { force: true })
      await t.typeInto(0, 'start over')
      await t.waitForState(0, 'working', 6000)
      await win.waitForTimeout(1200)
      for (const name of ['one.txt', 'two.txt', 'three.txt']) writeFileSync(join(repo, name), name)
      await t.waitForState(0, 'idle', 12000)
      await win.locator('[data-testid=pane] button[aria-label="Pane actions"]').first().click()
      await win.locator('[data-testid=pane] button', { hasText: 'Checkpoints' }).first().click()
      await win.locator('[data-testid=checkpoint-step]', { hasText: 'three.txt' }).locator('[data-testid=checkpoint-rollback]').click()
      await win.locator('[data-testid=checkpoint-confirm]').first().click()
      const sure = win.locator('[data-testid=checkpoint-delete-all]')
      await sure.waitFor({ timeout: 8000 })
      t.check('it asks a second time and says how many files', (await sure.innerText()).trim() === 'Delete 3 files', await sure.innerText())
      t.check('nothing is deleted before that', existsSync(join(repo, 'one.txt')))
      await t.shot('06-delete-all')
      await sure.click()
      await win.waitForSelector('[data-testid=checkpoint-result]', { timeout: 8000 })
      t.check('then the files are gone', !['one.txt', 'two.txt', 'three.txt'].some((name) => existsSync(join(repo, name))))
    })

    await t.step('a step that could not be saved', async () => {
      const base = join(t.profile, 'checkpoints')
      const list = join(base, readdirSync(base)[0], 'steps.json')
      const notes = win.locator('[data-testid=checkpoint-unsaved]')
      const turn = async (file) => {
        await win.keyboard.press('Escape')
        await win.waitForSelector('[data-testid=checkpoints-panel]', { state: 'detached', timeout: 5000 })
        await t.typeInto(0, 'go on')
        await t.waitForState(0, 'working', 6000)
        await win.waitForTimeout(1200)
        writeFileSync(join(repo, file), file)
        await t.waitForState(0, 'idle', 12000)
        await win.locator('[data-testid=pane] button[aria-label="Pane actions"]').first().click()
        await win.locator('[data-testid=pane] button', { hasText: 'Checkpoints' }).first().click()
        await win.locator('[data-testid=checkpoint-step]', { hasText: file }).waitFor({ timeout: 8000 })
      }
      chmodSync(list, 0o000)
      await turn('locked.txt')
      const text = await win.locator('[data-testid=checkpoint-step]', { hasText: 'locked.txt' }).locator('[data-testid=checkpoint-unsaved]').innerText()
      t.check('the step says that it is not saved', text === 'Not saved. Regatta keeps this step only until it closes.', text)
      t.check('only that step says so', (await notes.count()) === 1)
      // The panel fades in.
      await win.waitForTimeout(600)
      await t.shot('07-not-saved')
      chmodSync(list, 0o644)
      await turn('open.txt')
      t.check('the line is gone after the next save', (await notes.count()) === 0)
      t.check('both steps are saved', ['locked.txt', 'open.txt'].every((file) => readFileSync(list, 'utf8').includes(file)))
    })

    await t.step('work in a repository inside the project and in an ignored file', async () => {
      await win.keyboard.press('Escape')
      await win.waitForSelector('[data-testid=checkpoints-panel]', { state: 'detached', timeout: 5000 })
      const inner = join(repo, 'inner')
      renameSync(makeRepo(), inner)
      writeFileSync(join(repo, '.gitignore'), '.env\n')
      writeFileSync(join(repo, '.env'), 'one')
      const notes = () => [join(repo, 'one.txt'), join(inner, 'notes.txt'), join(repo, '.env')].map((file) => readFileSync(file, 'utf8'))
      writeFileSync(join(repo, 'one.txt'), 'one')
      await t.typeInto(0, 'change both')
      await t.waitForState(0, 'working', 6000)
      await win.waitForTimeout(1200)
      writeFileSync(join(repo, 'one.txt'), 'two')
      writeFileSync(join(inner, 'notes.txt'), 'two')
      writeFileSync(join(repo, '.env'), 'two')
      await t.waitForState(0, 'idle', 12000)
      await win.locator('[data-testid=pane] button[aria-label="Pane actions"]').first().click()
      await win.locator('[data-testid=pane] button', { hasText: 'Checkpoints' }).first().click()
      const step = win.locator('[data-testid=checkpoint-step]', { hasText: 'change both' })
      await step.waitFor({ timeout: 8000 })
      const words = 'Not recorded: inner/ (a git repository of its own) and .env (ignored by git). A roll back leaves them as they are.'
      const said = (id) => win.locator(`[data-testid=${id}]`).allInnerTexts()
      t.check('the step says that they are not recorded', (await step.innerText()).includes(words), await step.innerText())
      await win.waitForTimeout(600)
      await t.shot('08-inner')
      await step.locator('[data-testid=checkpoint-rollback]').click()
      await win.waitForSelector('[data-testid=checkpoint-confirm]:enabled', { timeout: 8000 })
      t.check('the question before the roll back says it too', (await said('checkpoint-plan-left-out')).join('|') === words, (await said('checkpoint-plan-left-out')).join('|'))
      await t.shot('09-inner-question')
      await win.locator('[data-testid=checkpoint-confirm]').click()
      await win.waitForSelector('[data-testid=checkpoint-result]', { timeout: 8000 })
      t.check('and so does the result', (await said('checkpoint-result-left-out')).join('|') === words, (await said('checkpoint-result-left-out')).join('|'))
      t.check('the project is rolled back and both others are as the agent left them', notes().join() === 'one,two,two', notes().join())
      await t.shot('10-inner-result')
      rmSync(inner, { recursive: true, force: true })
    })

    await t.step('a prompt that waits for its undo point', async () => {
      await win.keyboard.press('Escape')
      await win.waitForSelector('[data-testid=checkpoints-panel]', { state: 'detached', timeout: 5000 })
      // A git that takes long to store the files, as in a very big project.
      const slow = join(t.world, 'slow')
      const real = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim()
      writeFileSync(join(t.world, 'bin', 'git'), `#!/bin/sh\nfor a in "$@"; do [ "$a" = add ] && [ -e '${slow}' ] && sleep 6; done\nexec '${real}' "$@"\n`, { mode: 0o755 })
      writeFileSync(slow, '')
      const line = win.locator('[data-testid=pane-saving]')
      await t.typeInto(0, 'a slow one')
      await line.waitFor({ timeout: 8000 })
      const text = await line.innerText()
      t.check('the pane says what it waits for', text.replace(/\s+/g, ' ') === 'Making an undo point before Test Agent starts.', text)
      // The line fades in.
      await win.waitForTimeout(600)
      await t.shot('11-waits')
      rmSync(slow)
      await line.waitFor({ state: 'detached', timeout: 12000 })
      await t.waitForState(0, 'working', 12000)
      t.check('the line goes when the agent gets the prompt', (await line.count()) === 0)
      await t.waitForState(0, 'idle', 12000)
    })
  } finally {
    results = await t.close()
    rmSync(repo, { recursive: true, force: true })
  }

  return results
}
