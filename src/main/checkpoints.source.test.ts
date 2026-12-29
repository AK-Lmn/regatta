// Folders named like build output that hold files the project's git tracks. Those are source, so a step records them.

import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterAll, describe, expect, it, vi } from 'vitest'
import { leftOutFiles, type CheckpointStep } from '../shared/checkpoints'
import { Checkpoints, type CheckpointsDeps } from './checkpoints'

vi.setConfig({ testTimeout: 60_000 })

const cleanup: string[] = []
function temp(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'regatta-source-')))
  cleanup.push(dir)
  return dir
}
afterAll(() => {
  for (const dir of cleanup) rmSync(dir, { recursive: true, force: true })
})

const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@localhost', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8' })

function put(cwd: string, names: string[], text: string): void {
  for (const name of names) {
    mkdirSync(dirname(join(cwd, name)), { recursive: true })
    writeFileSync(join(cwd, name), text)
  }
}

/** A repository that tracks these files, each changed since the commit. */
function repository(...tracked: string[]): string {
  const cwd = temp()
  git(cwd, 'init', '-q')
  put(cwd, ['page.txt', ...tracked], 'committed\n')
  git(cwd, 'add', '-f', '.')
  git(cwd, 'commit', '-q', '-m', 'one')
  put(cwd, ['page.txt', ...tracked], 'mine\n')
  return cwd
}

function make(extra: Partial<CheckpointsDeps> = {}) {
  const base = temp()
  return new Checkpoints({ baseDir: () => base, emitChanged: () => {}, log: () => {}, retryDelayMs: 1, ...extra })
}

let turns = 0
/** One turn in this folder. The step it left, if there is one. */
async function turn(c: Checkpoints, cwd: string, work: () => void): Promise<CheckpointStep | undefined> {
  const label = `turn ${++turns}`
  await c.stepStart('s1', 'fake', cwd, label)
  work()
  await c.stepEnd('s1')
  return c.list('s1').find((s) => s.label === label)
}
const paths = (step: CheckpointStep | undefined): string[] => (step?.files ?? []).map((f) => f.path).sort()

