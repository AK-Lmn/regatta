// The files of a big project are stored before the `git add` of a snapshot: copied from the project's own repository, and by
// several gits side by side. Whatever happens there, the snapshot must be the one that a single `git add` makes.

import { execFileSync, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, closeSync, constants as fsConstants, existsSync, lstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { availableParallelism, constants as osConstants, tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it, vi } from 'vitest'
import { Checkpoints, type CheckpointsDeps } from './checkpoints'

// Which processes were asked to give way. The value a build machine reports for them afterwards was not always this one.
const { lowered } = vi.hoisted(() => ({ lowered: new Map<number, number>() }))
vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:os')>()
  return {
    ...actual,
    setPriority: (pid: number, priority: number) => {
      lowered.set(pid, priority)
      actual.setPriority(pid, priority)
    }
  }
})

vi.setConfig({ testTimeout: 60_000 })

const cleanup: string[] = []
function temp(prefix: string): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)))
  cleanup.push(dir)
  return dir
}
afterAll(() => {
  for (const dir of cleanup) rmSync(dir, { recursive: true, force: true })
}, 120_000)

const REAL_GIT = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim()
const IDENTITY = ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false']
const git = (cwd: string, ...args: string[]): string => execFileSync(REAL_GIT, [...IDENTITY, ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })

/** A folder with `count` small files, 50 in each folder. */
function plain(count = 1200): string {
  const dir = temp('regatta-ahead-')
  for (let i = 0; i < count; i++) {
    const folder = join(dir, `part${Math.floor(i / 50)}`)
    if (i % 50 === 0) mkdirSync(folder)
    writeFileSync(join(folder, `f${i}.txt`), `file ${i}\n${'text '.repeat(i % 40)}\n`)
  }
  return dir
}

/** The same as a repository whose files git has packed, as after a clone. */
function repository(count = 1200): string {
  const dir = plain(count)
  git(dir, 'init', '-q')
  git(dir, 'add', '-A')
  git(dir, 'commit', '-qm', 'first')
  git(dir, 'gc', '-q')
  return dir
}

function make(extra: Partial<CheckpointsDeps> = {}, base = temp('regatta-ahead-base-')) {
  const logs: string[] = []
  const c = new Checkpoints({ baseDir: () => base, emitChanged: () => {}, log: (m) => logs.push(m), retryDelayMs: 1, ...extra })
  return { c, base, logs }
}

const storeOf = (base: string): string => join(base, readdirSync(base)[0]!)
function store(base: string, ...args: string[]): string {
  const dir = storeOf(base)
  return execFileSync(REAL_GIT, args, { cwd: dir, encoding: 'utf8', maxBuffer: 1e8, env: { ...process.env, GIT_DIR: join(dir, 'git'), GIT_INDEX_FILE: join(dir, 'index') } })
}
/** Everything in the snapshot a step began with: mode, id and path of each file. */
const opening = (base: string): string => store(base, 'ls-tree', '-r', '-z', store(base, 'for-each-ref', '--format=%(objectname)', 'refs/regatta/s/').trim().split('\n')[0]!)

