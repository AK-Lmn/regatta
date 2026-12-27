// The copies of node_modules a heat makes ahead: complete, one after another, and gone when nobody needs them.
// A `cp` of ours stands first on the PATH, so this also runs where the disk cannot clone files, and can hold a copy up.

import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, readlinkSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { IDENTITY, SCENARIOS, decideHeat, heat, laneOf, makeHarness, options, sh, temp, waitFor } from './engine.harness'
import type { Harness } from './engine.harness'
import { COPY_MARKER, provideModules, sweepStaging } from './git-ops'
import { ModulesSupply } from './modules-supply'

vi.setConfig({ testTimeout: 60_000 })

const savedPath = process.env['PATH']
let log = ''
let gate = ''

beforeEach(() => {
  const bin = temp('regatta-supply-bin-')
  log = join(bin, 'log')
  gate = join(bin, 'gate')
  mkdirSync(gate)
  // Every call takes the next number. While gate/<number> exists it waits before it copies.
  writeFileSync(
    join(bin, 'cp'),
    `#!/bin/sh
n=1; while ! mkdir '${bin}/call'$n 2>/dev/null; do n=$((n+1)); done
trap 'echo "stop $n" >> "${log}"; exit 143' TERM
echo "start $n" >> '${log}'
while [ -e '${gate}/'$n ]; do sleep 0.05; done
while [ "$1" = -c ] || [ "$1" = -R ] || [ "$1" = -P ] || [ "$1" = --reflink=always ]; do shift; done
/bin/cp -R -P "$@"; r=$?
echo "end $n" >> '${log}'
exit $r
`,
    { mode: 0o755 }
  )
  // Removals are noted when they begin. While gate/rm exists they take their time.
  writeFileSync(join(bin, 'rm'), `#!/bin/sh\necho "remove" >> '${log}'\nwhile [ -e '${gate}/rm' ]; do sleep 0.05; done\nexec /bin/rm "$@"\n`, { mode: 0o755 })
  process.env['PATH'] = `${bin}:${savedPath}`
})

afterEach(() => {
  process.env['PATH'] = savedPath
})

const calls = (word = 'start'): number => (existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter((line) => line.startsWith(word)).length : 0)
const hold = (...numbers: number[]): void => numbers.forEach((n) => writeFileSync(join(gate, String(n)), ''))
const letGo = (n: number): void => rmSync(join(gate, String(n)))

/** Every entry with its kind, mode, content or target. */
function listing(root: string): string[] {
  const out: string[] = []
  const walk = (dir: string, rel: string): void => {
    for (const name of readdirSync(dir).sort()) {
      if (rel === '' && name === COPY_MARKER) continue
      const path = join(dir, name)
      const st = lstatSync(path)
      const mode = (st.mode & 0o777).toString(8)
      if (st.isSymbolicLink()) out.push(`${rel}${name} -> ${readlinkSync(path)}`)
      else if (st.isDirectory()) {
        out.push(`${rel}${name}/ ${mode}`)
        walk(path, `${rel}${name}/`)
      } else out.push(`${rel}${name} ${mode} ${readFileSync(path, 'utf8')}`)
    }
  }
  walk(root, '')
  return out
}

function fillModules(modules: string, packages: number): void {
  for (let i = 0; i < packages; i++) {
    mkdirSync(join(modules, `pkg${i}`, 'lib'), { recursive: true })
    writeFileSync(join(modules, `pkg${i}`, 'lib', 'index.js'), `module.exports = ${i}\n`)
  }
}

function withModules(harness: Harness): void {
  fillModules(join(harness.repo, 'node_modules'), 3)
}

