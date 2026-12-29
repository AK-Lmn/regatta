// A second start of the app with the same app data: the open window comes to the front and nothing else happens.

import { spawn } from 'node:child_process'
import { accessSync, chmodSync, constants, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { hostname, tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { launch, repo } from './lib.mjs'

/** Every file of Regatta below these folders with its text and time. What Chromium keeps in the profile is its own. */
function filesIn(...dirs) {
  const out = {}
  for (const dir of dirs) {
    for (const entry of readdirSync(dir, { recursive: true, withFileTypes: true })) {
      const path = join(entry.parentPath, entry.name)
      if (entry.isFile() && !CHROMIUM.test(path.slice(dir.length))) out[path] = `${statSync(path).mtimeMs} ${readFileSync(path, 'base64')}`
    }
  }
  return out
}
/** The files that are new, gone or different. */
const changed = (before, after) => [...new Set([...Object.keys(before), ...Object.keys(after)])].filter((path) => before[path] !== after[path])
const CHROMIUM =
  /^\/(Local State|Preferences|DIPS|declarative_performance_observer|SharedStorage|Trust Tokens|Network Persistent State|TransportSecurity|Cookies|[^/]*Cache[^/]*|Local Storage|Session Storage|Shared Dictionary|Network|blob_storage|Partitions|Library|\.config|\.cache|\.pki|\.local)/

/**
 * Ends a copy that was started as the leader of its process group, and the helpers in that group with it. Without the copy
 * they go on for a moment and still write into its app data.
 */
async function end(child) {
  const signal = (name) => {
    try {
      return process.kill(-child.pid, name)
    } catch {
      return false // nobody is left
    }
  }
  signal('SIGKILL')
  for (let i = 0; i < 50 && signal(0); i++) await sleep(100)
}

/** Removes the folder of a copy that has ended. If a last write comes in between, it stays in the temp folder: no fault of the app. */
function clear(dir) {
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  } catch (err) {
    console.log(`  left behind: ${dir} (${err.code})`)
  }
}

export default async function secondStart() {
  const t = await launch('second-start')
  const project = realpathSync(mkdtempSync(join(tmpdir(), 'regatta-e2e-second-')))
  const env = await t.app.evaluate(() => ({ ...process.env }))
  const electron = createRequire(import.meta.url)('electron')

  /** Starts the app once more, as its own process, and returns how it ended. */
  const start = async (extra = {}) => {
    const started = Date.now()
    const child = spawn(electron, ['.'], { cwd: repo, env: { ...env, ...extra }, stdio: ['ignore', 'pipe', 'pipe'], detached: true })
    let out = ''
    child.stdout.on('data', (chunk) => (out += chunk))
    child.stderr.on('data', () => undefined)
    const code = await new Promise((resolve) => {
      const late = setTimeout(() => {
        resolve('still running')
        void end(child)
      }, 60000)
      child.once('exit', (status, signal) => {
        clearTimeout(late)
        resolve(status ?? signal)
      })
    })
    return { code, out, ms: Date.now() - started }
  }
  // The window must not appear in a test, so what would show it is written down instead.
  const calls = () => t.app.evaluate(() => globalThis.shown.splice(0))
  await t.app.evaluate(({ app, BrowserWindow }) => {
    globalThis.shown = []
    const win = BrowserWindow.getAllWindows()[0]
    for (const name of ['restore', 'show', 'focus']) win[name] = () => globalThis.shown.push(name)
    app.focus = () => globalThis.shown.push('app to the front')
    app.show = () => undefined
    app.relaunch = () => globalThis.shown.push(`open again with ${process.env.REGATTA_CWD}`)
  })

  try {
    await t.step('a second start', async () => {
      const agents = t.standinCalls().length
      const before = filesIn(t.profile, t.home)
      const second = await start({ REGATTA_CWD: '' })
      t.check('it ends by itself, without an error', second.code === 0, `${second.code} after ${second.ms} ms`)
      t.check('and says why', /open already with the same app data/.test(second.out), second.out.trim().slice(0, 80))
      t.check('the window that is open comes to the front', (await calls()).join() === 'show,focus,app to the front')
      const files = changed(before, filesIn(t.profile, t.home))
      t.check('it wrote nothing', files.length === 0 && Object.keys(before).some((path) => path.endsWith('regatta-settings.json')), files.join(' '))
      t.check('it started no agent', t.standinCalls().length === agents, `${t.standinCalls().length - agents} more calls`)
      t.check('there is still one window', (await t.app.windows()).length === 1)
    })

    await t.step('a minimised window', async () => {
      await t.app.evaluate(({ BrowserWindow }) => (BrowserWindow.getAllWindows()[0].isMinimized = () => true))
      await start({ REGATTA_CWD: '' })
      t.check('a minimised window is restored', (await calls()).join() === 'restore,show,focus,app to the front')
      await t.app.evaluate(({ BrowserWindow }) => (BrowserWindow.getAllWindows()[0].isMinimized = () => false))
    })

    await t.step('a project', async () => {
      // Seen from the folder of the second start, which the first copy does not know.
      await start({ REGATTA_CWD: relative(repo, project) })
      await t.win.waitForFunction((root) => window.regatta.invoke('workspace:get').then((ws) => ws.root === root), project, { timeout: 5000 })
      const shown = await t.win.evaluate(() => document.body.innerText)
      t.check('the project of the second start opens in the window that is there', shown.includes(project.split('/').pop()))
      t.check('and that window comes to the front', (await calls()).join() === 'show,focus,app to the front')
    })

    await t.step('other app data', async () => {
      const other = await launch('second-start-other', { cwd: project })
      try {
        t.check('a copy with other app data runs beside it', (await other.app.windows()).length === 1 && t.app.process().exitCode === null)
        t.check('and the first one hears nothing of it', (await calls()).length === 0)

        /** One turn of an agent that changes `file`, in the project both have open. */
        const turn = async (copy, file) => {
          if ((await copy.win.locator('[data-testid=pane]').count()) === 0) await copy.startAgent('Test Agent')
          await copy.typeInto(0, `write ${file}`)
          await copy.waitForState(0, 'working')
          writeFileSync(join(project, file), 'x')
          await copy.waitForState(0, 'idle', 20000)
        }
        const steps = (copy) => {
          const store = join(copy.profile, 'checkpoints')
          return readdirSync(store).flatMap((name) => JSON.parse(readFileSync(join(store, name, 'steps.json'), 'utf8')).map((step) => step.files.map((f) => f.path).join()))
        }
        await turn(t, 'one.txt')
        await turn(other, 'two.txt')
        await turn(t, 'three.txt')
        // The pane is ready a moment before its step is saved.
        for (let i = 0; i < 80 && steps(t).length + steps(other).length < 3; i++) await t.win.waitForTimeout(250)
        t.check('each copy has only its own checkpoints, also when both work on one project', steps(t).join(' ') === 'three.txt one.txt' && steps(other).join() === 'two.txt', `${steps(t).join(' ')} | ${steps(other).join(' ')}`)
      } finally {
        for (const r of await other.close()) if (!r.ok) t.check(r.label, false)
      }
    })

    await t.step('a closed window', async () => {
      // Dictate anywhere has a window of its own, which keeps the app open without the main one.
      const page = t.win.url()
      await t.app.evaluate(({ BrowserWindow }) => {
        const main = BrowserWindow.getAllWindows()[0]
        new BrowserWindow({ show: false })
        main.destroy()
      })
      const [win] = await Promise.all([t.app.waitForEvent('window', { timeout: 20000 }), start({ REGATTA_CWD: '' })])
      await win.waitForSelector('[data-testid=new-pane-button]', { timeout: 20000 })
      t.check('a window that was closed is opened again', win.url() === page)
    })

    await t.step('while it ends', async () => {
      const done = await t.app.evaluate(({ app }, project) => {
        // Both in one go, so that it cannot have ended in between.
        app.emit('before-quit', { preventDefault: () => undefined })
        for (let i = 0; i < 2; i++) app.emit('second-instance', {}, [], '', { project })
        return globalThis.shown.splice(0)
      }, project)
      t.check('a start while the app is ending opens it once more after that, with its project', done.join() === `open again with ${project}`, done.join())
    })
  } finally {
    clear(project)
  }
  const results = await t.close()

  // Several starts at the same moment, with a lock that a crash left behind in every other round: exactly one stays open.
  const alive = (child) => child.exitCode === null && child.signalCode === null
  const rounds = []
  for (let round = 0; round < 6; round++) {
    const data = mkdtempSync(join(tmpdir(), 'regatta-e2e-together-'))
    if (round % 2) symlinkSync(`${hostname()}-999999`, join(data, 'SingletonLock'))
    const starts = Array.from({ length: 5 }, () => spawn(electron, ['.'], { cwd: repo, env: { ...env, REGATTA_USER_DATA: data, REGATTA_CWD: '' }, stdio: 'ignore', detached: true }))
    try {
      for (let i = 0; i < 300 && starts.filter(alive).length > 1; i++) await sleep(100)
      // The last one may only be late to end.
      await sleep(1000)
      rounds.push(starts.filter(alive).length)
    } finally {
      // Those that ended by themselves can have a helper left too.
      await Promise.all(starts.map(end))
      clear(data)
    }
  }

  // A lock that a crash left behind, on a computer that had another name then, must not keep the app from starting.
  const profile = mkdtempSync(join(tmpdir(), 'regatta-e2e-lock-'))
  symlinkSync('another-computer-4242', join(profile, 'SingletonLock'))
  const after = await launch('second-start-crash', { profile })
  after.check('of five starts at the same moment exactly one stays open', rounds.every((open) => open === 1), `open copies: ${rounds.join(' ')}`)
  after.check('a lock left by a crash does not keep the app from starting', (await after.app.windows()).length === 1)
  const last = await after.close()
  clear(profile)

  // Where no lock can be made there is no other copy either, so the app opens as it did before there was a lock.
  const locked = mkdtempSync(join(tmpdir(), 'regatta-e2e-read-only-'))
  writeFileSync(join(locked, 'regatta-settings.json'), JSON.stringify({ prefs: { welcomeSeen: true } }))
  chmodSync(locked, 0o555)
  try {
    accessSync(locked, constants.W_OK)
    console.log('  SKIP  an app data folder that is read only (this user can write everywhere)')
  } catch {
    const alone = await launch('second-start-read-only', { profile: locked, env: { REGATTA_CWD: '' } })
    alone.check('the app opens when its app data folder is read only', (await alone.app.windows()).length === 1 && !readdirSync(locked).includes('SingletonLock'))
    last.push(...(await alone.close()))
  } finally {
    chmodSync(locked, 0o755)
    clear(locked)
  }
  return [...results, ...last]
}
