// A random walk over a small folder, checked against a plain copy of it: every round makes random
// edits, new files, deletions and renames with fixed seeds, records them as a step, and then rolls the
// step back and undoes the roll back, comparing the folder with the copy after each change. The seeds
// are fixed, so a fault found once is found again.

import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative, sep } from 'node:path'
import { afterAll, describe, expect, it, vi } from 'vitest'
import { Checkpoints } from './checkpoints'

// Real git runs in every round; a loaded machine can take well over vitest's 5 s default.
vi.setConfig({ testTimeout: 60_000 })

const dirs: string[] = []
function temp(prefix: string): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)))
  dirs.push(dir)
  return dir
}
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true })
})

/** A small random generator with a fixed seed (mulberry32), so a run can be repeated exactly. */
function random(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** Every file below a folder, as path and content. Folders as such are not compared: git does not keep them. */
function filesOf(root: string): Map<string, string> {
  const out = new Map<string, string>()
  const walk = (dir: string): void => {
    for (const name of readdirSync(dir).sort()) {
      const path = join(dir, name)
      const st = statSync(path)
      if (st.isDirectory()) walk(path)
      else if (st.isFile()) out.set(relative(root, path).split(sep).join('/'), readFileSync(path, 'utf8'))
    }
  }
  walk(root)
  return out
}

/** A full copy of a folder, to compare a rolled back folder with. */
function copyOf(dir: string): string {
  const copy = temp('regatta-random-copy-')
  cpSync(dir, copy, { recursive: true })
  return copy
}

/** The names a round may write: four in the root, four in `sub`, four of them there at the start. */
const NAMES = ['a.txt', 'b.txt', 'e.txt', 'f.txt', 'sub/c.txt', 'sub/d.txt', 'sub/g.txt', 'sub/h.txt']
const INITIAL = ['a.txt', 'b.txt', 'sub/c.txt', 'sub/d.txt']

type Kind = 'edit' | 'create' | 'delete' | 'rename'

/** One change, made with plain file calls in the folder and in its copy alike. */
interface Op {
  kind: Kind
  path: string
  to?: string
  content?: string
}

function applyOp(root: string, op: Op): void {
  const path = join(root, ...op.path.split('/'))
  if (op.kind === 'delete') {
    unlinkSync(path)
    return
  }
  if (op.kind === 'rename') {
    renameSync(path, join(root, ...op.to!.split('/')))
    return
  }
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, op.content!)
}

/** The ops of one round: one of each kind, in a random order, plus up to two more. */
function opsOf(rng: () => number, present: string[]): Op[] {
  const kinds: Kind[] = ['edit', 'create', 'delete', 'rename']
  for (let i = kinds.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1))
    ;[kinds[i], kinds[j]] = [kinds[j]!, kinds[i]!]
  }
  const extra = Math.floor(rng() * 3)
  for (let i = 0; i < extra; i++) kinds.push(kinds[Math.floor(rng() * 4)]!)
  const content = (): string => `word ${Math.floor(rng() * 1000)}\n`
  const ops: Op[] = []
  const now = new Set(present)
  for (const kind of kinds) {
    const here = [...now]
    if (kind === 'edit' || kind === 'delete' || kind === 'rename') {
      if (here.length === 0) continue
      const path = here[Math.floor(rng() * here.length)]!
      if (kind === 'edit') {
        ops.push({ kind, path, content: content() })
      } else if (kind === 'delete') {
        // Never near the refusal of a roll back that would delete nearly every file.
        if (here.length <= 2) {
          ops.push({ kind: 'edit', path, content: content() })
        } else {
          ops.push({ kind, path })
          now.delete(path)
        }
      } else {
        // A rename stays in its own folder, so no folder has to be made or removed for it.
        const inSub = path.includes('/')
        const targets = NAMES.filter((n) => n.includes('/') === inSub && !now.has(n) && n !== path)
        if (targets.length === 0) {
          ops.push({ kind: 'edit', path, content: content() })
        } else {
          const to = targets[Math.floor(rng() * targets.length)]!
          ops.push({ kind, path, to })
          now.delete(path)
          now.add(to)
        }
      }
    } else {
      const targets = NAMES.filter((n) => !now.has(n))
      if (targets.length === 0) continue
      const path = targets[Math.floor(rng() * targets.length)]!
      ops.push({ kind, path, content: content() })
      now.add(path)
    }
  }
  return ops
}

describe('a random walk against a plain copy', () => {
  it.each([1, 2, 3])('seed %i: every roll back and its undo match the copy', async (seed) => {
    const rng = random(seed)
    const ws = temp('regatta-random-ws-')
    const mirror = temp('regatta-random-mirror-')
    const base = temp('regatta-random-base-')
    mkdirSync(join(ws, 'sub'), { recursive: true })
    mkdirSync(join(mirror, 'sub'), { recursive: true })
    for (const name of INITIAL) {
      const content = `original ${name}\n`
      writeFileSync(join(ws, ...name.split('/')), content)
      writeFileSync(join(mirror, ...name.split('/')), content)
    }
    const c = new Checkpoints({ baseDir: () => base, emitChanged: () => {}, log: () => {}, retryDelayMs: 1 })

    for (let round = 1; round <= 3; round++) {
      const before = copyOf(mirror)
      await c.stepStart('s', 'fake', ws, `round ${round}`)
      for (const op of opsOf(rng, [...filesOf(mirror).keys()])) {
        applyOp(ws, op)
        applyOp(mirror, op)
      }
      await c.stepEnd('s')
      const step = c.list('s').find((s) => s.label === `round ${round}`)
      expect(step).toBeTruthy()

      // Roll back: the folder must be what the copy was when the step began.
      const rolledBack = await c.rollback(step!.id)
      expect(rolledBack.refused).toBeUndefined()
      expect(rolledBack.verified).toBe(true)
      expect(filesOf(ws)).toEqual(filesOf(before))

      // Undo the roll back: the folder must be what the copy is now.
      const redone = await c.redo(step!.id)
      expect(redone.refused).toBeUndefined()
      expect(redone.verified).toBe(true)
      expect(filesOf(ws)).toEqual(filesOf(mirror))
    }
  })
})