describe('a folder named like build output that git tracks files in', () => {
  it.each([
    'src/build/compile.ts',
    'build/icon.svg',
    'dist/index.js',
    'packages/[a] b/target/main.rs',
    'build/tools/dist/run.sh'
  ])('is recorded and rolled back: %s', async (name) => {
    const cwd = repository(name)
    const c = make()
    const fresh = join(dirname(name), 'new.txt')
    const step = await turn(c, cwd, () => put(cwd, ['page.txt', name, fresh], 'agent\n'))
    expect(paths(step)).toEqual([name, fresh, 'page.txt'].sort())
    expect(step!.skipped).toBeUndefined()
    expect((await c.rollback(step!.id)).verified).toBe(true)
    expect([readFileSync(join(cwd, name), 'utf8'), existsSync(join(cwd, fresh))]).toEqual(['mine\n', false])
    // Also when it is all the turn changed.
    expect(paths(await turn(c, cwd, () => put(cwd, [name], 'again\n')))).toEqual([name])
  })

  it('is so when an agent works in a folder of the repository', async () => {
    const cwd = join(repository('app/build/a.txt', 'build/b.txt'), 'app')
    expect(paths(await turn(make(), cwd, () => put(cwd, ['build/a.txt'], 'agent\n')))).toEqual(['build/a.txt'])
  })

  it('leaves out what the project ignores in it, output beside it, and dependencies, tracked or not', async () => {
    const cwd = repository('build/icon.svg', 'node_modules/pkg/dist/index.js')
    writeFileSync(join(cwd, '.gitignore'), '/build/out/\n')
    const output = ['build/out/app.js', 'src/build/app.js', 'dist/app.js', 'node_modules/pkg/dist/index.js', 'node_modules/new.js']
    put(cwd, output, 'before\n')
    const c = make()
    const step = await turn(c, cwd, () => put(cwd, ['build/icon.svg', ...output], 'agent\n'))
    expect(paths(step)).toEqual(['build/icon.svg'])
    await c.rollback(step!.id)
    for (const name of output) expect(readFileSync(join(cwd, name), 'utf8')).toBe('agent\n')
  })

  it('is recorded for the files git tracks when the project ignores the folder as well, and says what is too large', async () => {
    const names = ['build/icon.svg', 'src/build/a.ts', 'dist/film.mov']
    const cwd = repository(...names)
    writeFileSync(join(cwd, '.gitignore'), 'build/\ndist/\n')
    put(cwd, ['build/app.js'], 'output\n')
    put(cwd, ['dist/film.mov'], 'x'.repeat(2000))
    const c = make({ maxFileBytes: 1000 })
    const step = await turn(c, cwd, () => {
      put(cwd, ['build/icon.svg', 'src/build/a.ts', 'build/app.js', 'build/new.js'], 'agent\n')
      put(cwd, ['dist/film.mov'], 'y'.repeat(2001))
    })
    expect(paths(step)).toEqual(['build/icon.svg', 'src/build/a.ts'])
    expect(leftOutFiles(step!)).toEqual({ text: 'dist/film.mov (larger than 1000 bytes)', count: 1 })
    expect((await c.rollback(step!.id)).verified).toBe(true)
    expect(['build/icon.svg', 'src/build/a.ts', 'build/app.js', 'build/new.js'].map((name) => readFileSync(join(cwd, name), 'utf8'))).toEqual(['mine\n', 'mine\n', 'agent\n', 'agent\n'])
    // Later turns too: one that removes a file, and one that changes nothing.
    const gone = await turn(c, cwd, () => rmSync(join(cwd, 'build', 'icon.svg')))
    await c.rollback(gone!.id)
    expect(readFileSync(join(cwd, 'build', 'icon.svg'), 'utf8')).toBe('mine\n')
    expect(await turn(c, cwd, () => {})).toBeUndefined()
  })

  it('keeps the rest of the snapshot when a folder is a link by now', async () => {
    const cwd = repository('build/icon.svg', 'dist/a.js', 'dist/lib/deep/b.js')
    writeFileSync(join(cwd, '.gitignore'), 'build/\ndist/\n')
    for (const [from, to] of [['build', 'art'], ['dist/lib', 'real']] as const) {
      renameSync(join(cwd, from), join(cwd, to))
      symlinkSync(join(cwd, to), join(cwd, from))
    }
    const c = make()
    const step = await turn(c, cwd, () => put(cwd, ['page.txt', 'art/icon.svg', 'dist/a.js', 'real/deep/b.js'], 'agent\n'))
    expect(step!.unprotected).toBeUndefined()
    expect(paths(step)).toEqual(['art/icon.svg', 'dist/a.js', 'page.txt', 'real/deep/b.js'])
  })

  it('never costs the output that was there when an agent adds the first file of it to git', async () => {
    const cwd = repository()
    put(cwd, ['build/app.js'], 'output\n')
    const c = make()
    const step = await turn(c, cwd, () => {
      put(cwd, ['page.txt', 'build/icon.svg'], 'agent\n')
      git(cwd, 'add', 'build/icon.svg')
    })
    await c.rollback(step!.id)
    expect(readFileSync(join(cwd, 'page.txt'), 'utf8')).toBe('mine\n')
    expect(readFileSync(join(cwd, 'build', 'app.js'), 'utf8')).toBe('output\n')
  })

  it('is still recorded in the turn that takes it out of git', async () => {
    const cwd = repository('build/icon.svg')
    const c = make()
    const step = await turn(c, cwd, () => {
      git(cwd, 'rm', '-r', '-q', '--cached', 'build')
      put(cwd, ['build/icon.svg'], 'agent\n')
    })
    expect(paths(step)).toEqual(['build/icon.svg'])
    await c.rollback(step!.id)
    expect(readFileSync(join(cwd, 'build', 'icon.svg'), 'utf8')).toBe('mine\n')
  })

  it.each([
    ['an ordinary index', () => []],
    ['a split index', () => [['update-index', '--split-index']]],
    ['a sparse index', () => [['sparse-checkout', 'set', '--cone', '--sparse-index', 'app']]]
  ])('is found in %s, and nothing in the repository of the project changes', async (_, prepare) => {
    const cwd = repository('app/build/icon.svg', 'other/build/icon.svg')
    git(cwd, 'commit', '-q', '-a', '-m', 'two')
    git(cwd, 'repack', '-a', '-d', '-q')
    for (const args of prepare()) git(cwd, ...args)
    // A git that marks a file as used gives it the time of now.
    const old = new Date(Date.now() - 3600_000)
    const files = readdirSync(join(cwd, '.git'), { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => join(e.parentPath, e.name))
    for (const file of files) utimesSync(file, old, old)
    const state = (): string[] => files.map((file) => `${file} ${statSync(file).mtimeMs} ${readFileSync(file).toString('base64')}`)
    const before = state()
    expect(paths(await turn(make(), cwd, () => put(cwd, ['app/build/icon.svg'], 'agent\n')))).toEqual(['app/build/icon.svg'])
    expect(state()).toEqual(before)
  })
})