describe('one copy', () => {
  it('holds everything, made by several cp side by side but never more than four, and shares no file with the project', async () => {
    const project = temp('regatta-supply-project-')
    const modules = join(project, 'node_modules')
    fillModules(modules, 130)
    mkdirSync(join(modules, '@scope', 'one'), { recursive: true })
    writeFileSync(join(modules, '@scope', 'one', 'a b.js'), 'x')
    writeFileSync(join(modules, '-R'), 'a name like an option')
    mkdirSync(join(modules, 'new\nline'))
    writeFileSync(join(modules, 'pkg1', 'run.sh'), '#!/bin/sh\n')
    chmodSync(join(modules, 'pkg1', 'run.sh'), 0o755)
    mkdirSync(join(modules, '.bin'))
    symlinkSync('../pkg1/run.sh', join(modules, '.bin', 'run'))
    for (let i = 0; i < 50; i++) {
      mkdirSync(join(modules, '.pnpm', `dep${i}@1`, 'node_modules', `dep${i}`), { recursive: true })
      writeFileSync(join(modules, '.pnpm', `dep${i}@1`, 'node_modules', `dep${i}`, 'index.js'), String(i))
    }
    symlinkSync('.pnpm/dep1@1/node_modules/dep1', join(modules, 'dep1'))
    const before = listing(modules)
    const worktree = join(temp('regatta-supply-wt-'), 'lane')
    mkdirSync(worktree)

    hold(1, 2, 3, 4, 5, 6, 7, 8, 9, 10)
    const providing = provideModules(project, worktree)
    await waitFor('the first cp', () => calls() > 0)
    await new Promise((resolve) => setTimeout(resolve, 500))
    expect(calls()).toBeLessThanOrEqual(4)
    for (let n = 1; n <= 10; n++) letGo(n)
    const provided = await providing

    expect(provided.note).toBeNull()
    expect(listing(join(worktree, 'node_modules'))).toEqual(before)
    expect(listing(modules)).toEqual(before)
    for (const file of ['pkg1/run.sh', '.pnpm/dep1@1/node_modules/dep1/index.js']) {
      expect(statSync(join(worktree, 'node_modules', file)).ino).not.toBe(statSync(join(modules, file)).ino)
      expect(statSync(join(modules, file)).nlink).toBe(1)
    }
    expect(readdirSync(join(worktree, '..'))).toEqual(['lane'])
    // 135 entries at the top and 50 in the store, 20 to a call.
    expect(calls()).toBe(10)
  })

  it('fails as a whole when one cp fails, and leaves nothing', async () => {
    const project = temp('regatta-supply-project-')
    fillModules(join(project, 'node_modules'), 60)
    chmodSync(join(project, 'node_modules', 'pkg7', 'lib', 'index.js'), 0o000)
    if (process.getuid?.() === 0) return
    const worktree = join(temp('regatta-supply-wt-'), 'lane')
    mkdirSync(worktree)
    expect(await provideModules(project, worktree)).toEqual({ clone: null, note: expect.stringContaining('were not copied') })
    expect(readdirSync(join(worktree, '..'))).toEqual(['lane'])
    expect(readdirSync(worktree)).toEqual([])
  })
})

