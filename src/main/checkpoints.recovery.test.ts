// Round 3 safety tests for checkpoints: durable operations, unprotected steps, boundaries and operational failures.

import { execFileSync } from 'node:child_process'
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it, vi } from 'vitest'
import type { CheckpointStep } from '../shared/checkpoints'
import { Checkpoints, type CheckpointsDeps } from './checkpoints'

vi.setConfig({ testTimeout: 60_000 })

const cleanup: string[] = []

function temp(prefix: string): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)))
  cleanup.push(dir)
  return dir
}

afterAll(() => {
  for (const dir of cleanup) rmSync(dir, { recursive: true, force: true })
})

function workspace(files: Record<string, string | Buffer> = { 'a.txt': 'a original\n', 'c.txt': 'c original\n' }): string {
  const dir = temp('regatta-ws3-')
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(join(dir, name, '..'), { recursive: true })
    writeFileSync(join(dir, name), content)
  }
  return dir
}

function make(extra: Partial<CheckpointsDeps> = {}, base = temp('regatta-base3-')) {
  const logs: string[] = []
  const c = new Checkpoints({ baseDir: () => base, emitChanged: () => {}, log: (m) => logs.push(m), retryDelayMs: 1, ...extra })
  return { c, base, logs }
}

async function turn(c: Checkpoints, sessionId: string, cwd: string, label: string, mutate: () => void | Promise<void>): Promise<CheckpointStep> {
  await c.stepStart(sessionId, 'fake', cwd, label)
  await mutate()
  await c.stepEnd(sessionId)
  const step = c.list(sessionId).find((s) => s.label === label)
  if (!step) throw new Error(`no step recorded for ${label}`)
  return step
}

function shadowDirOf(base: string): string {
  const dirs = readdirSync(base).filter((name) => statSync(join(base, name)).isDirectory())
  if (dirs.length !== 1) throw new Error(`expected one shadow folder, found ${dirs.length}`)
  return join(base, dirs[0]!)
}

