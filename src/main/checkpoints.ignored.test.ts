// A file that git ignores is in no checkpoint. A step names the few a person would miss, and stays quiet about all others.

import { execFileSync } from 'node:child_process'
import {
  appendFileSync,
  chmodSync,
  closeSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterAll, describe, expect, it, vi } from 'vitest'
import { leftOutFiles, leftOutSentence, type CheckpointStep } from '../shared/checkpoints'
import { Checkpoints, type CheckpointsDeps } from './checkpoints'

vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 })

const cleanup: string[] = []
function temp(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'regatta-ignored-')))
  cleanup.push(dir)
  return dir
}
afterAll(() => {
  for (const dir of cleanup) rmSync(dir, { recursive: true, force: true })
})

const SECRET = 'TOKEN=only-copy\n'
const RULES = ['.env*', '.dev.vars*', '*.local.json', '*.log', '*.db', 'config.json', 'node_modules/', 'dist/']

function put(cwd: string, files: Record<string, string>): void {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(cwd, path)), { recursive: true })
    writeFileSync(join(cwd, path), text)
  }
}

/** A project with one recorded file and what `files` says, most of it ignored. */
function project(files: Record<string, string> = {}): string {
  const cwd = temp()
  execFileSync('git', ['init', '-q'], { cwd })
  put(cwd, { '.gitignore': `${RULES.join('\n')}\n`, 'page.txt': 'before\n', ...files })
  return cwd
}

const make = (base = temp(), deps: Partial<CheckpointsDeps> = {}): Checkpoints =>
  new Checkpoints({ baseDir: () => base, emitChanged: () => {}, log: () => {}, retryDelayMs: 1, ...deps })

let turns = 0
async function turn(c: Checkpoints, cwd: string, work: () => void, label = `turn ${++turns}`): Promise<CheckpointStep | undefined> {
  await c.stepStart('s1', 'fake', cwd, label)
  work()
  await c.stepEnd('s1')
  return c.list('s1').find((s) => s.label === label)
}

/** What a turn says that changed `page.txt` and did `work`. */
async function said(cwd: string, work: () => void, c = make()): Promise<string | undefined> {
  const step = await turn(c, cwd, () => {
    appendFileSync(join(cwd, 'page.txt'), 'agent\n')
    work()
  })
  expect(step!.files.map((f) => f.path)).toContain('page.txt')
  return leftOutFiles(step!)?.text
}

function shadowDirOf(base: string): string {
  return join(base, readdirSync(base)[0]!)
}

