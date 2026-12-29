// A step that opens because a key might be the answer to a question. Until that is known it takes no roll back from another agent.

import { cpSync, existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, expect, it, vi } from 'vitest'
import { Checkpoints } from './checkpoints'

vi.setConfig({ testTimeout: 60_000 })

const cleanup: string[] = []
function temp(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'regatta-maybe-')))
  cleanup.push(dir)
  return dir
}
afterAll(() => {
  for (const dir of cleanup) rmSync(dir, { recursive: true, force: true })
})

/** Agent `a` works in the folder, and a key goes to agent `b`, which asks something. */
function setup() {
  const cwd = temp()
  const base = temp()
  const changed: string[] = []
  writeFileSync(join(cwd, 'page'), 'old')
  const open = () => new Checkpoints({ baseDir: () => base, emitChanged: (id) => changed.push(id), log: () => {}, retryDelayMs: 1 })
  const c = open()
  return {
    c,
    changed,
    afterCrash: () => {
      const copy = temp()
      cpSync(base, copy, { recursive: true })
      return new Checkpoints({ baseDir: () => copy, emitChanged: () => {} }).project(cwd)
    },
    write: (name: string) => writeFileSync(join(cwd, name), 'new'),
    read: (name: string) => (existsSync(join(cwd, name)) ? readFileSync(join(cwd, name), 'utf8') : null),
    work: () => c.stepStart('a', 'fake', cwd, 'work'),
    key: () => c.stepStart('b', 'fake', cwd, 'key', true),
    /** Each step with whether it is shared, the newest first. Another start of Regatta reads the same, unless it says otherwise. */
    steps: () => {
      const list = (from: Checkpoints) => from.project(cwd).map((s) => [s.label, s.shared === true && s.blockedReason !== undefined])
      expect(list(open())).toEqual(list(c))
      return list(c)
    }
  }
}
type Setup = ReturnType<typeof setup>

it.each<[string, (t: Setup) => Promise<void>]>([
  ['came in the middle of the work', async (t) => {
    await t.work()
    await t.key()
    await t.c.stepEnd('b')
    t.write('page')
    await t.c.stepEnd('a')
  }],
  ['came before it', async (t) => {
    await t.key()
    await t.work()
    await t.c.stepEnd('b')
    t.write('page')
    await t.c.stepEnd('a')
  }],
  ['is known to be none, whatever changed meanwhile', async (t) => {
    await t.work()
    await t.key()
    t.write('page')
    await t.c.stepEnd('a')
    await t.c.stepEnd('b', true)
  }]
])('a key that was no answer leaves nothing: it %s', async (_, run) => {
  const t = setup()
  await run(t)
  expect(t.steps()).toEqual([['work', false]])
  expect((await t.c.rollback(t.c.list('a')[0]!.id)).verified).toBe(true)
  expect(t.read('page')).toBe('old')
  expect([t.c.list('b'), t.changed.includes('b')]).toEqual([[], false])
})

it.each<[string, (t: Setup) => Promise<void>]>([
  ['while the work goes on', async (t) => {
    t.c.stepAnswered('b')
    t.write('mine')
    await t.c.stepEnd('b')
    await t.c.stepEnd('a')
  }],
  ['after the work was saved', async (t) => {
    t.write('mine')
    await t.c.stepEnd('a')
    // When Regatta ends now, nobody ever finds out.
    const recovered = t.afterCrash()
    expect(recovered).toHaveLength(2)
    expect(recovered.find((s) => s.label === 'work')?.shared).toBe(true)
    expect(recovered.find((s) => s.label === 'key')?.failed).toContain('before this turn was saved')
    expect(t.c.list('a')[0]?.shared).toBeFalsy()
    // Not before it is known what the key was.
    expect((await t.c.rollback(t.c.list('a')[0]!.id)).refused).toContain('still working')
    t.c.stepAnswered('b')
    await t.c.stepEnd('b')
  }],
  ['and the question stayed, but files changed', async (t) => {
    t.write('mine')
    await t.c.stepEnd('a')
    await t.c.stepEnd('b')
  }],
  ['and nobody can tell what changed, since the snapshot was late', async (t) => {
    t.c.markUnprotected('b', 'late')
    t.write('mine')
    await t.c.stepEnd('a')
    await t.c.stepEnd('b')
  }]
])('a key that was the answer makes both steps shared ones: %s', async (_, run) => {
  const t = setup()
  await t.work()
  t.write('page')
  await t.key()
  await run(t)
  expect(t.steps().sort()).toEqual([['key', true], ['work', true]].slice(t.c.list('b').length ? 0 : 1))
  expect((await t.c.rollback(t.c.list('a')[0]!.id)).refused).toBeTruthy()
  expect([t.read('page'), t.read('mine')]).toEqual(['new', 'new'])
})

it('two keys in two panes share nothing until both were answers', async () => {
  const t = setup()
  const { c } = t
  const both = async (): Promise<boolean[]> => {
    await c.stepStart('a', 'fake', join(cleanup.at(-2)!), 'one', true)
    await t.key()
    return [...c['regs']].map((reg) => reg.shared)
  }
  expect(await both()).toEqual([false, false])
  c.stepAnswered('a')
  expect([...c['regs']].map((reg) => reg.shared)).toEqual([false, false])
  c.stepAnswered('b')
  expect([...c['regs']].map((reg) => reg.shared)).toEqual([true, true])
})

it('a key that was no answer takes back what the list said about its late snapshot', async () => {
  const t = setup()
  await t.key()
  t.c.markUnprotected('b', 'late')
  expect(t.c.list('b')).toHaveLength(1)
  await t.c.stepEnd('b', true)
  expect([t.c.list('b'), t.steps()]).toEqual([[], []])
})
