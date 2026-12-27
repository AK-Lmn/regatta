// Checkpoints in projects with many files: the first record is one pack instead of thousands of flushed files, it can be
// made before the first step needs it, and a snapshot that was cut short does not stop every later one.

import { execFileSync, spawn } from 'node:child_process'
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it, vi } from 'vitest'
import { leftOutFiles } from '../shared/checkpoints'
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
    await c.prepare('s1', cwd)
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
    await c.prepare('s1', cwd)
    const index = statSync(join(shadowDirOf(base), 'index'))
    writeFileSync(join(cwd, 'part0', 'new.txt'), 'new\n')
    await c.prepare('s1', cwd)
    expect(statSync(join(shadowDirOf(base), 'index')).ino).toBe(index.ino)
    expect(shadowGit(base, ['ls-files'])).not.toContain('new.txt')
  })

  it('leaves a folder that holds the checkpoint storage alone, and survives one that is gone', async () => {
    const cwd = project(3)
    const store = join(cwd, 'store')
    const { c, logs } = make({}, store)
    await c.prepare('s1', cwd)
    expect(readdirSync(store)).toEqual([])
    await c.prepare('s2', join(cwd, 'missing'))
    expect(logs.join('\n')).toContain('missing')
  })
})

/** Unfinished packs in the store. */
function unfinished(base: string): string[] {
  return readdirSync(join(shadowDirOf(base), 'git', 'objects', 'pack')).filter((name) => name.startsWith('tmp_'))
}

/** Runs `fn` with a git that behaves as the real one, except that `add` starts a pack and then works until it is stopped. */
async function withEndlessAdd(fn: () => Promise<void>): Promise<void> {
  const real = execFileSync('which', ['git'], { encoding: 'utf8' }).trim()
  const bin = temp('regatta-large-bin-')
  writeFileSync(
    join(bin, 'git'),
    `#!/bin/sh\nfor a in "$@"; do\n  if [ "$a" = add ]; then\n    trap 'rm -f "$GIT_INDEX_FILE.lock"; exit 143' TERM\n    : > "$GIT_INDEX_FILE.lock"\n    mkdir -p "$GIT_DIR/objects/pack"; echo x > "$GIT_DIR/objects/pack/tmp_pack_$$"\n    while :; do sleep 0.1; done\n  fi\ndone\nexec '${real}' "$@"\n`,
    { mode: 0o755 }
  )
  const oldPath = process.env['PATH']
  process.env['PATH'] = `${bin}:${oldPath}`
  try {
    await fn()
  } finally {
    process.env['PATH'] = oldPath
  }
}

const locked = (base: string): boolean => existsSync(join(shadowDirOf(base), 'index.lock'))
const adding = async (base: string): Promise<void> => {
  await vi.waitUntil(() => readdirSync(base).length === 1 && locked(base) && unfinished(base).length === 1, { timeout: 10_000 })
}