describe('an ignored file that a person would miss', () => {
  it.each<[string, (file: string) => void]>([
    ['overwritten', (file) => writeFileSync(file, 'TOKEN=other\n')],
    ['overwritten with as many bytes', (file) => writeFileSync(file, SECRET.toUpperCase())],
    ['replaced by another file', (file) => { writeFileSync(`${file}.tmp`, SECRET); renameSync(`${file}.tmp`, file) }],
    ['deleted', (file) => rmSync(file)]
  ])('is named when it was %s, and a roll back leaves it as it is', async (_, change) => {
    const cwd = project({ '.env': SECRET })
    const env = (): string | null => (readdirSync(cwd).includes('.env') ? readFileSync(join(cwd, '.env'), 'utf8') : null)
    const base = temp()
    const c = make(base)
    const step = await turn(c, cwd, () => {
      writeFileSync(join(cwd, 'page.txt'), 'agent\n')
      change(join(cwd, '.env'))
    })
    expect(leftOutFiles(step!)).toEqual({ text: '.env (ignored by git)', count: 1 })
    expect(leftOutSentence(leftOutFiles(step!)!, 'A roll back')).toBe('Not recorded: .env (ignored by git). A roll back leaves it as it is.')
    // Still there after a restart.
    const again = make(base)
    expect(leftOutFiles(again.list('s1')[0]!)?.text).toBe('.env (ignored by git)')
    const after = env()
    expect((await again.rollback(step!.id)).verified).toBe(true)
    expect(readFileSync(join(cwd, 'page.txt'), 'utf8')).toBe('before\n')
    expect(env()).toBe(after)
  })

  it('is named when it is made in the turn, at any depth', async () => {
    const cwd = project()
    const c = make()
    for (const path of ['.env', '.env.local', '.envrc-dev', '.env-production', 'packages/api/.env', '.dev.vars', '.dev.vars.staging']) {
      expect(await said(cwd, () => put(cwd, { [path]: 'agent\n' }), c), path).toBe(`${path} (ignored by git)`)
    }
  })

  it('does not pass for a turn that changed nothing when it was the only one', async () => {
    const cwd = project({ '.env': SECRET })
    const step = await turn(make(), cwd, () => rmSync(join(cwd, '.env')))
    expect(step).toMatchObject({
      files: [],
      blockedReason: 'This turn is not protected: only changes to excluded files were detected, .env (ignored by git)'
    })
  })

  it('counts for the file a link leads to without opening either file', async () => {
    const shared = join(temp(), 'shared.env')
    writeFileSync(shared, SECRET)
    const cwd = project()
    symlinkSync(shared, join(cwd, '.env'))
    expect(await said(cwd, () => writeFileSync(shared, 'TOKEN=agent\n'))).toBe('.env (ignored by git)')
  })

  it.each(['start', 'end'] as const)('says nothing when a folder cannot be read at the %s', async (when) => {
    if (process.platform === 'win32' || process.getuid?.() === 0) return
    const cwd = project({ 'closed/.env': SECRET })
    const closed = join(cwd, 'closed')
    if (when === 'start') chmodSync(closed, 0o000)
    try {
      // The folder's own access change is still named. What matters here is that no ignored file beside it is.
      const text = await said(cwd, () => {
        chmodSync(closed, when === 'start' ? 0o755 : 0o000)
      })
      expect(text ?? '').not.toContain('.env')
    } finally {
      chmodSync(closed, 0o755)
    }
  })

  it('does not blame a link for a target inside the project that the step holds', async () => {
    const cwd = project({ 'target.env': 'before\n' })
    symlinkSync('target.env', join(cwd, '.env'))
    const step = await turn(make(), cwd, () => writeFileSync(join(cwd, 'target.env'), 'agent\n'))
    expect(step!.files.map((f) => f.path)).toContain('target.env')
    expect(leftOutFiles(step!)).toBeNull()
  })

  it('does not call an unreadable link target a change', async () => {
    if (process.platform === 'win32' || process.getuid?.() === 0) return
    const closed = join(temp(), 'closed')
    mkdirSync(closed)
    writeFileSync(join(closed, 'target'), SECRET)
    const cwd = project()
    symlinkSync(join(closed, 'target'), join(cwd, '.env'))
    try {
      expect(await said(cwd, () => chmodSync(closed, 0o000))).toBeUndefined()
    } finally {
      chmodSync(closed, 0o755)
    }
  })

  it('does not mistake metadata that cannot be read for a missing file', async () => {
    if (process.platform === 'win32' || process.getuid?.() === 0) return
    const closed = join(temp(), 'closed')
    mkdirSync(closed)
    writeFileSync(join(closed, 'target-one'), SECRET)
    writeFileSync(join(closed, 'target-two-longer'), SECRET)
    chmodSync(closed, 0o000)
    const cwd = project()
    symlinkSync(join(closed, 'target-one'), join(cwd, '.env'))
    try {
      // Both ends are unreadable. Treating both as "gone" would make this replacement invisible.
      expect(
        await said(cwd, () => {
          rmSync(join(cwd, '.env'))
          symlinkSync(join(closed, 'target-two-longer'), join(cwd, '.env'))
        })
      ).toBe('.env (ignored by git)')
    } finally {
      chmodSync(closed, 0o755)
    }
  })

  it('is not named when the step holds it, since the project stopped ignoring it', async () => {
    const cwd = project({ '.env': SECRET })
    const c = make()
    expect(await said(cwd, () => put(cwd, { '.gitignore': '*.log\n', '.env': 'agent\n' }), c)).toBeUndefined()
    expect(readFileSync(join(cwd, '.env'), 'utf8')).toBe('agent\n')
  })

  it('is recorded when only the project own info exclude ignores it, so no ignored notice is made', async () => {
    const cwd = project()
    writeFileSync(join(cwd, '.gitignore'), '*.log\n')
    writeFileSync(join(cwd, '.git', 'info', 'exclude'), '.env\n')
    const step = await turn(make(), cwd, () => put(cwd, { '.env': SECRET, 'page.txt': 'agent\n' }))
    expect(step!.files.map((f) => f.path)).toContain('.env')
    expect(leftOutFiles(step!)).toBeNull()
  })

  it('has its content neither in the store nor in the log', async () => {
    const cwd = project({ '.env': SECRET })
    const base = temp()
    const logged: unknown[] = []
    if (process.platform !== 'win32') chmodSync(join(cwd, '.env'), 0o000)
    const c = new Checkpoints({ baseDir: () => base, emitChanged: () => {}, log: (...all) => logged.push(...all), retryDelayMs: 1 })
    expect(await said(cwd, () => { rmSync(join(cwd, '.env')); put(cwd, { '.env': 'TOKEN=agent-copy\n' }) }, c)).toBe('.env (ignored by git)')
    const store = shadowDirOf(base)
    expect(readFileSync(join(store, 'steps.json'), 'utf8')).not.toMatch(/only-copy|agent-copy/)
    const objects = execFileSync('git', ['--git-dir', join(store, 'git'), 'cat-file', '--batch-all-objects', '--batch'], { encoding: 'utf8' })
    expect(objects).toContain('before')
    expect(objects).not.toMatch(/only-copy|agent-copy/)
    expect(logged).toEqual([])
  })
})

