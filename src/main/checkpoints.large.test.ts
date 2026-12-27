// Checkpoints in projects with many files: the first record is one pack instead of thousands of flushed files, it can be
// made before the first step needs it, and a snapshot that was cut short does not stop every later one.

import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it, vi } from 'vitest'
import { Checkpoints, type CheckpointsDeps } from './checkpoints'

vi.setConfig({ testTimeout: 60_000 })

const cleanup: string[] = []
const children: number[] = []

function temp(prefix: string): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)))
  cleanup.push(dir)
  return dir
}

afterAll(() => {
  for (const pid of children) {
    try {
      process.kill(-pid, 'SIGKILL')
    } catch {
      // already gone
    }
  }
  for (const dir of cleanup) rmSync(dir, { recursive: true, force: true })
})

/** A folder with `count` different files in folders of 50, one of them empty. */
function project(count: number): string {
  const dir = temp('regatta-large-')
  for (let i = 0; i < count; i++) {
    const folder = join(dir, `part${Math.floor(i / 50)}`)
    mkdirSync(folder, { recursive: true })
    writeFileSync(join(folder, `f${i}.txt`), i === 7 ? '' : `file ${i}\r\n`)
  }
  return dir
}

function make(extra: Partial<CheckpointsDeps> = {}, base = temp('regatta-large-base-')) {
  const logs: string[] = []
  const c = new Checkpoints({ baseDir: () => base, emitChanged: () => {}, log: (m) => logs.push(m), retryDelayMs: 1, ...extra })
  return { c, base, logs }
}

function shadowDirOf(base: string): string {
  const dirs = readdirSync(base).filter((name) => statSync(join(base, name)).isDirectory())
  if (dirs.length !== 1) throw new Error(`expected one shadow folder, found ${dirs.length}`)
  return join(base, dirs[0]!)
}

function shadowGit(base: string, args: string[]): string {
  const dir = shadowDirOf(base)
  return execFileSync('git', args, { cwd: dir, encoding: 'utf8', env: { ...process.env, GIT_DIR: join(dir, 'git'), GIT_INDEX_FILE: join(dir, 'index') } })
}

/** How many objects the store holds as single files, in packs, and how many packs there are. */
function objects(base: string): { loose: number; packed: number; packs: number } {
  const lines = new Map(shadowGit(base, ['count-objects', '-v']).split('\n').map((l) => l.split(': ') as [string, string]))
  return { loose: Number(lines.get('count')), packed: Number(lines.get('in-pack')), packs: Number(lines.get('packs')) }
}

describe('a project with many files', () => {
  it('stores the files of the first snapshot in one pack and rolls back from it', async () => {
    const cwd = project(300)
    const { c, base } = make()
    await c.stepStart('s1', 'fake', cwd, 'edit')

    const first = objects(base)
    expect(first.packs).toBe(1)
    expect(first.packed).toBeGreaterThanOrEqual(299)
    // What is left are the folders, the empty file and the commit.
    expect(first.loose).toBeLessThan(20)

    writeFileSync(join(cwd, 'part1', 'f60.txt'), 'agent\n')
    writeFileSync(join(cwd, 'part0', 'f7.txt'), 'agent\n')
    rmSync(join(cwd, 'part2', 'f120.txt'))
    await c.stepEnd('s1')
    const step = c.list('s1')[0]!
    expect(step.files.map((f) => f.path).sort()).toEqual(['part0/f7.txt', 'part1/f60.txt', 'part2/f120.txt'])
    const res = await c.rollback(step.id)

    expect(res.verified).toBe(true)
    expect(readFileSync(join(cwd, 'part1', 'f60.txt'), 'utf8')).toBe('file 60\r\n')
    expect(readFileSync(join(cwd, 'part0', 'f7.txt'), 'utf8')).toBe('')
    expect(readFileSync(join(cwd, 'part2', 'f120.txt'), 'utf8')).toBe('file 120\r\n')
    expect(() => shadowGit(base, ['fsck', '--full', '--strict'])).not.toThrow()
  })

  it('makes no pack for the few files of an ordinary step', async () => {
    const cwd = project(300)
    const { c, base } = make()
    for (let i = 0; i < 3; i++) {
      await c.stepStart('s1', 'fake', cwd, `edit ${i}`)
      writeFileSync(join(cwd, 'part0', 'f1.txt'), `agent ${i}\n`)
      await c.stepEnd('s1')
    }
    expect(c.list('s1')).toHaveLength(3)
    expect(objects(base).packs).toBe(1)
  })
})

