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
    expect(c.list('s').map((step) => [step.label, step.unsaved ?? false])).toEqual([['four', false], ['three', true], ['of the other project', false]])
    expect(logs.filter((line) => line.includes(store))).toEqual([expect.stringContaining('Could not read the checkpoint history')])
    await expect(c.rollback('no-such-step')).rejects.toThrow('Could not read the checkpoint history')
    chmodSync(list, 0o644)
    expect(readFileSync(list, 'utf8')).toBe(before)
    await turn(c, 'five')
    expect(saved(base)).toEqual(['five', 'four', 'three', 'of the other project', 'two', 'one'])
    expect(c.list('s').some((step) => step.unsaved)).toBe(false)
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
    symlinkSync(store, join(base, nameOf(now.cwd)))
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

/** The storage name of the store that `cwd` gets. */
const nameOf = (cwd: string): string => createHash('sha1').update(cwd).digest('hex').slice(0, 12)
interface Saved { id: string; label: string; endedAt: number }
const listIn = (store: string): Saved[] => JSON.parse(readFileSync(join(store, 'steps.json'), 'utf8')) as Saved[]

describe('a save takes a step out of the list only when this run dropped it', () => {
  /** The store of a project is a link to `place`, and another project shares it through a link of its own. */
  async function makeLinked() {
    const made = await makeDisk()
    const place = join(temp(), 'place')
    renameSync(made.store, place)
    symlinkSync(place, made.store)
    const other = makeProject()
    symlinkSync(place, join(made.base, nameOf(other.cwd)))
    return { ...made, other, place, away: () => renameSync(place, `${place}-away`), back: () => renameSync(`${place}-away`, place) }
  }

  it('when its link led nowhere at the start of a turn and works again before the end', async () => {
    const { base, cwd, place, turn, away, back } = await makeLinked()
    away()
    const { c } = start(base)
    await expect(c.stepStart('s', 'fake', cwd, 'three')).rejects.toThrow()
    back()
    expect(labels(c)).toEqual(['three', 'two', 'one'])
    await c.stepEnd('s')
    expect(listIn(place).map((step) => step.label)).toEqual(['three', 'two', 'one'])
    await turn(c, 'four')
    expect(saved(base)).toEqual(['four', 'three', 'two', 'one'])
  })

  it('and makes no new store in the place of one that goes during a turn', async () => {
    const { base, cwd, place, turn, away, back } = await makeLinked()
    const { c } = start(base)
    await c.stepStart('s', 'fake', cwd, 'three')
    writeFileSync(join(cwd, 'page'), 'three')
    away()
    await expect(c.stepEnd('s')).rejects.toThrow(`${place} is not there. Is its disk connected?`)
    expect(existsSync(place)).toBe(false)
    expect(c.list('s')[0]).toMatchObject({ label: 'three', failed: expect.stringContaining('Is its disk connected?'), unsaved: true })
    await expect(c.stepStart('s', 'fake', cwd, 'four')).rejects.toThrow(`leads to ${place}, which is missing. Is its disk connected?`)
    await c.stepEnd('s')
    back()
    await turn(c, 'five')
    expect(saved(base)).toEqual(['five', 'four', 'three', 'two', 'one'])
    expect(c.list('s').some((step) => step.unsaved)).toBe(false)
  })

  it('and keeps the record of a roll back that could not be saved', async () => {
    const { base, cwd, other, place, away, back } = await makeLinked()
    await other.turn(start(base).c, 'three')
    away()
    const { c } = start(base)
    await expect(c.stepStart('s', 'fake', cwd, 'four')).rejects.toThrow()
    back()
    const blocked = join(place, `steps.json.${process.pid}.tmp`)
    mkdirSync(blocked)
    expect((await c.rollback(c.list('s').find((step) => step.label === 'three')!.id)).summary).toContain('the history could not be saved')
    await c.stepEnd('s')
    expect(existsSync(join(place, 'op.json'))).toBe(true)
    rmSync(blocked, { recursive: true })
    expect(start(base).c.list('s').find((step) => step.label === 'three')).toMatchObject({ rolledBack: true })
  })

  it('and not a record this Regatta cannot read', async () => {
    const { base, store, turn } = await makeDisk()
    const newer = { id: 'from-a-newer-regatta', endedAt: 'another kind of time', what: { ever: 1 } }
    writeFileSync(join(store, 'steps.json'), JSON.stringify([newer, ...listIn(store)]))
    const { c } = start(base)
    await turn(c, 'three')
    expect(labels(c)).toEqual(['three', 'two', 'one'])
    expect(listIn(store)).toContainEqual(newer)
  })

  it('and not one it dropped earlier, once more', async () => {
    const { base, store, turn } = await makeDisk()
    const c = new Checkpoints({ baseDir: () => base, emitChanged: () => undefined, log: () => undefined, maxSteps: 2 })
    const blocked = join(store, `steps.json.${process.pid}.tmp`)
    mkdirSync(blocked)
    await turn(c, 'three')
    expect(labels(c)).toEqual(['three', 'two'])
    rmSync(blocked, { recursive: true })
    // The list is another version now, and still holds the step that was dropped.
    writeFileSync(join(store, 'steps.json'), `${readFileSync(join(store, 'steps.json'), 'utf8')}\n`)
    expect(labels(c)).toEqual(['three', 'two'])
    await turn(c, 'four')
    expect(listIn(store).map((step) => step.label)).toEqual(['four', 'three'])
  })

  /** Always the same numbers for one seed, so a failure can be repeated. */
  function dice(seed: number): (sides: number) => number {
    return (sides) => {
      seed = (seed * 1103515245 + 12345) % 2147483648
      return Math.floor((seed / 2147483648) * sides)
    }
  }

  async function randomOrder(seed: number, limit?: number): Promise<void> {
    const roll = dice(seed)
    const { base, store, place, cwd, turn, other } = await makeLinked()
    const copy = join(temp(), 'copy')
    cpSync(place, copy, { recursive: true })
    const places = [place, copy]
    const projects = [{ cwd, turn, link: store }, { ...other, link: join(base, nameOf(other.cwd)) }]
    const isAway = (at: string): boolean => existsSync(`${at}-away`)
    const back = (at: string): void => { if (isAway(at)) renameSync(`${at}-away`, at) }
    const lead = (link: string, to: string): void => { unlinkSync(link); symlinkSync(to, link) }
    const fresh = (): Checkpoints => new Checkpoints({ baseDir: () => base, emitChanged: () => undefined, log: () => undefined, retryDelayMs: 1, maxSteps: limit })
    const lists = (): Saved[][] => places.map((at) => listIn(isAway(at) ? `${at}-away` : at))
    let c = fresh()
    let open = false
    let count = 0
    const done: string[] = []
    let before = lists()
    const ever = new Set(before.flat().map((step) => step.id))
    const check = (what: string): void => {
      done.push(what)
      const after = lists()
      before.forEach((steps, at) => {
        for (const step of steps) {
          if (after[at]!.some((other) => other.id === step.id)) continue
          // Only the limit drops steps here: then enough newer ones are left.
          const newer = after[at]!.filter((other) => other.endedAt >= step.endedAt).length
          expect(newer, `seed ${seed}: "${step.label}" is lost from ${['place', 'copy'][at]} after ${done.join(', ')}`).toBeGreaterThanOrEqual(limit ?? Infinity)
        }
      })
      before = after
      after.flat().forEach((step) => ever.add(step.id))
    }
    for (let i = 0; i < 24; i++) {
      const at = places[roll(2)]!
      const project = projects[roll(2)]!
      const what = roll(8)
      if (what === 0) {
        if (!isAway(at)) renameSync(at, `${at}-away`)
        check('away')
      } else if (what === 1) {
        back(at)
        check('back')
      } else if (what === 2) {
        lead(project.link, at)
        check('another place')
      } else if (what === 3) {
        c = fresh()
        open = false
        if (roll(2)) c.list('s')
        check('restart')
      } else if (what === 4) {
        c.list('s')
        check('look')
      } else if (open) {
        await c.stepEnd('s').catch(() => undefined)
        open = false
        check('end')
      } else {
        const label = `turn ${++count}`
        await c.stepStart('s', 'fake', project.cwd, label).catch(() => undefined)
        writeFileSync(join(project.cwd, 'page'), `${seed} ${label}`)
        open = true
        check('begin')
      }
    }
    if (limit) return
    // With both places there again, one more turn in each saves what could not be saved before.
    if (open) await c.stepEnd('s').catch(() => undefined)
    places.forEach(back)
    c.list('s').forEach((step) => ever.add(step.id))
    for (const at of places) {
      lead(store, at)
      await turn(c, `last in ${at}`)
      check('last')
    }
    const kept = new Set(lists().flat().map((step) => step.id))
    expect([...ever].filter((id) => !kept.has(id) && !id.startsWith('notice-')), `seed ${seed}: ${done.join(', ')}`).toEqual([])
  }

  it('in any order of away, back, another place, turns and restarts', async () => {
    await Promise.all([1, 2, 3, 4, 5, 6, 7, 8].map((seed) => randomOrder(seed)))
  })

  it('in any order, when the limit drops steps too', async () => {
    await Promise.all([11, 12, 13, 14, 15, 16, 17, 18].map((seed) => randomOrder(seed, 3)))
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