describe('says nothing', () => {
  it('about examples, logs, databases, config.json and local JSON files that programs can write', async () => {
    const quiet = [
      '.env.example',
      '.env.sample',
      '.env.template',
      '.dev.vars.example',
      'app.local.json',
      '.claude/settings.local.json',
      'config.json',
      'debug.log',
      'app.db',
      'node_modules/.env',
      'dist/.env'
    ]
    const cwd = project()
    expect(await said(cwd, () => put(cwd, Object.fromEntries(quiet.map((path) => [path, 'agent\n']))))).toBeUndefined()
  })

  it('about an ignored file that was only read, and leaves no step for it', async () => {
    const cwd = project({ '.env': SECRET })
    expect(await turn(make(), cwd, () => void readFileSync(join(cwd, '.env')))).toBeUndefined()
  })
})

describe('the bounds of the notice', () => {
  async function realTurn(c: Checkpoints, cwd: string, label: string): Promise<void> {
    await c.stepStart('s1', 'fake', cwd, label)
    appendFileSync(join(cwd, 'page.txt'), `${label}\n`)
    await c.stepEnd('s1')
  }

  async function ignoredTurn(c: Checkpoints, cwd: string, label: string): Promise<void> {
    await c.stepStart('s1', 'fake', cwd, label)
    writeFileSync(join(cwd, '.env'), `${label}\n`)
    await c.stepEnd('s1')
  }

  it('does not count an ignored-only record toward the step limit', async () => {
    const cwd = project({ '.env': SECRET })
    const c = make(temp(), { maxSteps: 3, maxIgnoredOnlyRecords: 2 })
    await realTurn(c, cwd, 'one')
    await realTurn(c, cwd, 'two')
    await ignoredTurn(c, cwd, 'env notice')
    await realTurn(c, cwd, 'three')
    let labels = c.list('s1').map((s) => s.label)
    expect(labels).toEqual(expect.arrayContaining(['one', 'two', 'three', 'env notice']))
    await realTurn(c, cwd, 'four')
    labels = c.list('s1').map((s) => s.label)
    expect(labels).not.toContain('one')
    expect(labels).toEqual(expect.arrayContaining(['two', 'three', 'four', 'env notice']))
  })

  it('gives ignored-only records their own small limit and keeps failed records', async () => {
    const cwd = project({ '.env': SECRET })
    const base = temp()
    const c = make(base, { maxFailedRecords: 1, maxIgnoredOnlyRecords: 2 })
    await c.stepStart('s1', 'fake', cwd, 'failed turn')
    appendFileSync(join(cwd, 'page.txt'), 'failed\n')
    const lock = join(shadowDirOf(base), 'index.lock')
    const held = openSync(lock, 'wx')
    await expect(c.stepEnd('s1')).rejects.toThrow()
    closeSync(held)
    rmSync(lock)
    for (const label of ['env one', 'env two', 'env three']) await ignoredTurn(c, cwd, label)
    const steps = c.list('s1')
    expect(steps.filter((s) => s.failed).map((s) => s.label)).toEqual(['failed turn'])
    expect(steps.map((s) => s.label).filter((label) => label.startsWith('env ')).sort()).toEqual(['env three', 'env two'])
    const again = make(base, { maxFailedRecords: 1, maxIgnoredOnlyRecords: 2 })
    const restored = again.list('s1')
    expect(restored.filter((s) => s.failed).map((s) => s.label)).toEqual(['failed turn'])
    expect(restored.map((s) => s.label).filter((label) => label.startsWith('env ')).sort()).toEqual(['env three', 'env two'])
  })

  it('keeps inner repository warnings in front of ignored names', async () => {
    const cwd = project()
    const inner = join(cwd, 'inner')
    mkdirSync(inner)
    execFileSync('git', ['init', '-q'], { cwd: inner })
    writeFileSync(join(inner, 'notes.txt'), 'one\n')
    execFileSync('git', ['add', '.'], { cwd: inner })
    execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@localhost', '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'one'], { cwd: inner })
    const step = await turn(make(), cwd, () => {
      writeFileSync(join(cwd, 'page.txt'), 'agent\n')
      writeFileSync(join(inner, 'notes.txt'), 'two\n')
      for (let i = 0; i < 120; i++) writeFileSync(join(cwd, `.env-${i}`), 'x')
    })
    expect(step!.skipped!.length).toBe(100)
    expect(step!.skipped!.some((s) => s.path === 'inner/' && s.changed)).toBe(true)
    expect(leftOutFiles(step!)?.text).toContain('inner/ (a git repository of its own)')
  })

  it('stays quiet when more than 200 matching names are there', async () => {
    const cwd = project()
    put(cwd, Object.fromEntries(Array.from({ length: 201 }, (_, i) => [`.env-${i}`, 'x'])))
    const text = await said(cwd, () => writeFileSync(join(cwd, '.env-0'), 'changed'))
    expect(text ?? '').not.toContain('.env-0')
  })

  it('survives 200,000 ignored files whose names match', async () => {
    const cwd = project()
    for (let dir = 0; dir < 200; dir++) {
      const folder = join(cwd, `part${dir}`)
      mkdirSync(folder)
      // Small batches: some file systems cap how many links one file may have.
      for (let batch = 0; batch < 10; batch++) {
        const seed = join(folder, `seed${batch}`)
        writeFileSync(seed, '')
        for (let i = batch * 100; i < batch * 100 + 100; i++) linkSync(seed, join(folder, `.env-${i}`))
        rmSync(seed)
      }
    }
    const step = await turn(make(), cwd, () => appendFileSync(join(cwd, 'page.txt'), 'agent\n'))
    expect(step).toBeDefined()
    expect(step!.files.map((f) => f.path)).toContain('page.txt')
  }, 120_000)

  it('lets the end snapshot finish when the extra ignored listing hangs, and does not look during a safety copy', async () => {
    if (process.platform === 'win32') return
    const shim = temp()
    const bin = join(shim, 'bin')
    mkdirSync(bin)
    const log = join(shim, 'git.log')
    const hang = join(shim, 'hang')
    const real = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim()
    writeFileSync(
      join(bin, 'git'),
      `#!/bin/sh\nprintf '%s\\n' "$*" >> "$REGATTA_TEST_GIT_LOG" 2>/dev/null || true\ncase " $* " in\n  *"ls-files -z -o -i --exclude-standard --directory"*) [ -f "$REGATTA_TEST_GIT_HANG" ] && exec sleep 30 ;;\nesac\nexec '${real}' "$@"\n`,
      { mode: 0o755 }
    )
    const beforePath = process.env['PATH']
    const beforeLog = process.env['REGATTA_TEST_GIT_LOG']
    const beforeHang = process.env['REGATTA_TEST_GIT_HANG']
    process.env['PATH'] = `${bin}:${beforePath}`
    process.env['REGATTA_TEST_GIT_LOG'] = log
    process.env['REGATTA_TEST_GIT_HANG'] = hang
    try {
      const cwd = project({ '.env': SECRET })
      const c = make()
      const label = 'hung listing'
      await c.stepStart('s1', 'fake', cwd, label)
      appendFileSync(join(cwd, 'page.txt'), 'agent\n')
      writeFileSync(join(cwd, '.env'), 'agent\n')
      writeFileSync(hang, '')
      const began = performance.now()
      await c.stepEnd('s1')
      expect(performance.now() - began).toBeLessThan(8000)
      rmSync(hang)
      const step = c.list('s1').find((s) => s.label === label)!
      expect(step).toBeDefined()
      expect(leftOutFiles(step)).toBeNull()
      const count = (): number => readFileSync(log, 'utf8').split('\n').filter((line) => line.includes('ls-files -z -o -i --exclude-standard --directory')).length
      const beforeRollback = count()
      expect(beforeRollback).toBeGreaterThan(0)
      expect((await c.rollback(step.id)).verified).toBe(true)
      expect(count()).toBe(beforeRollback)
      expect((await c.redo(step.id)).verified).toBe(true)
      expect(count()).toBe(beforeRollback)
    } finally {
      process.env['PATH'] = beforePath
      if (beforeLog === undefined) delete process.env['REGATTA_TEST_GIT_LOG']
      else process.env['REGATTA_TEST_GIT_LOG'] = beforeLog
      if (beforeHang === undefined) delete process.env['REGATTA_TEST_GIT_HANG']
      else process.env['REGATTA_TEST_GIT_HANG'] = beforeHang
    }
  })
})