describe('a snapshot that fails', () => {
  it('leaves no unfinished pack behind', async () => {
    const cwd = project(300)
    // git add writes the files before it, then stops at a repository without a commit.
    mkdirSync(join(cwd, 'zz-new'))
    execFileSync('git', ['init', '-q'], { cwd: join(cwd, 'zz-new') })
    const { c, base } = make({ gitTimeoutMs: 60_000 })
    const real = execFileSync('which', ['git'], { encoding: 'utf8' }).trim()
    const bin = temp('regatta-large-fail-')
    // Whatever Regatta leaves out by itself, this add always ends with git's own failure on that folder.
    writeFileSync(join(bin, 'git'), `#!/bin/sh\nfor a in "$@"; do [ "$a" = add ] && : > "$GIT_DIR/info/exclude"; done\nexec '${real}' "$@"\n`, { mode: 0o755 })
    const oldPath = process.env['PATH']
    process.env['PATH'] = `${bin}:${oldPath}`
    try {
      await c.prepare('s1', cwd)
      expect(unfinished(base)).toEqual([])
      for (let i = 0; i < 3; i++) {
        await expect(c.stepStart('s1', 'fake', cwd, `turn ${i}`)).rejects.toThrow(/zz-new/)
        await c.stepEnd('s1')
        expect(unfinished(base)).toEqual([])
      }
    } finally {
      process.env['PATH'] = oldPath
    }
    expect(objects(base).packs).toBe(0)
  })

  it('removes old unfinished packs that nothing has open, and keeps the others', async () => {
    const cwd = project(3)
    const { c, base } = make()
    await c.prepare('s1', cwd)
    const pack = join(shadowDirOf(base), 'git', 'objects', 'pack')
    mkdirSync(pack, { recursive: true })
    const hourAgo = new Date(Date.now() - 3_600_000)
    for (const name of ['tmp_pack_old', 'tmp_idx_old', 'tmp_pack_open', 'tmp_pack_young']) writeFileSync(join(pack, name), 'x')
    const ready = join(temp('regatta-large-hold-'), 'ready')
    const child = spawn('sh', ['-c', `exec 3>>'${join(pack, 'tmp_pack_open')}'; : > '${ready}'; exec sleep 120`], { detached: true, stdio: 'ignore' })
    children.push(child.pid!)
    await vi.waitUntil(() => existsSync(ready), { timeout: 10_000 })
    for (const name of ['tmp_pack_old', 'tmp_idx_old', 'tmp_pack_open']) utimesSync(join(pack, name), hourAgo, hourAgo)

    await c.stepStart('s1', 'fake', cwd, 'edit')
    expect(unfinished(base).sort()).toEqual(['tmp_pack_open', 'tmp_pack_young'])
  })
})

describe('closing a pane or the app while its folder is recorded', () => {
  it('stops that git when the last pane of the folder closes, and the next start is protected', async () => {
    const cwd = project(3)
    const { c, base, logs } = make()
    await withEndlessAdd(async () => {
      const first = c.prepare('s1', cwd)
      const second = c.prepare('s2', cwd)
      await adding(base)
      c.release('s1')
      await new Promise((r) => setTimeout(r, 300))
      expect(locked(base)).toBe(true)
      c.release('s2')
      await Promise.all([first, second])
    })
    expect(locked(base)).toBe(false)
    expect(unfinished(base)).toEqual([])
    expect(logs).toEqual([])
    await expect(make({}, base).c.stepStart('s3', 'fake', cwd, 'next')).resolves.toBeUndefined()
  })

  it('stops it when the app quits, and starts no other folder', async () => {
    const cwd = project(3)
    const { c, base } = make()
    await withEndlessAdd(async () => {
      void c.prepare('s1', cwd)
      void c.prepare('s2', project(3))
      await adding(base)
      await c.quit()
    })
    expect(locked(base)).toBe(false)
    expect(readdirSync(base)).toHaveLength(1)
  })

  it('stops the snapshot of a step when the app ends', async () => {
    const cwd = project(3)
    const { c, base } = make()
    await withEndlessAdd(async () => {
      const start = c.stepStart('s1', 'fake', cwd, 'edit')
      const failed = expect(start).rejects.toThrow(/stopped/)
      await adding(base)
      c.stop()
      await failed
    })
    expect(locked(base)).toBe(false)
  })
})

describe('the store of a folder that was only opened', () => {
  const age = (dir: string, days: number): void => {
    const then = new Date(Date.now() - days * 86_400_000)
    utimesSync(join(dir, 'unused.txt'), then, then)
  }

  it('goes after a week without a pane, and stays when a step used it or a pane is open there', async () => {
    const { c, base } = make()
    const [closed, open, used] = [project(3), project(3), project(3)]
    const stores = new Map<string, string>()
    for (const [id, cwd] of [['closed', closed], ['open', open], ['used', used]] as const) {
      const before = new Set(existsSync(base) ? readdirSync(base) : [])
      await c.prepare(id, cwd)
      stores.set(id, join(base, readdirSync(base).find((name) => !before.has(name))!))
    }
    await c.stepStart('used', 'fake', used, 'edit')
    writeFileSync(join(used, 'new.txt'), 'x')
    await c.stepEnd('used')
    expect(existsSync(join(stores.get('used')!, 'unused.txt'))).toBe(false)
    c.release('closed')
    c.release('used')

    age(stores.get('closed')!, 6)
    age(stores.get('open')!, 8)
    await c.prepare('again', open)
    age(stores.get('open')!, 8)
    expect(existsSync(stores.get('closed')!)).toBe(true)

    age(stores.get('closed')!, 8)
    await c.prepare('more', used)
    expect(existsSync(stores.get('closed')!)).toBe(false)
    expect(existsSync(stores.get('open')!)).toBe(true)
    expect(existsSync(stores.get('used')!)).toBe(true)
  })
})

