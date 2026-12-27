// The start of the app with a slow login shell: the window is there at once, and nothing in it is wrong meanwhile.

import { _electron as electron } from 'playwright'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { makeWorld, removeWorld, repo } from './lib.mjs'

/** How long the login shell takes, in seconds. */
const SHELL_SECONDS = 4

export default async function start() {
  const results = []
  const check = (label, ok, detail = '') => {
    results.push({ label, ok: Boolean(ok) })
    console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? `  (${detail})` : ''}`)
  }
  const project = mkdtempSync(join(tmpdir(), 'regatta-e2e-start-'))
  const { world, home, env } = makeWorld()
  // Claude Code is only on the PATH that the login shell sets, and says which environment it got.
  const late = join(world, 'late')
  const seen = join(world, 'claude-env')
  mkdirSync(late)
  writeFileSync(join(late, 'claude'), `#!/bin/sh\n[ "$1" = --version ] && echo 1.0.0 && exit 0\necho "$FROM_LOGIN_SHELL" > '${seen}'\nexec cat\n`)
  chmodSync(join(late, 'claude'), 0o755)
  writeFileSync(join(home, '.zshrc'), `sleep ${SHELL_SECONDS}\nexport FROM_LOGIN_SHELL=yes PATH='${late}':/usr/bin:/bin:/usr/sbin:/sbin\n`)
  const profile = join(world, 'profile')
  mkdirSync(profile)
  writeFileSync(join(profile, 'regatta-settings.json'), JSON.stringify({ prefs: { welcomeSeen: false, theme: 'daylight' } }))

  const options = {
    args: ['.'],
    cwd: repo,
    timeout: 120000,
    env: {
      ...env,
      PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
      SHELL: '/bin/zsh',
      TMPDIR: process.env.TMPDIR ?? '/tmp',
      USER: 'tester',
      REGATTA_TEST: '1',
      REGATTA_HIDDEN: '1',
      REGATTA_CWD: project,
      REGATTA_USER_DATA: profile
    }
  }
  const app = await electron.launch(options)
  try {
    const win = await app.firstWindow({ timeout: 120000 })
    await win.getByText('Skipper').first().waitFor({ timeout: 20000 })
    const before = await win.evaluate(() => ({
      usable: Boolean(document.querySelector('[data-testid=new-pane-button], [data-testid=welcome]')),
      text: document.body.innerText,
      scheme: document.documentElement.style.colorScheme
    }))
    check('the window is there before the login shell has answered', !before.usable)
    check('it calls no agent missing meanwhile', !before.text.includes('Not found'), before.text.replace(/\s+/g, ' ').slice(0, 120))
    await win.waitForFunction(() => document.documentElement.style.colorScheme !== '', null, { timeout: 2000 }).catch(() => undefined)
    check(
      'it already has the chosen theme',
      await win.evaluate(() => document.documentElement.style.colorScheme === 'light' && !document.querySelector('[data-testid=welcome]'))
    )

    // Asked for before the environment is known: it has to wait for it, not start with the wrong one.
    await win.evaluate(() => window.regatta.invoke('session:create', { agent: 'claude', cols: 80, rows: 24 }).then(() => undefined))
    for (let i = 0; i < 50 && !existsSync(seen); i++) await win.waitForTimeout(100)
    check('a pane asked for early starts with the environment of the login shell', existsSync(seen) && readFileSync(seen, 'utf8').trim() === 'yes')

    await win.waitForSelector('[data-testid=welcome]', { timeout: 10000 })
    const claude = await win.locator('[data-testid=welcome-agent-claude]').innerText()
    check('then the agent is found', /Found/.test(claude) && !/Not found/.test(claude), claude.replace(/\s+/g, ' '))
  } catch (err) {
    check('the start', false, String(err.message).split('\n')[0])
  } finally {
    await app.close().catch(() => undefined)
  }

  // A step of the start that fails while the window is already open: it must be said, and the app must not sit there.
  const failing = await electron.launch(options)
  try {
    let out = ''
    failing.process().stdout.on('data', (chunk) => (out += chunk))
    const ended = new Promise((resolve) => failing.process().once('exit', resolve))
    await failing.firstWindow({ timeout: 120000 })
    // During the login shell: the stores ask for the version right after it.
    await failing.evaluate(({ app: electronApp, dialog }) => {
      electronApp.getVersion = () => {
        throw new Error('a store is damaged')
      }
      dialog.showErrorBox = (title, text) => process.stdout.write(`BOX ${title}: ${text}\n`)
    })
    const code = await Promise.race([ended, new Promise((resolve) => setTimeout(() => resolve('still running'), 20000))])
    check('a start that fails says so', /BOX Regatta could not start: a store is damaged/.test(out), out.split('\n').find((l) => l.startsWith('BOX')) ?? 'nothing said')
    check('and the app ends', code === 1, String(code))
  } catch (err) {
    check('a start that fails', false, String(err.message).split('\n')[0])
  } finally {
    await failing.close().catch(() => undefined)
    removeWorld(world)
    rmSync(project, { recursive: true, force: true })
  }
  return results
}
