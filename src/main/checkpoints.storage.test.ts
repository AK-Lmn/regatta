// The saved lists (steps.json) survive a storage that is away, unreadable, a link or exchanged for another one.

import { createHash } from 'node:crypto'
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it, vi } from 'vitest'
import { Checkpoints } from './checkpoints'

vi.setConfig({ testTimeout: 60_000 })

const cleanup: string[] = []
afterAll(() => cleanup.forEach((dir) => rmSync(dir, { recursive: true, force: true })))
function temp(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'regatta-storage-')))
  cleanup.push(dir)
  return dir
}

/** Regatta with its storage at `base`, as after a start. */
function start(base: string) {
  const logs: string[] = []
  const c = new Checkpoints({ baseDir: () => base, emitChanged: () => undefined, log: (message) => logs.push(message), retryDelayMs: 1 })
  return { c, logs }
}
const labels = (c: Checkpoints): string[] => c.list('s').map((step) => step.label)
/** What a new start finds. */
const saved = (base: string): string[] => labels(start(base).c)

/** A project, and a turn of an agent that writes `label` into its file. */
function makeProject(): { cwd: string; turn: (c: Checkpoints, label: string) => Promise<void> } {
  const cwd = temp()
  writeFileSync(join(cwd, 'page'), 'original')
  return {
    cwd,
    turn: async (c, label) => {
      await c.stepStart('s', 'fake', cwd, label)
      writeFileSync(join(cwd, 'page'), label)
      await c.stepEnd('s')
    }
  }
}

/** A disk that can be taken away, with a storage on it that holds the steps "two" and "one". */
async function makeDisk() {
  const disk = join(temp(), 'disk')
  const base = join(disk, 'checkpoints')
  const project = makeProject()
  const { c } = start(base)
  await project.turn(c, 'one')
  await project.turn(c, 'two')
  return { disk, base, store: join(base, readdirSync(base)[0]!), ...project, away: () => renameSync(disk, `${disk}-away`), back: () => renameSync(`${disk}-away`, disk) }
}

describe('a storage that is away', () => {
  it('keeps the saved list when it comes after the first look', async () => {
    const { base, turn, away, back } = await makeDisk()
    away()
    const { c } = start(base)
    expect(labels(c)).toEqual([])
    back()
    await turn(c, 'three')
    await turn(c, 'four')
    expect(saved(base)).toEqual(['four', 'three', 'two', 'one'])
  })

  it('says which link leads nowhere, and starts no list in its place', async () => {
    const { disk, turn, away, back } = await makeDisk()
    const link = join(temp(), '.regatta')
    symlinkSync(disk, link)
    const base = join(link, 'checkpoints')
    away()
    const { c } = start(base)
    await expect(c.stepStart('s', 'fake', temp(), 'three')).rejects.toThrow(`${link} leads to ${disk}, which is missing. Is its disk connected?`)
    expect(c.list('s')).toMatchObject([{ label: 'three', unprotected: expect.stringContaining('Is its disk connected?') }])
    await c.stepEnd('s')
    await expect(c.rollback('no-such-step')).rejects.toThrow('Is its disk connected?')
    expect(existsSync(disk)).toBe(false)
    back()
    await turn(c, 'four')
    expect(saved(base)).toEqual(['four', 'two', 'one'])
  })

  it('makes no new one when it goes while Regatta runs, and goes on when it is back', async () => {
    const { disk, base, cwd, turn, away, back } = await makeDisk()
    const { c } = start(base)
    await turn(c, 'three')
    const [three] = c.list('s')
    away()
    await expect(c.stepStart('s', 'fake', cwd, 'four')).rejects.toThrow('is not there any more. Is its disk connected?')
    await c.stepEnd('s')
    expect((await c.rollback(three!.id)).refused).toContain('is not there any more')
    expect(existsSync(disk)).toBe(false)
    back()
    await turn(c, 'five')
    expect(saved(base)).toEqual(['five', 'three', 'two', 'one'])
    expect((await c.rollback(c.list('s')[0]!.id)).verified).toBe(true)
  })

  it('ends a step that was open when it went', async () => {
    const { disk, base, cwd, turn, away, back } = await makeDisk()
    const { c } = start(base)
    await c.stepStart('s', 'fake', cwd, 'three')
    away()
    await expect(c.stepEnd('s')).rejects.toThrow('is not there any more')
    expect(c.list('s')[0]).toMatchObject({ label: 'three', failed: expect.stringContaining('is not there any more') })
    expect(existsSync(disk)).toBe(false)
    back()
    // Nothing counts as still working in the folder.
    expect((await c.rollback(c.list('s')[1]!.id)).verified).toBe(true)
    await turn(c, 'four')
    expect(saved(base)).toEqual(['four', 'three', 'two', 'one'])
  })

  it('recovers a roll back that a crash cut short, also when it comes after the first look', async () => {
    const { base, store, away, back } = await makeDisk()
    const { c } = start(base)
    // The list cannot be saved, so the record of the operation stays, as after a crash.
    const blocked = join(store, `steps.json.${process.pid}.tmp`)
    mkdirSync(blocked)
    await c.rollback(c.list('s')[0]!.id)
    rmSync(blocked, { recursive: true })
    // The same run does not take its own record for a crash when the list changes.
    writeFileSync(join(store, 'steps.json'), readFileSync(join(store, 'steps.json')))
    c.list('s')
    expect(existsSync(join(store, 'op.json'))).toBe(true)
    away()
    const { c: again } = start(base)
    expect(labels(again)).toEqual([])
    back()
    expect(again.list('s')[0]).toMatchObject({ label: 'two', rolledBack: true })
    expect(existsSync(join(store, 'op.json'))).toBe(false)
  })
})