describe('a folder that is too big to record in time', () => {
  it('is said once it is known, holds no further prompt, and is tried again in the background later', async () => {
    const cwd = project(3)
    const { c, base } = make({ gitTimeoutMs: 800 })
    await withEndlessAdd(async () => {
      await expect(c.stepStart('s1', 'fake', cwd, 'slow')).rejects.toThrow(/timed out/)
      await c.stepEnd('s1')
      for (const id of ['s1', 's2']) {
        const from = Date.now()
        await expect(c.stepStart(id, 'fake', cwd, 'next')).rejects.toThrow(/too many or too large files/)
        expect(Date.now() - from).toBeLessThan(400)
        expect(c.list(id)[0]?.blockedReason).toContain('too many or too large files')
        await c.stepEnd(id)
      }
    })
    const now = performance.now()
    const clock = vi.spyOn(performance, 'now').mockReturnValue(now + 11 * 60_000)
    try {
      await expect(c.stepStart('s1', 'fake', cwd, 'later')).rejects.toThrow(/too many or too large files/)
      await c.stepEnd('s1')
      await vi.waitUntil(() => existsSync(join(shadowDirOf(base), 'index')) && !locked(base), { timeout: 10_000 })
      await vi.waitUntil(async () => {
        const ok = await c.stepStart('s1', 'fake', cwd, 'good').then(() => true, () => false)
        await c.stepEnd('s1')
        return ok
      }, { timeout: 10_000 })
    } finally {
      clock.mockRestore()
    }
  })

  it('keeps going on the first snapshot behind a prompt that stopped waiting, and protects the next one after it', async () => {
    const cwd = project(3)
    const { c } = make()
    const first = c.stepStart('s1', 'fake', cwd, 'first')
    c.markUnprotected('s1', 'still running after 30 seconds')
    await expect(c.stepStart('s2', 'fake', cwd, 'second')).rejects.toThrow(/too many or too large files/)
    await first
    await c.stepEnd('s2')
    await expect(c.stepStart('s2', 'fake', cwd, 'third')).resolves.toBeUndefined()
  })
})