describe('recording a folder before its first step', () => {
  it('stores the files, records no step, and leaves the first step to see what is there by then', async () => {
    const cwd = project(120)
    const { c, base } = make()
    await c.prepare(cwd)
    expect(objects(base).packed).toBeGreaterThanOrEqual(119)
    expect(c.list('s1')).toEqual([])
    expect(shadowGit(base, ['for-each-ref'])).toBe('')

    writeFileSync(join(cwd, 'part0', 'f1.txt'), 'edited by the user before Enter\n')
    await c.stepStart('s1', 'fake', cwd, 'edit')
    writeFileSync(join(cwd, 'part0', 'f1.txt'), 'agent\n')
    await c.stepEnd('s1')
    await c.rollback(c.list('s1')[0]!.id)
    expect(readFileSync(join(cwd, 'part0', 'f1.txt'), 'utf8')).toBe('edited by the user before Enter\n')
  })

  it('does nothing for a folder that was recorded before', async () => {
    const cwd = project(3)
    const { c, base } = make()
    await c.prepare(cwd)
    const index = statSync(join(shadowDirOf(base), 'index'))
    writeFileSync(join(cwd, 'part0', 'new.txt'), 'new\n')
    await c.prepare(cwd)
    expect(statSync(join(shadowDirOf(base), 'index')).ino).toBe(index.ino)
    expect(shadowGit(base, ['ls-files'])).not.toContain('new.txt')
  })

  it('leaves a folder that holds the checkpoint storage alone, and survives one that is gone', async () => {
    const cwd = project(3)
    const store = join(cwd, 'store')
    const { c, logs } = make({}, store)
    await c.prepare(cwd)
    expect(readdirSync(store)).toEqual([])
    await c.prepare(join(cwd, 'missing'))
    expect(logs.join('\n')).toContain('missing')
  })
})

describe('a snapshot that was cut short', () => {
  it('lets a git that ran too long remove its lock', async () => {
    const cwd = project(3)
    const { c, base } = make({ gitTimeoutMs: 1500 })
    const real = execFileSync('which', ['git'], { encoding: 'utf8' }).trim()
    const bin = temp('regatta-large-bin-')
    // As git does: a lock while it works, removed when it is asked to stop.
    writeFileSync(
      join(bin, 'git'),
      `#!/bin/sh\nfor a in "$@"; do\n  if [ "$a" = add ]; then\n    trap 'rm -f "$GIT_INDEX_FILE.lock"; exit 143' TERM\n    : > "$GIT_INDEX_FILE.lock"\n    while :; do sleep 0.1; done\n  fi\ndone\nexec '${real}' "$@"\n`,
      { mode: 0o755 }
    )
    const oldPath = process.env['PATH']
    process.env['PATH'] = `${bin}:${oldPath}`
    try {
      await expect(c.stepStart('s1', 'fake', cwd, 'slow')).rejects.toThrow(/timed out/)
    } finally {
      process.env['PATH'] = oldPath
    }
    expect(existsSync(join(shadowDirOf(base), 'index.lock'))).toBe(false)
    await c.stepEnd('s1')
    await expect(c.stepStart('s1', 'fake', cwd, 'next')).resolves.toBeUndefined()
  })

  it('removes an old lock that nothing has open, and keeps one that is open', async () => {
    const cwd = project(3)
    const { c, base } = make()
    await c.stepStart('s1', 'fake', cwd, 'first')
    await c.stepEnd('s1')
    const lock = join(shadowDirOf(base), 'index.lock')
    const hourAgo = new Date(Date.now() - 3_600_000)

    writeFileSync(lock, '')
    const ready = join(temp('regatta-large-hold-'), 'ready')
    const child = spawn('sh', ['-c', `exec 3>>'${lock}'; : > '${ready}'; exec sleep 120`], { detached: true, stdio: 'ignore' })
    children.push(child.pid!)
    await vi.waitUntil(() => existsSync(ready), { timeout: 10_000 })
    utimesSync(lock, hourAgo, hourAgo)
    await expect(c.stepStart('s1', 'fake', cwd, 'held')).rejects.toThrow(/index\.lock/)
    expect(existsSync(lock)).toBe(true)
    await c.stepEnd('s1')

    const gone = new Promise((done) => child.once('exit', done))
    process.kill(-child.pid!, 'SIGKILL')
    await gone
    await expect(c.stepStart('s1', 'fake', cwd, 'free')).resolves.toBeUndefined()
    expect(existsSync(lock)).toBe(false)
  })
})