/** What one plain `git add -A` with the same rules makes of the folder. */
function alone(cwd: string, of = (tree: string): string[] => ['ls-tree', '-r', '-z', tree]): string {
  const dir = temp('regatta-ahead-alone-')
  const env = { ...process.env, GIT_DIR: join(dir, 'git'), GIT_WORK_TREE: cwd, GIT_INDEX_FILE: join(dir, 'index'), GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' }
  const run = (...args: string[]): string => execFileSync(REAL_GIT, ['-c', 'core.precomposeUnicode=false', '-c', 'advice.addEmbeddedRepo=false', ...args], { cwd, env, encoding: 'utf8', maxBuffer: 1e8 })
  run('init', '-q', '--template=')
  mkdirSync(join(dir, 'git', 'info'), { recursive: true })
  writeFileSync(join(dir, 'git', 'info', 'attributes'), '* -text -eol -filter -ident -working-tree-encoding\n')
  writeFileSync(join(dir, 'git', 'info', 'exclude'), 'node_modules/\ndist/\nbuild/\n.next/\ntarget/\n')
  run('add', '-A')
  return run(...of(run('write-tree').trim()))
}
const aloneTree = (cwd: string): string => alone(cwd, (tree) => ['rev-parse', tree])

/** Puts a `git` in front that writes down the command of each call, and runs `script` first ("$cmd" is the command). */
async function withGit<T>(script: string, task: (calls: () => string[]) => Promise<T>): Promise<T> {
  const bin = temp('regatta-ahead-bin-')
  const log = join(bin, 'log')
  writeFileSync(log, '')
  const find = 'cmd=""; skip=""; for a in "$@"; do if [ -n "$skip" ]; then skip=""; elif [ "$a" = -c ]; then skip=1; else cmd="$a"; break; fi; done'
  writeFileSync(join(bin, 'git'), `#!/bin/sh\n${find}\necho "$cmd $*" >> '${log}'\n${script}\nexec '${REAL_GIT}' "$@"\n`, { mode: 0o755 })
  const path = process.env['PATH']
  process.env['PATH'] = `${bin}:${path}`
  try {
    return await task(() => readFileSync(log, 'utf8').split('\n').filter(Boolean))
  } finally {
    process.env['PATH'] = path
  }
}
const count = (calls: string[], command: string): number => calls.filter((c) => c.startsWith(`${command} `)).length

/** Every file below a folder with its size, times, inode and a sum of its content. */
function listing(dir: string): string[] {
  return readdirSync(dir, { recursive: true, encoding: 'utf8' })
    .map((name) => {
      const file = join(dir, name)
      const st = lstatSync(file)
      const sum = st.isFile() ? createHash('sha1').update(readFileSync(file)).digest('hex') : ''
      return `${name} ${st.ino} ${st.mode} ${st.size} ${st.mtimeMs} ${st.ctimeMs} ${sum}`
    })
    .sort()
}

const leftovers = (base: string): string[] => [
  ...readdirSync(storeOf(base)).filter((n) => /\.(tmp|lock)$/.test(n)),
  ...readdirSync(join(storeOf(base), 'git', 'objects', 'pack')).filter((n) => n.startsWith('tmp_'))
]

describe('the first snapshot of a big project', () => {
  it('copies what the repository of the project has packed, and never writes to that repository', async () => {
    const cwd = repository()
    writeFileSync(join(cwd, 'part0', 'f1.txt'), 'edited\n')
    const before = listing(join(cwd, '.git'))
    const { c, base, logs } = make()
    await withGit('', async (calls) => {
      await c.stepStart('s1', 'fake', cwd, 'edit')
      expect(count(calls(), 'pack-objects')).toBeGreaterThan(0)
      expect(count(calls(), 'update-index')).toBeGreaterThan(0)
    })
    // The big `git add` finds everything there, so it does not pack it again: one pack of what was copied, one of the rest.
    expect(readdirSync(join(storeOf(base), 'git', 'objects', 'pack')).filter((n) => n.endsWith('.pack')).length).toBeLessThanOrEqual(2)
    expect(logs).toEqual([])
    expect(opening(base)).toBe(alone(cwd))
    expect(listing(join(cwd, '.git'))).toEqual(before)
    // The folder objects are copied too: only those above the edited file are new, and the commit.
    expect(Number(/count: (\d+)/.exec(store(base, 'count-objects', '-v'))![1])).toBeLessThan(5)
    expect(() => store(base, 'fsck', '--full', '--strict')).not.toThrow()
    expect(leftovers(base)).toEqual([])

    for (const f of ['f1.txt', 'f2.txt']) writeFileSync(join(cwd, 'part0', f), 'agent\n')
    rmSync(join(cwd, 'part3'), { recursive: true })
    await c.stepEnd('s1')
    // Nothing the copy left behind may be missed once git tidies up.
    store(base, 'gc', '-q', '--prune=now')
    const result = await c.rollback(c.list('s1')[0]!.id)
    expect([result.verified, result.files.length]).toEqual([true, 52])
    expect(readFileSync(join(cwd, 'part0', 'f1.txt'), 'utf8')).toBe('edited\n')
    expect(readFileSync(join(cwd, 'part3', 'f150.txt'), 'utf8')).toContain('file 150\n')
  })

  it('works out the same without a repository, in a subfolder of one, and in a linked worktree', async () => {
    const repo = repository()
    const sub = temp('regatta-ahead-mono-')
    renameSync(repo, join(sub, 'packages'))
    const mono = join(sub, 'packages')
    mkdirSync(join(mono, 'other'))
    writeFileSync(join(mono, 'other', 'x.txt'), 'x')
    const tree = join(temp('regatta-ahead-tree-'), 'lane')
    git(mono, 'worktree', 'add', '-q', '--detach', tree)
    for (const [cwd, copies] of [[plain(), false], [tree, true]] as const) {
      const { c, base, logs } = make()
      await withGit('', async (calls) => {
        await c.stepStart('s1', 'fake', cwd, 'edit')
        expect(count(calls(), 'pack-objects') > 0).toBe(copies)
      })
      expect([opening(base) === alone(cwd), logs]).toEqual([true, []])
    }
    // The project is one folder of a bigger repository.
    const outer = temp('regatta-ahead-outer-')
    renameSync(plain(), join(outer, 'app'))
    writeFileSync(join(outer, 'top.txt'), 'not part of the project\n')
    git(outer, 'init', '-q')
    git(outer, 'add', '-A')
    git(outer, 'commit', '-qm', 'first')
    git(outer, 'gc', '-q')
    const { c, base } = make()
    await withGit('', async (calls) => {
      await c.stepStart('s1', 'fake', join(outer, 'app'), 'edit')
      expect(count(calls(), 'pack-objects')).toBeGreaterThan(0)
    })
    expect(opening(base)).toBe(alone(join(outer, 'app')))
    expect(opening(base)).not.toContain('top.txt')
  })

  /** A clone that fetches what it does not have when a git asks for it. */
  function partial(filter: string, ...args: string[]): { from: string; cwd: string } {
    const from = repository(2400)
    git(from, 'config', 'uploadpack.allowFilter', 'true')
    git(from, 'config', 'uploadpack.allowAnySHA1InWant', 'true')
    const cwd = join(temp('regatta-ahead-clone-'), 'app')
    git(from, 'clone', '-q', `--filter=${filter}`, ...args, `file://${from}`, cwd)
    for (const name of ['gc.auto', 'maintenance.auto']) git(cwd, 'config', name, '0')
    return { from, cwd }
  }
  const kinds: [string, boolean, () => { cwd: string; watched?: string }][] = [
    [
      'a clone without folder objects, on a commit it only has the name of',
      false,
      () => {
        const { from, cwd } = partial('tree:0')
        writeFileSync(join(from, 'part0', 'f1.txt'), 'newer\n')
        git(from, 'commit', '-qam', 'second')
        git(cwd, 'fetch', '-q')
        git(cwd, 'reset', '-q', '--soft', 'FETCH_HEAD')
        return { cwd }
      }
    ],
    [
      'a clone without file objects and with a sparse index',
      false,
      () => {
        const { cwd } = partial('blob:none', '--sparse')
        git(cwd, 'sparse-checkout', 'init', '--cone', '--sparse-index')
        git(cwd, 'sparse-checkout', 'set', ...Array.from({ length: 30 }, (_, i) => `part${i}`))
        expect(readFileSync(join(cwd, '.git', 'index')).includes('sdir')).toBe(true)
        return { cwd }
      }
    ],
    [
      'a sparse index in a full repository',
      false,
      () => {
        const cwd = repository(2400)
        git(cwd, 'sparse-checkout', 'init', '--cone', '--sparse-index')
        git(cwd, 'sparse-checkout', 'set', ...Array.from({ length: 30 }, (_, i) => `part${i}`))
        expect(readFileSync(join(cwd, '.git', 'index')).includes('sdir')).toBe(true)
        return { cwd }
      }
    ],
    [
      'a split index',
      true,
      () => {
        const cwd = repository()
        git(cwd, 'update-index', '--split-index')
        writeFileSync(join(cwd, 'part0', 'f1.txt'), 'staged\n')
        git(cwd, 'add', 'part0/f1.txt')
        expect(readdirSync(join(cwd, '.git')).some((n) => n.startsWith('sharedindex.'))).toBe(true)
        return { cwd }
      }
    ],
    [
      'a linked worktree',
      true,
      () => {
        const repo = repository()
        const cwd = join(temp('regatta-ahead-lane-'), 'lane')
        git(repo, 'worktree', 'add', '-q', '--detach', cwd)
        return { cwd, watched: join(repo, '.git') }
      }
    ]
  ]
  it.each(kinds)('changes and fetches nothing in the repository of the project: %s', async (_, copies, build) => {
    const { cwd, watched = join(cwd, '.git') } = build()
    // A git that marks a file as used gives it the time of now.
    await new Promise((r) => setTimeout(r, 50))
    const before = listing(watched)
    const { c, base, logs } = make()
    await withGit('', async (calls) => {
      await c.stepStart('s1', 'fake', cwd, 'edit')
      expect(count(calls(), 'pack-objects') > 0).toBe(copies)
      expect(count(calls(), 'update-index')).toBeGreaterThan(0)
    })
    expect(listing(watched)).toEqual(before)
    expect([opening(base) === alone(cwd), logs]).toEqual([true, []])
  })

  it('takes in every file as it is on the disk, whatever the repository says about it', async () => {
    const cwd = plain()
    const ran = join(temp('regatta-ahead-ran-'), 'ran')
    git(cwd, 'init', '-q')
    git(cwd, 'config', 'filter.shout.clean', `touch '${ran}'; tr a-z A-Z`)
    git(cwd, 'config', 'core.fsmonitor', `touch '${ran}'; false`)
    writeFileSync(join(cwd, '.gitattributes'), '*.crlf text eol=crlf\n*.loud filter=shout\n')
    writeFileSync(join(cwd, '.gitignore'), '*.log\n')
    for (let i = 0; i < 20; i++) writeFileSync(join(cwd, `a${i}.crlf`), `line ${i}\r\nline\r\n`)
    // What git keeps of this one is as long as the file, but not the same.
    writeFileSync(join(cwd, 'b.loud'), 'quiet\n')
    writeFileSync(join(cwd, 'kept.log'), 'in git although ignored\n')
    writeFileSync(join(cwd, 'gone.txt'), 'gone\n')
    git(cwd, 'add', '-A')
    git(cwd, 'add', '-f', 'kept.log')
    git(cwd, 'commit', '-qm', 'first')
    git(cwd, 'gc', '-q')
    rmSync(ran, { force: true })
    // Edits of the same size, staged and not, a file that is gone, and what is new.
    writeFileSync(join(cwd, 'part1', 'f60.txt'), readFileSync(join(cwd, 'part1', 'f60.txt'), 'utf8').replace('file', 'FILE'))
    writeFileSync(join(cwd, 'part2', 'f110.txt'), 'staged')
    git(cwd, '-c', 'core.fsmonitor=false', 'add', 'part2/f110.txt')
    writeFileSync(join(cwd, 'part2', 'f110.txt'), 'edited')
    rmSync(join(cwd, 'gone.txt'))
    const names = [' space ', '-dash', 'new\nline', 'quote"and\\', 'tab\there', 'ünï', 'part1.x', 'part1-x']
    for (const name of names) writeFileSync(join(cwd, name), `${name}\n`)
    writeFileSync(join(cwd, 'empty'), '')
    writeFileSync(join(cwd, 'run.sh'), '#!/bin/sh\n')
    chmodSync(join(cwd, 'run.sh'), 0o755)
    symlinkSync('nowhere', join(cwd, 'link'))
    symlinkSync('part1', join(cwd, 'link-to-folder'))
    const inner = join(cwd, 'inner')
    mkdirSync(inner)
    git(inner, 'init', '-q')
    writeFileSync(join(inner, 'x.txt'), 'x')
    git(inner, '-c', 'core.fsmonitor=false', 'add', '-A')
    git(inner, 'commit', '-qm', 'inner')
    rmSync(ran, { force: true })

    const { c, base, logs } = make()
    await c.stepStart('s1', 'fake', cwd, 'edit')
    const got = opening(base)
    expect(logs).toEqual([])
    expect(existsSync(ran)).toBe(false)
    expect(got).toBe(alone(cwd))
    for (const name of [...names, 'link-to-folder', 'inner', 'a7.crlf']) expect(got).toContain(`\t${name}\0`)
    expect(got).not.toMatch(/gone\.txt|\.log/)
  })

  it('has what a file holds when the snapshot reaches it, not what was stored before', async () => {
    const cwd = repository()
    const now = join(cwd, 'part0')
    const { c, base } = make()
    // Between storing and `git add`: one file edited to the same size, one gone, one new.
    await withGit(`if [ "$cmd" = add ]; then printf 'FILE 3' | dd of='${now}/f3.txt' conv=notrunc 2>/dev/null; rm -f '${now}/f4.txt'; echo new > '${now}/new.txt'; fi`, () =>
      c.stepStart('s1', 'fake', cwd, 'edit')
    )
    expect(readFileSync(join(now, 'f3.txt'), 'utf8')).toMatch(/^FILE 3/)
    expect(opening(base)).toBe(alone(cwd))
    expect(opening(base)).toContain('part0/new.txt')
  })

  it('has the last of two edits in one second, also when the file gets its old size and time back', async () => {
    const cwd = repository()
    const file = join(cwd, 'part0', 'f3.txt')
    const time = join(temp('regatta-ahead-time-'), 'time')
    writeFileSync(time, '')
    execFileSync('touch', ['-t', '202001010000', time])
    const { c, base } = make()
    const edit = `touch -r '${time}' '${file}'; '${REAL_GIT}' "$@"; code=$?; printf 'FILE 3' | dd of='${file}' conv=notrunc 2>/dev/null; touch -r '${time}' '${file}'; exit $code`
    await withGit(`if [ "$cmd" = update-index ]; then ${edit}; fi`, () => c.stepStart('s1', 'fake', cwd, 'edit'))
    expect(readFileSync(file, 'utf8')).toMatch(/^FILE 3/)
    expect(opening(base)).toBe(alone(cwd))
  })

  it('has such an edit also when it comes after the folder was stored and before the first prompt', async () => {
    const cwd = repository()
    const file = join(cwd, 'part0', 'f3.txt')
    const { c, base } = make()
    await withGit(`[ "$cmd" = add ] && touch -t 202001011000 '${file}'`, () => c.prepare('s1', cwd))
    writeFileSync(file, readFileSync(file, 'utf8').replace('file', 'FILE'))
    execFileSync('touch', ['-t', '202001011000', file])
    await c.stepStart('s1', 'fake', cwd, 'edit')
    expect(opening(base)).toBe(alone(cwd))
  })
})

describe('storing ahead that does not work out', () => {
  it.each(['pack-objects', 'index-pack', 'cat-file', 'ls-tree', 'update-index'])('leaves it to one git when `git %s` fails', async (command) => {
    const cwd = repository()
    const { c, base } = make()
    await withGit(`[ "$cmd" = ${command} ] && exit 1`, () => c.stepStart('s1', 'fake', cwd, 'edit'))
    expect(opening(base)).toBe(alone(cwd))
    expect(leftovers(base)).toEqual([])
    writeFileSync(join(cwd, 'part0', 'f1.txt'), 'agent\n')
    await c.stepEnd('s1')
    expect((await c.rollback(c.list('s1')[0]!.id)).verified).toBe(true)
  })

  it('does not store anything twice when the snapshot fails at every prompt', async () => {
    const cwd = repository()
    const { c, base } = make()
    const packed = (): number => Number(/size-pack: (\d+)/.exec(store(base, 'count-objects', '-v'))![1])
    const sizes: number[] = []
    await withGit('[ "$cmd" = add ] && exit 1', async () => {
      for (let i = 0; i < 4; i++) {
        // Another file leaves the ones to copy each time, so that no two copies are the same.
        writeFileSync(join(cwd, 'part0', `f${i}.txt`), `edited in turn ${i}\n`)
        await expect(c.stepStart('s1', 'fake', cwd, `turn ${i}`)).rejects.toThrow()
        await c.stepEnd('s1')
        rmSync(join(storeOf(base), 'index'), { force: true })
        sizes.push(packed())
      }
    })
    expect(sizes[0]).toBeGreaterThan(0)
    expect(sizes[3]! - sizes[0]!).toBeLessThan(sizes[0]! / 5)
    expect(leftovers(base)).toEqual([])
  })

  it('leaves the unfinished pack of another Regatta that is storing here, and removes its own', async () => {
    const cwd = plain()
    const pack = '"$GIT_DIR"/objects/pack/tmp_pack_'
    const other = `storing.${process.ppid}-0a1b2c.tmp`
    const fail = (mark: string): string => `if [ "$cmd" = update-index ]; then ${mark} echo x > ${pack}$$; exit 1; fi; [ "$cmd" = add ] && exit 1`
    const both = make()
    await withGit(fail(`: > "$GIT_DIR"/../${other};`), () => expect(both.c.stepStart('s1', 'fake', cwd, 'edit')).rejects.toThrow())
    expect(leftovers(both.base).filter((n) => n.startsWith('tmp_pack_')).length).toBeGreaterThan(0)
    const single = make()
    await withGit(fail(''), () => expect(single.c.stepStart('s1', 'fake', cwd, 'edit')).rejects.toThrow())
    expect(leftovers(single.base)).toEqual([])
  })

  it('does not count the time a folder waits for the gits of others', async () => {
    const slots = Math.max(2, Math.min(4, Math.floor(availableParallelism() / 2)))
    const { c, logs } = make({ gitTimeoutMs: 6000 })
    // One 1200-file part per folder leaves the six seconds for real work.
    // Eight one-second waves still make the last folders wait longer than that.
    const folders = Array.from({ length: slots * 8 }, () => plain())
    await withGit('[ "$cmd" = update-index ] && sleep 1', () => Promise.all(folders.map((cwd, i) => c.stepStart(`s${i}`, 'fake', cwd, 'edit'))))
    expect(logs).toEqual([])
  })

  it('never takes a damaged object from the repository of the project', async () => {
    const cwd = repository()
    const packs = join(cwd, '.git', 'objects', 'pack')
    const file = join(packs, readdirSync(packs).find((n) => n.endsWith('.pack'))!)
    chmodSync(file, 0o644)
    const data = readFileSync(file)
    for (let at = 2000; at < data.length - 100; at += 500) data[at] = data[at]! ^ 0xff
    writeFileSync(file, data)
    const { c, base } = make()
    await c.stepStart('s1', 'fake', cwd, 'edit')
    expect(opening(base)).toBe(alone(cwd))
    expect(() => store(base, 'fsck', '--full', '--strict')).not.toThrow()
  })

  it('does it all with one git before version 2.37, which would make a pack for every file', async () => {
    const cwd = plain()
    const { c, base } = make()
    await withGit(`[ "$cmd" = version ] && { echo 'git version 2.36.9'; exit 0; }`, async (calls) => {
      await c.stepStart('s1', 'fake', cwd, 'edit')
      expect(count(calls(), 'update-index')).toBe(0)
    })
    expect(opening(base)).toBe(alone(cwd))
  })

  it('stops with the pane, leaves nothing half done, and the next start is complete', async () => {
    const cwd = plain()
    const { c, base, logs } = make()
    await withGit(`if [ "$cmd" = update-index ]; then trap 'exit 143' TERM; while :; do sleep 0.05; done; fi`, async (calls) => {
      const ahead = c.prepare('s1', cwd)
      await vi.waitUntil(() => count(calls(), 'update-index') > 0, { timeout: 10_000 })
      c.release('s1')
      await ahead
    })
    expect([logs, leftovers(base), existsSync(join(storeOf(base), 'index'))]).toEqual([[], [], false])
    await c.stepStart('s1', 'fake', cwd, 'edit')
    expect(opening(base)).toBe(alone(cwd))
  })
})

describe('a git that is killed while it adds', () => {
  it('is not killed by a file that is cut short at that moment, and the next undo point works', async () => {
    const cwd = plain()
    const logs = Array.from({ length: 60 }, (_, i) => join(cwd, `run${i}.log`))
    const long = 'a line of a log\n'.repeat(20_000)
    for (const file of logs) writeFileSync(file, long)
    const source = join(temp('regatta-ahead-long-'), 'long')
    writeFileSync(source, `${long}more\n`)
    // Programs that begin their logs anew, again and again, for as long as the `git add` runs.
    const cut = `for k in 0 1 2 3; do (while :; do for i in $(seq $k 4 59); do : > '${cwd}'/run$i.log; cat '${source}' > '${cwd}'/run$i.log; done; done) & p="$p $!"; done`
    const script = `if [ "$cmd" = add ]; then ${cut}; '${REAL_GIT}' "$@"; code=$?; kill $p; wait $p 2>/dev/null; sleep 0.2; exit $code; fi`
    for (let i = 0; i < 5; i++) {
      const { c, base } = make()
      // It can fail on such a file, as before. But it ends by itself and takes its lock along.
      await withGit(script, () => c.stepStart('s1', 'fake', cwd, 'edit').catch(() => undefined))
      expect(leftovers(base)).toEqual([])
      await c.stepEnd('s1')
      await c.stepStart('s1', 'fake', cwd, 'next')
      expect(store(base, 'write-tree')).toBe(aloneTree(cwd))
    }
  })

  it.each([
    ['is removed when nothing has it open', false],
    ['stays when another program has it open', true]
  ])('leaves a lock, which %s', async (_, open) => {
    const cwd = plain(120)
    const { c, base } = make()
    await c.stepStart('s1', 'fake', cwd, 'first')
    await c.stepEnd('s1')
    const lock = join(storeOf(base), 'index.lock')
    writeFileSync(join(cwd, 'part0', 'f1.txt'), 'edited\n')
    const held: number[] = []
    try {
      await withGit(`if [ "$cmd" = add ]; then : > "$GIT_INDEX_FILE.lock"; while [ ! -e "$(dirname "$0")/go" ]; do sleep 0.02; done; kill -9 $$; fi`, async () => {
        const step = c.stepStart('s1', 'fake', cwd, 'edit').then(
          () => '',
          (err: Error) => err.message
        )
        await vi.waitUntil(() => existsSync(lock), { timeout: 10_000 })
        if (open) held.push(openSync(lock, 'r+'))
        writeFileSync(join(process.env['PATH']!.split(':')[0]!, 'go'), '')
        expect(await step).toMatch(/SIGKILL/)
      })
      expect(existsSync(lock)).toBe(open)
    } finally {
      for (const fd of held) closeSync(fd)
    }
    if (open) return
    await c.stepEnd('s1')
    await c.stepStart('s1', 'fake', cwd, 'next')
    expect(store(base, 'write-tree')).toBe(aloneTree(cwd))
  })
})

describe('how busy storing ahead keeps the computer', () => {
  it('never runs more gits than half the cores, also for several folders at once', async () => {
    const most = Math.max(2, Math.min(4, Math.floor(availableParallelism() / 2)))
    const { c } = make()
    const marks = temp('regatta-ahead-marks-')
    const script = `if [ "$cmd" = update-index ]; then : > '${marks}'/$$; ls '${marks}' | wc -l >> '${marks}.seen'; sleep 0.2; '${REAL_GIT}' "$@"; code=$?; rm '${marks}'/$$; exit $code; fi`
    cleanup.push(`${marks}.seen`)
    const folders = [1, 2, 3].map(() => plain(4100))
    await withGit(script, () => Promise.all(folders.map((cwd, i) => c.stepStart(`s${i}`, 'fake', cwd, 'edit'))))
    const seen = readFileSync(`${marks}.seen`, 'utf8').trim().split('\n').map(Number)
    expect(seen.length).toBe(9)
    expect(Math.max(...seen)).toBeLessThanOrEqual(most)
    expect(Math.max(...seen)).toBeGreaterThan(1)
  })

  it('gives way to other programs while nobody waits, and not once somebody pressed Enter', async () => {
    lowered.clear()
    const script = `[ "$cmd" = update-index ] && echo "pid $$" >> "$(dirname "$0")/log"`
    const priorities = (calls: string[]): (number | undefined)[] => calls.filter((l) => l.startsWith('pid ')).map((l) => lowered.get(Number(l.slice(4))))
    const { c } = make()
    await withGit(script, async (calls) => {
      await c.prepare('s1', plain())
      expect(priorities(calls())).toEqual([osConstants.priority.PRIORITY_BELOW_NORMAL])
      await c.stepStart('s2', 'fake', plain(), 'edit')
      expect(priorities(calls())).toEqual([osConstants.priority.PRIORITY_BELOW_NORMAL, undefined])
    })
  })
})

it.runIf(process.platform === 'darwin')('a file that only an access list keeps from being read is left out and named', async () => {
  const cwd = plain(120)
  const file = join(cwd, 'part0', 'f1.txt')
  execFileSync('chmod', ['+a', 'everyone deny read', file])
  const { c, base } = make()
  await c.stepStart('s1', 'fake', cwd, 'edit')
  writeFileSync(join(cwd, 'part0', 'f2.txt'), 'agent\n')
  await c.stepEnd('s1')
  expect(c.list('s1')[0]!.skipped).toEqual([{ path: 'part0/f1.txt', reason: 'cannot be read', kind: 'unreadable' }])
  expect(opening(base)).not.toContain('part0/f1.txt')
  execFileSync('chmod', ['-N', file])
})

describe('taking turns in one checkpoint store', () => {
  /** A store that was used, then an edit, then a fresh `index.lock` that nobody has open. */
  async function leftover(mark: string) {
    const cwd = plain(3)
    const { c, base } = make()
    await c.prepare('s1', cwd)
    const lock = join(storeOf(base), 'index.lock')
    expect(readFileSync(join(storeOf(base), 'snapshot'), 'utf8')).toBe('0')
    writeFileSync(join(storeOf(base), 'snapshot'), mark)
    writeFileSync(lock, 'unfinished index')
    writeFileSync(join(cwd, 'part0', 'f1.txt'), 'after restart\n')
    return { cwd, base, lock }
  }

  it('removes a fresh lock at once when the snapshot before was cut off', async () => {
    const { cwd, base, lock } = await leftover('1')
    await make({}, base).c.stepStart('s2', 'fake', cwd, 'next')
    expect(opening(base)).toBe(alone(cwd))
    expect(existsSync(lock)).toBe(false)
    expect(readFileSync(join(storeOf(base), 'snapshot'), 'utf8')).toBe('0')
  })

  it('keeps a fresh lock when the snapshot before was finished, until it is a minute old', async () => {
    const { cwd, base, lock } = await leftover('0')
    await expect(make({}, base).c.stepStart('s2', 'fake', cwd, 'next')).rejects.toThrow(lock)
    expect(existsSync(lock)).toBe(true)
    const old = new Date(Date.now() - 61_000)
    utimesSync(lock, old, old)
    await make({}, base).c.stepStart('s3', 'fake', cwd, 'later')
    expect(opening(base)).toBe(alone(cwd))
  })

  it('says that trying again in a minute helps while the lock is young', async () => {
    const { cwd, base } = await leftover('0')
    const { c } = make({}, base)
    await expect(c.stepStart('s2', 'fake', cwd, 'next')).rejects.toThrow(/Trying again in a minute helps/)
    // The record the pane shows says the same, inside its round brackets.
    expect(c.list('s2')[0]?.blockedReason).toContain('Trying again in a minute helps')
  })

  it('keeps the closed lock of a git that waits in its editor', async () => {
    const cwd = plain(3)
    const { c, base } = make()
    await c.prepare('s1', cwd)
    const dir = storeOf(base)
    const go = join(temp('regatta-editor-'), 'go')
    const env = { ...process.env, GIT_DIR: join(dir, 'git'), GIT_WORK_TREE: cwd, GIT_INDEX_FILE: join(dir, 'index'), GIT_EDITOR: `sh -c 'until [ -e "${go}" ]; do sleep 0.05; done; echo message > "$1"' editor` }
    const living = spawn(REAL_GIT, [...IDENTITY, 'commit', '-a'], { cwd, env, stdio: 'ignore' })
    const ended = new Promise((done) => living.once('exit', done))
    try {
      await vi.waitUntil(() => existsSync(join(dir, 'git', 'COMMIT_EDITMSG')), { timeout: 10_000 })
      await expect(make({}, base).c.stepStart('s2', 'fake', cwd, 'next')).rejects.toThrow(/index\.lock/)
    } finally {
      writeFileSync(go, '')
    }
    expect(await ended).toBe(0)
  })

  it.runIf(process.platform === 'darwin')('gives up a busy store once, and says what a finished turn loses', async () => {
    const cwd = plain(3)
    const { c, base } = make()
    await c.stepStart('s1', 'fake', cwd, 'edit')
    const held = openSync(join(storeOf(base), 'snapshot'), fsConstants.O_RDWR | 0x20)
    const before = performance.now()
    await expect(c.stepEnd('s1')).rejects.toThrow(/still recording this folder after 30 seconds/)
    closeSync(held)
    expect(performance.now() - before).toBeLessThan(45_000)
    expect(c.list('s1')[0]!.blockedReason).toBe(
      'Regatta could not record the end of this step (another program was still recording this folder after 30 seconds), so it cannot be rolled back.'
    )
  })

  it.runIf(process.platform === 'darwin')('makes the store again when another copy retired it while this one waited', async () => {
    const cwd = plain(3)
    const { c, base } = make()
    await c.prepare('s1', cwd)
    const dir = storeOf(base)
    const held = openSync(join(dir, 'snapshot'), fsConstants.O_RDWR | 0x20)
    const step = make({}, base).c.stepStart('s2', 'fake', cwd, 'next')
    await new Promise((resolve) => setTimeout(resolve, 120))
    renameSync(dir, `${dir}.gone`)
    rmSync(`${dir}.gone`, { recursive: true })
    closeSync(held)
    await step
    expect(opening(base)).toBe(alone(cwd))
  })

  it('goes on after a git init that was killed and left its locks', async () => {
    const cwd = plain(3)
    const { c, base } = make()
    const script = 'if [ "$cmd" = init ] && [ ! -e "$GIT_DIR/seen" ]; then : > "$GIT_DIR/seen"; : > "$GIT_DIR/config.lock"; : > "$GIT_DIR/HEAD.lock"; kill -9 $$; fi'
    await withGit(script, () => c.stepStart('s1', 'fake', cwd, 'first'))
    expect(opening(base)).toBe(alone(cwd))
  })

  it('finishes a store whose git init was cut short before it had objects', async () => {
    const cwd = plain(3)
    const { c, base } = make()
    await c.prepare('s1', cwd)
    rmSync(join(storeOf(base), 'git', 'objects'), { recursive: true })
    rmSync(join(storeOf(base), 'index'))
    await make({}, base).c.stepStart('s2', 'fake', cwd, 'next')
    expect(opening(base)).toBe(alone(cwd))
  })

  it.each(['rm', 'add', 'write-tree'])('cleans up after a killed git %s', async (cmd) => {
    const cwd = plain(3)
    const { c, base } = make({ maxFileBytes: 100 })
    await c.prepare('s1', cwd)
    if (cmd === 'rm') writeFileSync(join(cwd, 'big'), 'x'.repeat(101))
    await withGit(`if [ "$cmd" = ${cmd} ]; then : > "$GIT_INDEX_FILE.lock"; kill -9 $$; fi`, async () => {
      await expect(c.stepStart('s1', 'fake', cwd, 'edit')).rejects.toThrow(/SIGKILL/)
    })
    expect(existsSync(join(storeOf(base), 'index.lock'))).toBe(false)
    rmSync(join(cwd, 'big'), { force: true })
    await make({}, base).c.stepStart('s2', 'fake', cwd, 'next')
    expect(opening(base)).toBe(alone(cwd))
  })

  it('keeps the index until write-tree even while no git has index.lock open', async () => {
    const cwd = plain(3)
    const { c, base } = make()
    const before = aloneTree(cwd).trim()
    const gate = temp('regatta-turn-')
    const script = `if [ "$cmd" = write-tree ] && mkdir '${gate}/first' 2>/dev/null; then
      echo $$ > '${gate}/pid'
      kill -STOP $$
    fi`
    await withGit(script, async (calls) => {
      const first = c.stepStart('s1', 'fake', cwd, 'before')
      const pid = join(gate, 'pid')
      await vi.waitUntil(() => existsSync(pid) && Number(readFileSync(pid, 'utf8')) > 0, { timeout: 10_000 })
      writeFileSync(join(cwd, 'part0', 'f1.txt'), 'a different file\n')
      const second = make({}, base).c.stepStart('s2', 'fake', cwd, 'after')
      try {
        await new Promise((resolve) => setTimeout(resolve, 250))
        expect(count(calls(), 'add')).toBe(1)
      } finally {
        process.kill(Number(readFileSync(pid, 'utf8')), 'SIGCONT')
        await Promise.all([first, second])
      }
    })
    const after = aloneTree(cwd).trim()
    expect(store(base, 'for-each-ref', '--format=%(tree)', 'refs/regatta/s/').trim().split('\n').sort()).toEqual([before, after].sort())
  })

  /** A `git` that waits at the commands that match `when`, until the test lets it go. */
  const holding = (when: string): { script: string; reached: () => Promise<void>; go: () => void } => {
    const gate = temp('regatta-hold-')
    return {
      script: `case " $cmd $* " in ${when}) : > '${gate}/at'; while [ ! -e '${gate}/go' ]; do sleep 0.02; done;; esac`,
      reached: async () => void (await vi.waitUntil(() => existsSync(join(gate, 'at')), { timeout: 10_000 })),
      go: () => writeFileSync(join(gate, 'go'), '')
    }
  }

  it('protects the next prompt when the limit of this one passes in the last calls of its snapshot', async () => {
    const cwd = plain(3)
    const { c } = make()
    const hold = holding('*" -o -i "*')
    await withGit(hold.script, async () => {
      const first = c.stepStart('s1', 'fake', cwd, 'first').catch(() => undefined)
      await hold.reached()
      c.markUnprotected('s1', 'the opening snapshot was still running after 30 seconds')
      hold.go()
      await first
    })
    await c.stepEnd('s1')
    await c.stepStart('s1', 'fake', cwd, 'second')
    writeFileSync(join(cwd, 'second.txt'), 'second\n')
    await c.stepEnd('s1')
    const second = c.list('s1').find((s) => s.label === 'second')!
    expect(second.unprotected).toBeUndefined()
    expect(second.files.map((f) => f.path)).toEqual(['second.txt'])
  })

  it('offers no roll back of a turn when the next one began before its last snapshot was through', async () => {
    const cwd = plain(3)
    const { c } = make()
    await c.stepStart('s1', 'fake', cwd, 'first')
    writeFileSync(join(cwd, 'first.txt'), 'first\n')
    const hold = holding('" add "*|" update-index "*|" write-tree "*')
    await withGit(hold.script, async () => {
      const end = c.stepEnd('s1')
      await hold.reached()
      const next = c.stepStart('s1', 'fake', cwd, 'second').catch(() => undefined)
      c.markUnprotected('s1', 'the opening snapshot was still running after 30 seconds')
      writeFileSync(join(cwd, 'second.txt'), 'second\n')
      hold.go()
      await Promise.all([end, next])
    })
    const first = c.list('s1').find((s) => s.label === 'first')!
    expect(first.unprotected).toMatch(/next turn began/)
    expect((await c.rollback(first.id)).refused).toMatch(/not protected/)
    expect(readFileSync(join(cwd, 'second.txt'), 'utf8')).toBe('second\n')
  })
})