describe('a snapshot that was cut short', () => {
  it('lets a git that ran too long remove its lock', async () => {
    const cwd = project(3)
    const { c, base } = make({ gitTimeoutMs: 1500 })
    await withEndlessAdd(() => expect(c.stepStart('s1', 'fake', cwd, 'slow')).rejects.toThrow(/timed out/))
    expect(unfinished(base)).toEqual([])
    expect(existsSync(join(shadowDirOf(base), 'index.lock'))).toBe(false)
    await expect(make({}, base).c.stepStart('s1', 'fake', cwd, 'next')).resolves.toBeUndefined()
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

describe('files git cannot record', () => {
  it('are left out and named, the rest is protected, and a roll back never touches them', async () => {
    if (process.getuid?.() === 0) return
    const cwd = project(3)
    const secret = join(cwd, 'secret.txt')
    writeFileSync(secret, 'before\n')
    chmodSync(secret, 0o000)
    const inner = join(cwd, 'new repo')
    mkdirSync(inner)
    execFileSync('git', ['init', '-q'], { cwd: inner })
    writeFileSync(join(inner, 'inner.txt'), 'before\n')
    const { c } = make()

    await c.stepStart('s1', 'fake', cwd, 'edit')
    writeFileSync(join(cwd, 'part0', 'f1.txt'), 'agent\n')
    chmodSync(secret, 0o644)
    writeFileSync(join(inner, 'inner.txt'), 'agent\n')
    await c.stepEnd('s1')

    const step = c.list('s1')[0]!
    expect(step.unprotected).toBeUndefined()
    expect(step.skipped).toEqual([
      { path: 'secret.txt', reason: 'cannot be read', kind: 'unreadable', changed: true },
      { path: 'new repo/', reason: 'a git repository without a commit', kind: 'repository', changed: true }
    ])
    await c.rollback(step.id)
    expect(readFileSync(join(cwd, 'part0', 'f1.txt'), 'utf8')).toBe('file 1\r\n')
    expect(readFileSync(secret, 'utf8')).toBe('before\n')
    expect(readFileSync(join(inner, 'inner.txt'), 'utf8')).toBe('agent\n')
  })

  it('a file the agent makes unreadable stays as it is, and the rest of the step is rolled back', async () => {
    if (process.getuid?.() === 0) return
    const cwd = project(3)
    const file = join(cwd, 'part0', 'f1.txt')
    const { c, base } = make()
    await c.stepStart('s1', 'fake', cwd, 'edit')
    writeFileSync(file, 'agent\n')
    chmodSync(file, 0o000)
    writeFileSync(join(cwd, 'part0', 'f2.txt'), 'agent\n')
    await c.stepEnd('s1')
    const step = c.list('s1')[0]!
    expect(step.skipped).toEqual([{ path: 'part0/f1.txt', reason: 'cannot be read', kind: 'unreadable', changed: true }])

    const result = await c.rollback(step.id)

    expect(result.refused).toBeUndefined()
    expect(result.verified).toBe(true)
    expect(result.files.map((f) => [f.path, f.action, f.note])).toEqual([
      ['part0/f1.txt', 'kept', 'not touched: checkpoints left it out (cannot be read)'],
      ['part0/f2.txt', 'rewound', '']
    ])
    expect(readFileSync(join(cwd, 'part0', 'f2.txt'), 'utf8')).toBe('file 2\r\n')
    expect(lstatSync(file).mode & 0o777).toBe(0)
    chmodSync(file, 0o644)
    expect(readFileSync(file, 'utf8')).toBe('agent\n')

    // The same after a restart, from the saved history.
    await c.redo(step.id)
    expect(readFileSync(join(cwd, 'part0', 'f2.txt'), 'utf8')).toBe('agent\n')
    const again = make({}, base).c
    expect((await again.rollback(step.id)).files.map((f) => f.action)).toEqual(['kept', 'rewound'])
    expect(readFileSync(file, 'utf8')).toBe('agent\n')
  })
})

describe('what a step says about files it left out', () => {
  const small = { maxFileBytes: 1000 }
  const large = (name: string, fill = 'x'): [string, string] => [name, fill.repeat(2000)]
  const put = (cwd: string, [name, content]: [string, string]): void => writeFileSync(join(cwd, name), content)

  /** One turn: `work` is what the agent does, next to an edit of f1.txt unless `edit` is false. */
  async function turn(c: Checkpoints, cwd: string, work: () => void, edit = true) {
    await c.stepStart('s1', 'fake', cwd, 'edit')
    work()
    if (edit) writeFileSync(join(cwd, 'part0', 'f1.txt'), `agent ${Math.random()}\n`)
    await c.stepEnd('s1')
    return c.list('s1')[0]
  }

  it('nothing about a large file that is there every turn, also when only its attributes changed', async () => {
    const cwd = project(3)
    put(cwd, large('old.mov'))
    mkdirSync(join(cwd, 'node_modules'))
    const { c } = make(small)
    for (let i = 0; i < 2; i++) {
      const step = await turn(c, cwd, () => {
        // Moves only the time of the last status change, as an attribute from the Finder does.
        chmodSync(join(cwd, 'old.mov'), statSync(join(cwd, 'old.mov')).mode)
        writeFileSync(join(cwd, 'node_modules', `new${i}.js`), 'x')
      })
      expect(step!.skipped?.map((s) => s.path).sort()).toEqual(['node_modules/', 'old.mov'])
      expect(leftOutFiles(step!)).toBeNull()
    }
  })

  it.each([
    ['made', (cwd: string) => put(cwd, large('b.mov'))],
    ['rewritten', (cwd: string) => put(cwd, large('a.mov', 'yy'))],
    ['grown over the limit', (cwd: string) => put(cwd, large('part0/f2.txt'))],
    ['cut below the limit', (cwd: string) => put(cwd, ['a.mov', 'now small'])],
    ['removed', (cwd: string) => rmSync(join(cwd, 'a.mov'))]
  ])('names a large file that was %s', async (_what, work) => {
    const cwd = project(3)
    put(cwd, large('a.mov'))
    const { c, base } = make(small)
    const step = await turn(c, cwd, () => work(cwd))
    const name = _what === 'made' ? 'b.mov' : _what.startsWith('grown') ? 'part0/f2.txt' : 'a.mov'
    expect(leftOutFiles(step!)).toEqual({ text: `${name} (larger than 1000 bytes)`, count: 1 })
    // Still there after a restart.
    expect(leftOutFiles(make(small, base).c.list('s1')[0]!)).toEqual(leftOutFiles(step!))
    const now = existsSync(join(cwd, name)) ? readFileSync(join(cwd, name), 'utf8') : null
    const result = await c.rollback(step!.id)
    expect(result.refused).toBeUndefined()
    expect(readFileSync(join(cwd, 'part0', 'f1.txt'), 'utf8')).toBe('file 1\r\n')
    expect(existsSync(join(cwd, name)) ? readFileSync(join(cwd, name), 'utf8') : null).toBe(now)
    expect(JSON.stringify(result.files)).not.toContain('you edited it since')
  })

  it('brings back the version from before when the user removed the file that had grown too large', async () => {
    const cwd = project(3)
    const { c } = make(small)
    const step = await turn(c, cwd, () => put(cwd, large('part0/f2.txt')))
    rmSync(join(cwd, 'part0', 'f2.txt'))
    await c.rollback(step!.id)
    expect(readFileSync(join(cwd, 'part0', 'f2.txt'), 'utf8')).toBe('file 2\r\n')
  })

  it('a turn that changed nothing else is not protected, and one that changed nothing at all leaves no step', async () => {
    const cwd = project(3)
    put(cwd, large('a.mov'))
    const { c } = make(small)
    expect(await turn(c, cwd, () => {}, false)).toBeUndefined()
    const step = await turn(c, cwd, () => put(cwd, large('b.mov')), false)
    expect(step).toMatchObject({
      files: [],
      unprotected: 'it changed only files that checkpoints leave out, b.mov (larger than 1000 bytes)',
      skippedChanged: 1
    })
    expect((await c.rollback(step!.id)).refused).toContain('This turn is not protected')
    expect(existsSync(join(cwd, 'b.mov'))).toBe(true)
  })

  it('a repository without a commit counts only when a file in it changed', async () => {
    const cwd = project(3)
    const inner = join(cwd, 'inner')
    mkdirSync(join(inner, 'src'), { recursive: true })
    execFileSync('git', ['init', '-q'], { cwd: inner })
    writeFileSync(join(inner, 'src', 'a.txt'), 'one\n')
    const { c } = make()
    expect(leftOutFiles((await turn(c, cwd, () => {}))!)).toBeNull()
    const step = await turn(c, cwd, () => writeFileSync(join(inner, 'src', 'a.txt'), 'agent\n'))
    expect(leftOutFiles(step!)).toEqual({ text: 'inner/ (a git repository without a commit)', count: 1 })
  })

  it('counts all of them when there are more than it can name, those that cannot be read first', async () => {
    const cwd = project(3)
    for (let i = 0; i < 120; i++) put(cwd, large(`old${i}.mov`))
    const { c, base } = make(small)
    const step = await turn(c, cwd, () => {
      for (let i = 0; i < 130; i++) put(cwd, large(`new${String(i).padStart(3, '0')}.mov`))
      writeFileSync(join(cwd, 'zz.txt'), 'agent\n')
      chmodSync(join(cwd, 'zz.txt'), 0o000)
    })
    expect(step!.skipped).toHaveLength(100)
    const root = process.getuid?.() === 0
    const expected = root
      ? { text: 'new000.mov, new001.mov, new002.mov (larger than 1000 bytes) and 127 more', count: 130 }
      : { text: 'zz.txt (cannot be read), new000.mov, new001.mov (larger than 1000 bytes) and 128 more', count: 131 }
    expect(leftOutFiles(step!)).toEqual(expected)
    expect(leftOutFiles(make(small, base).c.list('s1')[0]!)).toEqual(expected)
  })
})