describe('a list on disk that this run has not read', () => {
  it('is added to what this run knows, not replaced', async () => {
    const { base, turn } = await makeDisk()
    const { c } = start(base)
    expect(labels(c)).toEqual(['two', 'one'])
    // An older Regatta writes the same store.
    await turn(start(base).c, 'three')
    await turn(c, 'four')
    expect(saved(base)).toEqual(['four', 'three', 'two', 'one'])
  })

  it.skipIf(process.getuid?.() === 0)('stays as it is while it cannot be read, and the others work', async () => {
    const { base, store, turn } = await makeDisk()
    const other = makeProject()
    await other.turn(start(base).c, 'of the other project')
    const list = join(store, 'steps.json')
    const before = readFileSync(list, 'utf8')
    chmodSync(list, 0)
    const { c, logs } = start(base)
    await turn(c, 'three')
    await other.turn(c, 'four')
    expect(labels(c)).toEqual(['four', 'three', 'of the other project'])
    expect(logs.filter((line) => line.includes(store))).toEqual([expect.stringContaining('Could not read the checkpoint history')])
    await expect(c.rollback('no-such-step')).rejects.toThrow('Could not read the checkpoint history')
    chmodSync(list, 0o644)
    expect(readFileSync(list, 'utf8')).toBe(before)
    await turn(c, 'five')
    expect(saved(base)).toEqual(['five', 'four', 'three', 'of the other project', 'two', 'one'])
    await expect(c.rollback('no-such-step')).rejects.toThrow('not found')
  })

  it.skipIf(process.getuid?.() === 0)('does not take the roll back of this run for a crash once it can be read', async () => {
    const { base, store, turn } = await makeDisk()
    chmodSync(join(store, 'steps.json'), 0)
    const { c } = start(base)
    await turn(c, 'three')
    // It is done, but cannot be saved. Its record is for the next start.
    expect((await c.rollback(c.list('s')[0]!.id)).summary).toContain('the history could not be saved')
    chmodSync(join(store, 'steps.json'), 0o644)
    expect(c.list('s').map((step) => [step.label, step.partial ?? false])).toEqual([['three', false], ['two', false], ['one', false]])
    expect(existsSync(join(store, 'op.json'))).toBe(true)
  })

  it('is read when a link gives its store a second name', async () => {
    const { base, store, turn } = await makeDisk()
    // The user wants the list of a project under its old name to go on for the folder it is in now.
    const now = makeProject()
    symlinkSync(store, join(base, createHash('sha1').update(now.cwd).digest('hex').slice(0, 12)))
    const { c } = start(base)
    await now.turn(c, 'three')
    await turn(c, 'four')
    expect(saved(base)).toEqual(['four', 'three', 'two', 'one'])
  })

  it.skipIf(process.getuid?.() === 0)('is read later when the whole storage could not be read at the first look', async () => {
    const { base, turn } = await makeDisk()
    chmodSync(base, 0)
    const { c, logs } = start(base)
    expect([labels(c), labels(c)]).toEqual([[], []])
    expect(logs).toEqual([expect.stringContaining('Could not read the checkpoint storage')])
    chmodSync(base, 0o755)
    await turn(c, 'three')
    expect(saved(base)).toEqual(['three', 'two', 'one'])
  })

  it('is read when its store is a link, and stays when the link leads nowhere', async () => {
    const { base, store, cwd, turn } = await makeDisk()
    const place = join(temp(), 'moved')
    renameSync(store, place)
    symlinkSync(place, store)
    const { c } = start(base)
    await turn(c, 'three')
    expect(saved(base)).toEqual(['three', 'two', 'one'])
    renameSync(place, `${place}-away`)
    const { c: again } = start(base)
    await expect(again.stepStart('s', 'fake', cwd, 'four')).rejects.toThrow()
    await again.stepEnd('s').catch(() => undefined)
    expect(existsSync(place)).toBe(false)
    renameSync(`${place}-away`, place)
    await turn(again, 'five')
    expect(saved(base)).toEqual(expect.arrayContaining(['five', 'three', 'two', 'one']))
  })

  it('is read when the storage leads somewhere else while Regatta runs', async () => {
    const { disk, turn } = await makeDisk()
    const link = join(temp(), '.regatta')
    symlinkSync(disk, link)
    const base = join(link, 'checkpoints')
    const { c } = start(base)
    expect(labels(c)).toEqual(['two', 'one'])
    // The user copies it to another disk and points the link there.
    const copy = join(temp(), 'copy')
    cpSync(disk, copy, { recursive: true })
    await turn(start(join(copy, 'checkpoints')).c, 'three')
    unlinkSync(link)
    symlinkSync(copy, link)
    await turn(c, 'four')
    expect(saved(base)).toEqual(['four', 'three', 'two', 'one'])
    expect(saved(join(disk, 'checkpoints'))).toEqual(['two', 'one'])
  })
})

it('makes the storage at the first start, with the folders above it', async () => {
  const base = join(temp(), 'home', '.regatta', 'checkpoints')
  const { c, logs } = start(base)
  expect(labels(c)).toEqual([])
  await makeProject().turn(c, 'one')
  expect(saved(base)).toEqual(['one'])
  expect(logs).toEqual([])
})