describe('a heat with dependencies', () => {
  it('starts the first agent while the copy for the second lane is still being made', async () => {
    const harness = makeHarness(['claude', 'codex'], { claude: { ...SCENARIOS['good']!, delayMs: 1500 }, codex: SCENARIOS['good']! })
    withModules(harness)
    const gone = Number(execFileSync('sh', ['-c', 'echo $$'], { encoding: 'utf8' }))
    mkdirSync(join(harness.worktrees, '.regatta-tmp', `copy-${gone}-crash1`, 'node_modules'), { recursive: true })
    hold(3) // baseline, first lane, second lane
    const id = (await harness.engine.start(options(['claude', 'codex']))).id
    await waitFor('the first agent', () => harness.runs.length === 1)
    // Either lane may be first: their worktrees are made side by side, and the earlier copy goes to the one that is ready.
    // The other one has no agent as long as its copy is held.
    const { lanes } = heat(harness, id)
    const waiting = lanes.find((lane) => lane.phase === 'preparing')!
    const first = lanes.find((lane) => lane !== waiting)!
    expect(existsSync(join(first.worktree!, 'node_modules', 'pkg1', 'lib', 'index.js'))).toBe(true)
    await waitFor('the held copy', () => calls() === 3)
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect(laneOf(heat(harness, id), waiting.agent).phase).toBe('preparing')
    expect(harness.runs).toHaveLength(1)
    expect(calls('end')).toBe(2)
    letGo(3)
    await waitFor('the decision', () => heat(harness, id).status === 'decided')
    // One for the baseline and two for each lane, as before.
    expect(calls()).toBe(5)
    expect(readdirSync(harness.worktrees).filter((name) => !/^heat-\w+-(claude|codex)$/.test(name))).toEqual([])
  })

  it('makes the copy for the checks while the agent works', async () => {
    const harness = makeHarness(['claude', 'codex'], { claude: { ...SCENARIOS['good']!, delayMs: 50_000 }, codex: { ...SCENARIOS['good']!, delayMs: 50_000 } })
    withModules(harness)
    const id = (await harness.engine.start(options(['claude', 'codex']))).id
    await waitFor('all copies', () => calls('end') === 5)
    expect(heat(harness, id).lanes.map((lane) => lane.phase)).toEqual(['running', 'running'])
    await harness.engine.discard(id)
  })

  it('leaves nothing behind when it is discarded in the middle of a copy', async () => {
    const harness = makeHarness(['claude', 'codex'], { claude: { ...SCENARIOS['good']!, delayMs: 30_000 }, codex: SCENARIOS['good']! })
    withModules(harness)
    hold(3, 4, 5)
    const id = (await harness.engine.start(options(['claude', 'codex']))).id
    await waitFor('the third copy', () => calls() === 3)
    await waitFor('the first agent', () => harness.runs.length === 1)
    await harness.engine.discard(id)
    expect(calls('stop')).toBe(1)
    expect(calls()).toBe(3)
    expect(readdirSync(harness.worktrees).filter((name) => name !== '.regatta-trash')).toEqual([])
  })

  it('leaves nothing behind when it is discarded while a finished copy waits for its lane', async () => {
    const harness = makeHarness(['claude', 'codex'], { claude: SCENARIOS['good']!, codex: SCENARIOS['good']! })
    withModules(harness)
    hold(3)
    const checks = [{ name: 'slow', command: 'sleep 20', kind: 'required' as const }]
    const { id } = await harness.engine.start(options(['claude', 'codex'], { checks }))
    await waitFor('the third copy', () => calls() === 3)
    await harness.engine.discard(id)
    expect(calls('stop')).toBe(1)
    expect(readdirSync(harness.worktrees).filter((name) => name !== '.regatta-trash')).toEqual([])
  })

  it('leaves nothing behind when the app quits: finished copies nobody took and the one in the making', async () => {
    const harness = makeHarness(['claude', 'codex'], { claude: SCENARIOS['good']!, codex: SCENARIOS['good']! })
    withModules(harness)
    hold(3)
    const checks = [{ name: 'slow', command: 'sleep 20', kind: 'required' as const }]
    await harness.engine.start(options(['claude', 'codex'], { checks }))
    await waitFor('the third copy', () => calls() === 3)
    // The baseline's own folder is empty by now and on its way out.
    await waitFor('two copies', () => readdirSync(join(harness.worktrees, '.regatta-tmp')).length === 2)
    const before = calls('remove')
    writeFileSync(join(gate, 'rm'), '')
    await harness.engine.quit()
    // The app may end now: the removals of both have begun, but it does not wait for them.
    await waitFor('the copy to stop', () => calls('stop') === 1)
    await waitFor('both removals', () => calls('remove') >= before + 2, 1500)
    expect(existsSync(join(harness.worktrees, '.regatta-tmp'))).toBe(true)
    rmSync(join(gate, 'rm'))
    await waitFor('the copies to go', () => !existsSync(join(harness.worktrees, '.regatta-tmp')))
    expect(calls()).toBe(3)
  })

  it('makes no copy when the commit brings its own node_modules, or a setup command is given', async () => {
    const harness = makeHarness(['claude', 'codex'], { claude: SCENARIOS['good']!, codex: SCENARIOS['good']! })
    withModules(harness)
    await decideHeat(harness, ['claude', 'codex'], { setup: 'true' })
    expect(calls()).toBe(0)
    sh(['add', '-f', '.'], harness.repo)
    sh([...IDENTITY, 'commit', '-m', 'bring the dependencies'], harness.repo)
    await decideHeat(harness, ['claude', 'codex'])
    expect(calls()).toBe(0)
  })
})

describe('the folder copies are made in', () => {
  it('is cleaned of copies whose Regatta is gone or that are older than a day, not of others', async () => {
    const base = join(temp('regatta-supply-base-'), '.regatta-tmp')
    const gone = Number(execFileSync('sh', ['-c', 'echo $$'], { encoding: 'utf8' }))
    // The parent stands for a program that got the id of a Regatta from before the computer was restarted.
    const [dead, reused, young] = [`copy-${gone}-abc123`, `copy-${process.ppid}-old123`, `copy-${process.ppid}-abc123`]
    const others = [`copy-${process.pid}-abc123`, 'copy-abc123', 'notes']
    for (const name of [dead, reused, young, ...others]) mkdirSync(join(base, name), { recursive: true })
    const hours = (n: number): Date => new Date(Date.now() - n * 3_600_000)
    utimesSync(join(base, reused), hours(25), hours(25))
    utimesSync(join(base, young), hours(23), hours(23))
    for (const name of others) utimesSync(join(base, name), hours(99), hours(99))
    sweepStaging(base)
    await waitFor('the old copies to go', () => !existsSync(join(base, dead)) && !existsSync(join(base, reused)))
    expect(readdirSync(base).sort()).toEqual([young, ...others].sort())
  })

  it('does not hold a copy after close, taken ones excepted', async () => {
    const project = temp('regatta-supply-project-')
    fillModules(join(project, 'node_modules'), 2)
    const dir = temp('regatta-supply-wt-')
    mkdirSync(join(dir, 'lane'))
    const supply = new ModulesSupply(project, dir, new AbortController().signal)
    supply.expect(3)
    expect((await supply.provide(join(dir, 'lane'))).clone).not.toBeNull()
    await supply.close()
    expect(readdirSync(dir)).toEqual(['lane'])
    await expect(supply.provide(join(dir, 'lane'))).rejects.toThrow('Cancelled')
  })
})