/** A real repository with one commit, so that a snapshot of the outer folder can still be taken. */
function makeRepoIn(dir: string): void {
  const id = ['-c', 'user.name=T', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false']
  execFileSync('git', ['init', '-q'], { cwd: dir })
  execFileSync('git', [...id, 'commit', '-q', '--allow-empty', '-m', 'x'], { cwd: dir })
}

async function withFakeGit(script: (realGit: string) => string, fn: () => Promise<void>): Promise<void> {
  const realGit = execFileSync('which', ['git'], { encoding: 'utf8' }).trim()
  const dir = temp('regatta-fakegit3-')
  writeFileSync(join(dir, 'git'), script(realGit), { mode: 0o755 })
  const oldPath = process.env['PATH']
  process.env['PATH'] = `${dir}:${oldPath}`
  try {
    await fn()
  } finally {
    process.env['PATH'] = oldPath
  }
}

/**
 * A git shim that fails `hash-object` calls on files inside `ws`: every call when `failFrom` is 0,
 * otherwise the call numbered `failFrom` (counting calls on workspace files, starting at 1).
 */
function failingHash(ws: string, counter: string, failFrom: number, only?: string) {
  return (real: string) =>
    [
      '#!/bin/sh',
      'for a in "$@"; do case "$a" in hash-object) HASH=1;; esac; done',
      `if [ -n "$HASH" ]; then case "$*" in *'${ws}'*${only ? `'${only}'*` : ''})`,
      `  n=$(cat '${counter}' 2>/dev/null || echo 0); n=$((n+1)); echo $n > '${counter}'`,
      failFrom === 0
        ? "  echo 'fatal: simulated hash failure' >&2; exit 128;;"
        : `  if [ "$n" -eq ${failFrom} ]; then echo 'fatal: simulated hash failure' >&2; exit 128; fi;;`,
      'esac; fi',
      `exec '${real}' "$@"`,
      ''
    ].join('\n')
}

describe('finding 3: operations are journaled and recoverable', () => {
  it('refuses to start when the operation cannot be recorded', async () => {
    const cwd = workspace()
    const { c, base } = make()
    const step = await turn(c, 's1', cwd, 'edit', () => writeFileSync(join(cwd, 'a.txt'), 'a agent\n'))
    mkdirSync(join(shadowDirOf(base), `op.json.${process.pid}.tmp`))

    const res = await c.rollback(step.id)

    expect(res.refused).toMatch(/record this operation/)
    expect(readFileSync(join(cwd, 'a.txt'), 'utf8')).toBe('a agent\n')
    expect(c.list('s1')[0]?.rolledBack).toBe(false)
  })

  it('recovers an interrupted rollback after a restart so redo works', async () => {
    const cwd = workspace()
    const { c, base } = make()
    const step = await turn(c, 's1', cwd, 'edit and create', () => {
      writeFileSync(join(cwd, 'a.txt'), 'a agent\n')
      writeFileSync(join(cwd, 'new.txt'), 'new agent\n')
    })
    // What a crash right after the deletion leaves behind: the files are rewound, the history is not,
    // and the operation record written before the first change is still on disk.
    const dir = shadowDirOf(base)
    writeFileSync(join(cwd, 'a.txt'), 'a original\n')
    unlinkSync(join(cwd, 'new.txt'))
    writeFileSync(
      join(dir, 'op.json'),
      JSON.stringify({ v: 1, kind: 'rollback', stepId: step.id, opId: 'abc', paths: ['a.txt', 'new.txt'], rewoundBefore: [], pre: step.start, startedAt: 1 })
    )

    const { c: after } = make({}, base)
    const recovered = after.list('s1')[0]!
    expect(recovered.rolledBack).toBe(true)
    expect(recovered.partial).toBe(true)
    expect(existsSync(join(dir, 'op.json'))).toBe(false)

    const redo = await after.redo(step.id)
    expect(redo.files.every((f) => f.action === 'restored')).toBe(true)
    expect(readFileSync(join(cwd, 'a.txt'), 'utf8')).toBe('a agent\n')
    expect(readFileSync(join(cwd, 'new.txt'), 'utf8')).toBe('new agent\n')
    expect(after.list('s1')[0]?.rolledBack).toBe(false)
  })

  it('removes the copy a crash left beside a file, so Redo can put a file in place of the folder', async () => {
    const cwd = workspace({ 'data/a': 'A', 'data/b': 'B' })
    const { c, base } = make()
    const step = await turn(c, 's1', cwd, 'make data a file', () => {
      rmSync(join(cwd, 'data'), { recursive: true })
      writeFileSync(join(cwd, 'data'), 'agent')
    })
    // A crash between putting data/b in place and removing the copy it came from.
    unlinkSync(join(cwd, 'data'))
    mkdirSync(join(cwd, 'data'))
    for (const [name, text] of [['a', 'A'], ['b', 'B'], ['.regatta-0123456789ab.tmp', 'B']] as const) writeFileSync(join(cwd, 'data', name), text)
    // Not ours, though they look alike, and one that lies where nothing was restored.
    writeFileSync(join(cwd, '.regatta-notes.tmp'), 'mine')
    mkdirSync(join(cwd, 'other'))
    writeFileSync(join(cwd, 'other', '.regatta-0123456789ab.tmp'), 'mine')
    const paths = ['data', 'data/a', 'data/b']
    const dir = shadowDirOf(base)
    writeFileSync(join(dir, 'op.json'), JSON.stringify({ v: 2, kind: 'rollback', stepId: step.id, opId: 'abc', paths, rewoundBefore: [], pre: step.end, startedAt: 1 }))
    writeFileSync(join(dir, 'op.applied'), paths.map((path) => `\n["abc","${path}"]\n`).join(''))

    const after = make({}, base).c
    expect((await after.redo(step.id)).verified).toBe(true)
    expect(readFileSync(join(cwd, 'data'), 'utf8')).toBe('agent')
    expect(readFileSync(join(cwd, '.regatta-notes.tmp'), 'utf8')).toBe('mine')
    expect(existsSync(join(cwd, 'other', '.regatta-0123456789ab.tmp'))).toBe(true)
  })

  it.each([false, true])('offers redo only for recorded rollback writes after a crash (first write: %s)', async (written) => {
    const cwd = workspace()
    const { c, base } = make()
    const step = await turn(c, 's1', cwd, 'edit two files', () => {
      writeFileSync(join(cwd, 'a.txt'), 'a agent\n')
      writeFileSync(join(cwd, 'c.txt'), 'c agent\n')
    })
    const dir = shadowDirOf(base)
    writeFileSync(join(dir, 'op.json'), JSON.stringify({
      v: 2, kind: 'rollback', stepId: step.id, opId: 'abc', paths: ['a.txt', 'c.txt'], rewoundBefore: [], pre: step.end, startedAt: 1
    }))
    if (written) {
      writeFileSync(join(dir, 'op.applied'), '\n["abc","a.txt"]\n')
      writeFileSync(join(cwd, 'a.txt'), 'a original\n')
    }

    const after = make({}, base).c
    expect(after.list('s1')[0]).toMatchObject({ rolledBack: written, partial: true, partialDirection: 'rollback' })
    if (written) {
      const redo = await after.redo(step.id)
      expect(redo.files.find((f) => f.path === 'a.txt')?.action).toBe('restored')
      expect(redo.files.find((f) => f.path === 'c.txt')).toMatchObject({ action: 'kept', note: 'not rolled back' })
      expect(readFileSync(join(cwd, 'c.txt'), 'utf8')).toBe('c agent\n')
    } else {
      expect((await after.redo(step.id)).refused).toMatch(/Nothing to redo/)
      expect((await after.rollback(step.id)).files.map((f) => f.action)).toEqual(['rewound', 'rewound'])
    }
  })

  it('a rollback that was recorded but never started can still be rolled back after recovery', async () => {
    const cwd = workspace()
    const { c, base } = make()
    const step = await turn(c, 's1', cwd, 'edit', () => writeFileSync(join(cwd, 'a.txt'), 'a agent\n'))
    writeFileSync(
      join(shadowDirOf(base), 'op.json'),
      JSON.stringify({ v: 1, kind: 'rollback', stepId: step.id, opId: 'abc', paths: ['a.txt'], rewoundBefore: [], pre: step.start, startedAt: 1 })
    )
    const { c: after } = make({}, base)
    const res = await after.rollback(step.id)
    expect(res.files.find((f) => f.path === 'a.txt')?.action).toBe('rewound')
    expect(readFileSync(join(cwd, 'a.txt'), 'utf8')).toBe('a original\n')
    expect(res.verified).toBe(true)
    expect(after.list('s1')[0]?.partial).toBeFalsy()
  })

  it('does not report success when the history cannot be saved, and recovers on the next start', async () => {
    const cwd = workspace()
    const { c, base } = make()
    const step = await turn(c, 's1', cwd, 'edit', () => writeFileSync(join(cwd, 'a.txt'), 'a agent\n'))
    const dir = shadowDirOf(base)
    mkdirSync(join(dir, `steps.json.${process.pid}.tmp`))

    const res = await c.rollback(step.id)

    expect(readFileSync(join(cwd, 'a.txt'), 'utf8')).toBe('a original\n')
    expect(res.verified).toBe(false)
    expect(res.summary).toMatch(/history could not be saved/)
    expect(existsSync(join(dir, 'op.json'))).toBe(true)

    rmSync(join(dir, `steps.json.${process.pid}.tmp`), { recursive: true })
    const { c: after } = make({}, base)
    expect(after.list('s1')[0]?.rolledBack).toBe(true)
    await after.redo(step.id)
    expect(readFileSync(join(cwd, 'a.txt'), 'utf8')).toBe('a agent\n')
  })
})

describe('a turn that Regatta did not see the end of', () => {
  it('is listed as failed after the restart, once, and an earlier step names it', async () => {
    const cwd = workspace()
    const first = make()
    const before = await turn(first.c, 's1', cwd, 'before', () => writeFileSync(join(cwd, 'a.txt'), 'a agent\n'))
    await first.c.stepStart('s1', 'fake', cwd, 'a first name')
    first.c.relabelStep('s1', 'cut off')
    writeFileSync(join(cwd, 'c.txt'), 'half done\n')

    // The first copy is gone from here on.
    for (const again of [make({}, first.base).c, make({}, first.base).c]) {
      const [lost, known, ...more] = again.project(cwd)
      expect(lost).toMatchObject({ label: 'cut off', files: [], failed: 'Checkpoint end failed: Regatta ended before this turn was saved' })
      expect([known?.id, more]).toEqual([before.id, []])
      expect((await again.rollback(lost!.id)).refused).toContain('Regatta ended before this turn was saved')
      expect((await again.preview(before.id)).unrecorded).toContain('"cut off" ran later')
    }
    expect(readFileSync(join(cwd, 'c.txt'), 'utf8')).toBe('half done\n')
    expect(readdirSync(shadowDirOf(first.base)).filter((name) => name.startsWith('open-'))).toEqual([])
  })

  it('is not listed while the Regatta it belongs to still runs', async () => {
    const cwd = workspace()
    const first = make()
    await first.c.stepStart('s1', 'fake', cwd, 'at work')
    const dir = shadowDirOf(first.base)
    const note = join(dir, readdirSync(dir).find((name) => name.startsWith('open-'))!)
    // An older note has just the PID. When it still runs, leave it alone.
    writeFileSync(note, JSON.stringify({ ...JSON.parse(readFileSync(note, 'utf8')), pid: process.ppid, owner: undefined }))
    expect(make({}, first.base).c.project(cwd)).toEqual([])
    expect(existsSync(note)).toBe(true)

    // The other one saves its step, and what this one does next in the folder leaves it there.
    const second = make({}, first.base)
    second.c.project(cwd)
    writeFileSync(join(cwd, 'a.txt'), 'a agent\n')
    await first.c.stepEnd('s1')
    await turn(second.c, 's2', cwd, 'next', () => writeFileSync(join(cwd, 'c.txt'), 'c agent\n'))
    expect(make({}, first.base).c.project(cwd).map((s) => [s.label, s.failed]).sort()).toEqual([['at work', undefined], ['next', undefined]])
  })

  it('recovers a note when another process has its old number', async () => {
    const cwd = workspace()
    const { c, base } = make()
    await c.stepStart('s1', 'fake', cwd, 'previous boot')
    const dir = shadowDirOf(base)
    const note = join(dir, readdirSync(dir).find((name) => name.startsWith('open-'))!)
    const saved = JSON.parse(readFileSync(note, 'utf8'))
    writeFileSync(note, JSON.stringify({ ...saved, pid: process.ppid, owner: 'previous boot' }))
    expect(make({}, base).c.project(cwd)[0]?.failed).toContain('before this turn was saved')
    expect(saved.owner).toBeTruthy()
    expect(existsSync(note)).toBe(false)
  })

  it('leaves unreadable, incomplete and mismatched notes alone beside one that it can recover', async () => {
    const cwd = workspace()
    const { c, base } = make()
    await c.stepStart('s1', 'fake', cwd, 'recover')
    const dir = shadowDirOf(base)
    const note = join(dir, readdirSync(dir).find((name) => name.startsWith('open-'))!)
    const saved = readFileSync(note, 'utf8')
    const other = 'e54726f8-ada8-4984-bd58-beaa08219a25'
    const incomplete = join(dir, `open-${other}.json`)
    const original = { ...JSON.parse(saved), id: other, label: 'repaired' }
    writeFileSync(incomplete, JSON.stringify({ ...original, rootId: undefined }))
    const missing = join(dir, 'open-missing.json')
    symlinkSync(join(dir, 'gone'), missing)
    const damaged = join(dir, 'open-damaged.json')
    writeFileSync(damaged, '{')
    const invalid = join(dir, 'open-invalid.json')
    writeFileSync(invalid, '{}')
    const mismatch = join(dir, 'open-mismatch.json')
    writeFileSync(mismatch, saved)
    const again = make({}, base).c
    const labels = again.project(cwd).map((s) => s.label)
    await turn(again, 's2', cwd, 'another save', () => writeFileSync(join(cwd, 'a.txt'), 'new'))
    expect.soft(lstatSync(missing, { throwIfNoEntry: false })?.isSymbolicLink()).toBe(true)
    expect.soft([damaged, invalid, mismatch].map((path) => existsSync(path) && readFileSync(path, 'utf8'))).toEqual(['{', '{}', saved])
    expect.soft(labels).toEqual(['recover'])
    expect(existsSync(note)).toBe(false)
    expect(existsSync(incomplete)).toBe(true)
    writeFileSync(incomplete, JSON.stringify(original))
    expect(make({}, base).c.project(cwd).map((s) => s.label)).toContain('repaired')
    expect(existsSync(incomplete)).toBe(false)
  })

  it('retries saving a recovered entry on the next look and only then removes its note', async () => {
    const cwd = workspace()
    const { c, base } = make()
    await c.stepStart('s1', 'fake', cwd, 'lost')
    const dir = shadowDirOf(base)
    const note = join(dir, readdirSync(dir).find((name) => name.startsWith('open-'))!)
    const blocked = join(dir, `steps.json.${process.pid}.tmp`)
    mkdirSync(blocked)
    const again = make({}, base).c
    expect.soft(again.project(cwd)[0]).toMatchObject({ label: 'lost', unsaved: true })
    expect(existsSync(note)).toBe(true)
    rmSync(blocked, { recursive: true })
    expect(again.project(cwd)[0]?.unsaved).toBeUndefined()
    expect(existsSync(note)).toBe(false)
    expect(make({}, base).c.project(cwd).map((s) => s.label)).toEqual(['lost'])
  })

  it('is not forgotten when its end could not be saved before Regatta ended', async () => {
    const cwd = workspace()
    const { c, base } = make()
    await turn(c, 's1', cwd, 'one', () => writeFileSync(join(cwd, 'a.txt'), 'a agent\n'))
    const dir = shadowDirOf(base)
    const blocked = join(dir, `steps.json.${process.pid}.tmp`)
    const notes = (): string[] => readdirSync(dir).filter((name) => name.startsWith('open-'))
    mkdirSync(blocked)
    await turn(c, 's1', cwd, 'two', () => writeFileSync(join(cwd, 'c.txt'), 'c agent\n'))
    expect(notes()).toHaveLength(1)
    // As a start after a crash finds it: the list has only the first.
    const crashed = temp('regatta-crashed-')
    cpSync(base, crashed, { recursive: true })
    rmSync(join(shadowDirOf(crashed), `steps.json.${process.pid}.tmp`), { recursive: true })
    const [lost, one] = make({}, crashed).c.project(cwd)
    expect(lost).toMatchObject({ label: 'two', failed: 'Checkpoint end failed: Regatta ended before this turn was saved' })
    expect(one).toMatchObject({ label: 'one' })

    // Without a crash the next save gets it.
    rmSync(blocked, { recursive: true })
    await turn(c, 's1', cwd, 'three', () => writeFileSync(join(cwd, 'c.txt'), 'c again\n'))
    expect(notes()).toEqual([])
    expect(make({}, base).c.project(cwd).map((s) => [s.label, s.failed])).toEqual([['three', undefined], ['two', undefined], ['one', undefined]])
  })

  it('leaves no note once its end is saved, or when it changed nothing', async () => {
    const cwd = workspace()
    const { c, base } = make()
    await turn(c, 's1', cwd, 'one', () => writeFileSync(join(cwd, 'a.txt'), 'a agent\n'))
    await c.stepStart('s1', 'fake', cwd, 'nothing')
    expect(readdirSync(shadowDirOf(base)).filter((name) => name.startsWith('open-'))).toHaveLength(1)
    await c.stepEnd('s1')
    expect(readdirSync(shadowDirOf(base)).filter((name) => name.startsWith('open-'))).toEqual([])
    expect(make({}, base).c.project(cwd).map((s) => s.label)).toEqual(['one'])
  })
})

describe('an operation that could not be saved', () => {
  it('blocks other steps until it is, and does not ask for a restart', async () => {
    const cwd = workspace()
    const { c, base } = make()
    const one = await turn(c, 's1', cwd, 'one', () => writeFileSync(join(cwd, 'a.txt'), 'a agent\n'))
    const two = await turn(c, 's1', cwd, 'two', () => writeFileSync(join(cwd, 'c.txt'), 'c agent\n'))
    const dir = shadowDirOf(base)
    mkdirSync(join(dir, `steps.json.${process.pid}.tmp`))
    await c.rollback(one.id) // history save fails: the journal stays
    expect(existsSync(join(dir, 'op.json'))).toBe(true)

    const res = await c.rollback(two.id)
    expect(res.refused).toMatch(/could not be saved .* Keep Regatta open until then/)
    expect(readFileSync(join(cwd, 'c.txt'), 'utf8')).toBe('c agent\n')

    rmSync(join(dir, `steps.json.${process.pid}.tmp`), { recursive: true })
    expect((await c.rollback(two.id)).verified).toBe(true)
    expect(readFileSync(join(cwd, 'c.txt'), 'utf8')).toBe('c original\n')
    expect(existsSync(join(dir, 'op.json'))).toBe(false)
    const { c: after } = make({}, base)
    expect(after.list('s1').map((s) => [s.label, s.rolledBack, s.partial ?? false])).toEqual([['two', true, false], ['one', true, false]])
  })

  it('of another Regatta still needs a restart, after this one has saved what it has', async () => {
    const cwd = workspace()
    const { c, base } = make()
    const one = await turn(c, 's1', cwd, 'one', () => writeFileSync(join(cwd, 'a.txt'), 'a agent\n'))
    const dir = shadowDirOf(base)
    const blocked = join(dir, `steps.json.${process.pid}.tmp`)
    mkdirSync(blocked)
    const two = await turn(c, 's1', cwd, 'two', () => writeFileSync(join(cwd, 'c.txt'), 'c agent\n'))
    expect(c.list('s1').map((s) => [s.label, s.unsaved ?? false])).toEqual([['two', true], ['one', false]])
    writeFileSync(join(dir, 'op.json'), JSON.stringify({ v: 1, kind: 'rollback', stepId: one.id, opId: 'abc', paths: ['a.txt'], rewoundBefore: [], pre: one.start, startedAt: 1 }))
    expect((await c.rollback(two.id)).refused).toMatch(/Keep Regatta open/)
    rmSync(blocked, { recursive: true })
    expect((await c.rollback(two.id)).refused).toMatch(/Restart Regatta/)
    expect(c.list('s1').some((s) => s.unsaved)).toBe(false)
    const { c: after } = make({}, base)
    expect(after.list('s1').map((s) => s.label)).toEqual(['two', 'one'])
  })
})

describe('finding 4: unprotected turns', () => {
  it('records a turn marked unprotected, offers no rollback, and keeps the folder blocked until it ends', async () => {
    const cwd = workspace()
    const { c } = make()
    await c.stepStart('s1', 'fake', cwd, 'slow start')
    c.markUnprotected('s1', 'the opening snapshot was still running after 30 seconds')
    writeFileSync(join(cwd, 'a.txt'), 'a agent\n')

    const during = c.list('s1').find((s) => s.label === 'slow start')
    expect(during?.unprotected).toMatch(/30 seconds/)
    expect(during?.blockedReason).toMatch(/This turn is not protected/)

    // Another session finishes a step in the same folder while the first is still running.
    const other = await turn(c, 's2', cwd, 'other', () => writeFileSync(join(cwd, 'b.txt'), 'b\n'))
    expect(other.shared).toBe(true)
    expect((await c.rollback(other.id)).refused).toBeTruthy()

    await c.stepEnd('s1')
    const done = c.list('s1').find((s) => s.label === 'slow start')!
    expect(done.unprotected).toBeTruthy()
    const res = await c.rollback(done.id)
    expect(res.refused).toMatch(/not protected/)
    expect(readFileSync(join(cwd, 'a.txt'), 'utf8')).toBe('a agent\n')
  })
})

describe('finding 7: nested repositories', () => {
  it('keeps a tracked file inside a folder that became its own repository', async () => {
    const cwd = workspace({ 'a.txt': 'a\n', 'nested/file.txt': 'orig\n' })
    const { c } = make()
    const step = await turn(c, 's1', cwd, 'edit nested', () => writeFileSync(join(cwd, 'nested', 'file.txt'), 'agent\n'))
    makeRepoIn(join(cwd, 'nested'))

    const res = await c.rollback(step.id)

    expect(readFileSync(join(cwd, 'nested', 'file.txt'), 'utf8')).toBe('agent\n')
    expect(res.files.find((f) => f.path === 'nested/file.txt')?.action).toBe('kept')
    expect(res.files.find((f) => f.path === 'nested/file.txt')?.note).toMatch(/nested git repository/)
  })

  it('keeps a deleted file when its folder became a repository', async () => {
    const cwd = workspace({ 'a.txt': 'a\n', 'nested/file.txt': 'orig\n' })
    const { c } = make()
    const step = await turn(c, 's1', cwd, 'delete nested', () => unlinkSync(join(cwd, 'nested', 'file.txt')))
    makeRepoIn(join(cwd, 'nested'))
    await c.rollback(step.id)
    expect(existsSync(join(cwd, 'nested', 'file.txt'))).toBe(false)
  })
})

describe('finding 9: symlink targets are raw bytes', () => {
  it('restores and redoes a symlink whose target is not UTF-8', async () => {
    const cwd = workspace({ 'a.txt': 'a\n' })
    const target = Buffer.from([0x66, 0xff, 0xfe, 0x2f, 0x78])
    try {
      symlinkSync(target as unknown as string, join(cwd, 'lnk'))
    } catch {
      return // this file system refuses such targets
    }
    const { c } = make()
    const step = await turn(c, 's1', cwd, 'replace link', () => {
      unlinkSync(join(cwd, 'lnk'))
      writeFileSync(join(cwd, 'lnk'), 'plain\n')
    })

    const res = await c.rollback(step.id)

    expect(res.verified).toBe(true)
    expect(readlinkSync(join(cwd, 'lnk'), { encoding: 'buffer' }).equals(target)).toBe(true)
    await c.redo(step.id)
    expect(readFileSync(join(cwd, 'lnk'), 'utf8')).toBe('plain\n')
    const back = await c.rollback(step.id)
    expect(back.verified).toBe(true)
    expect(readlinkSync(join(cwd, 'lnk'), { encoding: 'buffer' }).equals(target)).toBe(true)
  })
})

describe('finding 10: operational failures are not user edits', () => {
  it('a git failure while writing leaves the step retryable, not "already rolled back"', async () => {
    const cwd = workspace()
    const { c } = make()
    const step = await turn(c, 's1', cwd, 'edit', () => writeFileSync(join(cwd, 'a.txt'), 'a agent\n'))
    const counter = join(temp('regatta-cnt-'), 'n')

    await withFakeGit(failingHash(cwd, counter, 2), async () => {
      const res = await c.rollback(step.id)
      const file = res.files.find((f) => f.path === 'a.txt')!
      expect(file.action).toBe('kept')
      expect(file.error).toBe(true)
      expect(file.note).not.toMatch(/you edited/)
      expect(res.verified).toBe(false)
    })
    expect(readFileSync(join(cwd, 'a.txt'), 'utf8')).toBe('a agent\n')
    expect(c.list('s1')[0]?.rolledBack).toBe(false)

    const retry = await c.rollback(step.id)
    expect(retry.verified).toBe(true)
    expect(readFileSync(join(cwd, 'a.txt'), 'utf8')).toBe('a original\n')
  })

  it('a read-back failure makes the operation partial and retryable', async () => {
    const cwd = workspace()
    const { c } = make()
    const step = await turn(c, 's1', cwd, 'edit', () => writeFileSync(join(cwd, 'a.txt'), 'a agent\n'))
    const counter = join(temp('regatta-cnt-'), 'n')

    await withFakeGit(failingHash(cwd, counter, 3), async () => {
      const res = await c.rollback(step.id)
      expect(res.verified).toBe(false)
      expect(res.summary).toMatch(/could not be confirmed/)
    })
    const mid = c.list('s1')[0]!
    expect(mid.rolledBack).toBe(true)
    expect(mid.partial).toBe(true)

    const retry = await c.rollback(step.id)
    expect(retry.verified).toBe(true)
    expect(retry.files.find((f) => f.path === 'a.txt')?.action).toBe('rewound')
    expect(c.list('s1')[0]?.partial).toBeFalsy()
  })

  it('a hash failure while planning refuses the whole operation and changes nothing', async () => {
    const cwd = workspace()
    const { c } = make()
    const step = await turn(c, 's1', cwd, 'edit', () => {
      writeFileSync(join(cwd, 'a.txt'), 'a agent\n')
      writeFileSync(join(cwd, 'c.txt'), 'c agent\n')
    })
    const counter = join(temp('regatta-cnt-'), 'n')
    await withFakeGit(failingHash(cwd, counter, 0), async () => {
      const res = await c.rollback(step.id)
      expect(res.refused).toMatch(/Nothing was changed/)
    })
    expect(readFileSync(join(cwd, 'a.txt'), 'utf8')).toBe('a agent\n')
    expect(readFileSync(join(cwd, 'c.txt'), 'utf8')).toBe('c agent\n')
  })
})

describe('finding 1: the workspace root keeps its identity', () => {
  it('refuses when the folder was replaced by another one at the same path', async () => {
    const parent = temp('regatta-parent3-')
    const cwd = join(parent, 'ws')
    mkdirSync(cwd)
    writeFileSync(join(cwd, 'a.txt'), 'a original\n')
    const { c } = make()
    const step = await turn(c, 's1', cwd, 'edit', () => writeFileSync(join(cwd, 'a.txt'), 'a agent\n'))
    renameSync(cwd, join(parent, 'ws-old'))
    mkdirSync(cwd)
    writeFileSync(join(cwd, 'a.txt'), 'a agent\n')

    const res = await c.rollback(step.id)

    expect(res.refused).toMatch(/not the one this step was recorded in/)
    expect(readFileSync(join(cwd, 'a.txt'), 'utf8')).toBe('a agent\n')
  })

  it('knows the folder again when its disk came back under another number, but not another folder', async () => {
    const cwd = workspace()
    const { c, base } = make()
    const step = await turn(c, 's1', cwd, 'edit', () => writeFileSync(join(cwd, 'a.txt'), 'a edited\n'))
    const stepsFile = join(shadowDirOf(base), 'steps.json')
    const saved = JSON.parse(readFileSync(stepsFile, 'utf8')) as [Record<string, unknown>]
    const { dev, ino, birthtimeMs } = statSync(cwd)
    // A disk without that time gets no second way to know its folders.
    if (birthtimeMs === 0) return
    /** What a new start finds in the list. */
    const after = (change: Record<string, unknown>): Checkpoints => {
      writeFileSync(stepsFile, JSON.stringify([{ ...saved[0], ...change }]))
      return make({}, base).c
    }
    for (const other of [{ rootId: `${dev + 1}:${ino + 1}` }, { rootId: `${dev + 1}:${ino}`, rootMade: birthtimeMs - 5 }, { rootId: `${dev + 1}:${ino}`, rootMade: undefined }]) {
      expect((await after(other).rollback(step.id)).refused).toContain('not the one this step was recorded in')
    }
    expect(readFileSync(join(cwd, 'a.txt'), 'utf8')).toBe('a edited\n')
    const back = after({ rootId: `${dev + 1}:${ino}` })
    expect((await back.rollback(step.id)).verified).toBe(true)
    expect(readFileSync(join(cwd, 'a.txt'), 'utf8')).toBe('a original\n')
    expect((await back.redo(step.id)).verified).toBe(true)
  })

  it('refuses when the folder became a symlink to another folder', async () => {
    const parent = temp('regatta-parent3-')
    const cwd = join(parent, 'ws')
    const other = join(parent, 'other')
    mkdirSync(cwd)
    mkdirSync(other)
    writeFileSync(join(cwd, 'a.txt'), 'a original\n')
    const { c } = make()
    const step = await turn(c, 's1', cwd, 'edit', () => writeFileSync(join(cwd, 'a.txt'), 'a agent\n'))
    writeFileSync(join(other, 'a.txt'), 'a agent\n')
    renameSync(cwd, join(parent, 'ws-old'))
    symlinkSync(other, cwd)

    const res = await c.rollback(step.id)

    expect(res.refused).toBeTruthy()
    expect(readFileSync(join(other, 'a.txt'), 'utf8')).toBe('a agent\n')
    expect(lstatSync(cwd).isSymbolicLink()).toBe(true)
  })
})

describe('findings 11 and 12: records and garbage', () => {
  it('keeps only the newest failed records', async () => {
    const cwd = workspace()
    const { c, base } = make({ maxFailedRecords: 2 })
    for (let i = 0; i < 4; i++) {
      await c.stepStart('s1', 'fake', cwd, `t${i}`)
      writeFileSync(join(cwd, 'a.txt'), `${i}\n`)
      const lock = join(shadowDirOf(base), 'index.lock')
      writeFileSync(lock, '')
      await expect(c.stepEnd('s1')).rejects.toThrow()
      unlinkSync(lock)
    }
    await turn(c, 's1', cwd, 'good', () => writeFileSync(join(cwd, 'b.txt'), 'b\n'))
    const labels = c.list('s1').map((s) => s.label)
    expect(labels).toContain('good')
    expect(labels.filter((l) => l.startsWith('t'))).toHaveLength(2)
  })

  it('counts dropped snapshots across restarts and cleans up when the count is reached', async () => {
    const cwd = workspace()
    const first = make({ gcAfterDrops: 3 })
    await turn(first.c, 's1', cwd, 'e1', () => {}).catch(() => undefined)
    const dir = shadowDirOf(first.base)
    expect(readFileSync(join(dir, 'garbage.txt'), 'utf8')).toBe('1')
    const second = make({ gcAfterDrops: 3 }, first.base)
    await second.c.stepStart('s1', 'fake', cwd, 'e2')
    await second.c.stepEnd('s1')
    expect(readFileSync(join(dir, 'garbage.txt'), 'utf8')).toBe('2')
    await second.c.stepStart('s1', 'fake', cwd, 'e3')
    await second.c.stepEnd('s1')
    expect(readFileSync(join(dir, 'garbage.txt'), 'utf8')).toBe('0')
  })
})
