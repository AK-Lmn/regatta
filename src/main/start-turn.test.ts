import { spawn } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { inTurn } from './start-turn'

const dirs: string[] = []
function makeDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'regatta-start-'))
  dirs.push(dir)
  return dir
}
afterEach(() => {
  for (const dir of dirs.splice(0)) {
    chmodSync(dir, 0o755)
    rmSync(dir, { recursive: true, force: true })
  }
})

/** How long `run` took, in milliseconds. */
function timeOf(run: () => void): number {
  const from = performance.now()
  run()
  return performance.now() - from
}

describe.skipIf(process.platform !== 'darwin')('inTurn', () => {
  it('returns what was asked, also in a folder that is not there yet', () => {
    const dir = join(makeDir(), 'new', 'Regatta')
    expect(inTurn(dir, () => 'yes')).toBe('yes')
    expect(readdirSync(dir)).toEqual(['regatta-start.lock'])
  })

  it('lets a start wait while another one asks, and asks anyway in the end', () => {
    const dir = makeDir()
    let asked = false
    const waited = inTurn(dir, () => timeOf(() => inTurn(dir, () => (asked = true), 300)))
    expect(asked).toBe(true)
    expect(waited).toBeGreaterThanOrEqual(300)
  })

  it('does not wait for a start with other app data, or for one that is done or failed', () => {
    const [dir, other] = [makeDir(), makeDir()]
    expect(() =>
      inTurn(dir, () => {
        throw new Error('no')
      })
    ).toThrow('no')
    expect(timeOf(() => inTurn(other, () => inTurn(dir, () => null, 60_000), 60_000))).toBeLessThan(30_000)
  })

  it('goes on when the start before it is killed', async () => {
    const dir = makeDir()
    // Holds the lock the way inTurn does and never lets go.
    const hold = `require('node:fs').openSync(process.argv[1], 0x20 | ${0x200}, 0o600); console.log('locked'); setInterval(() => {}, 1000)`
    const child = spawn(process.execPath, ['-e', hold, join(dir, 'regatta-start.lock')], { stdio: ['ignore', 'pipe', 'inherit'] })
    try {
      await new Promise((resolve) => child.stdout.once('data', resolve))
      expect(timeOf(() => inTurn(dir, () => null, 200))).toBeGreaterThanOrEqual(200)
      const ended = new Promise((resolve) => child.once('exit', resolve))
      child.kill('SIGKILL')
      await ended
      expect(timeOf(() => inTurn(dir, () => null, 60_000))).toBeLessThan(30_000)
    } finally {
      child.kill('SIGKILL')
    }
  }, 90_000)

  it('asks at once where no file can be made', () => {
    const dir = join(makeDir(), 'read-only')
    mkdirSync(dir, { mode: 0o555 })
    expect(timeOf(() => expect(inTurn(dir, () => 'yes', 60_000)).toBe('yes'))).toBeLessThan(30_000)
    chmodSync(dir, 0o755)
    expect(existsSync(join(dir, 'regatta-start.lock'))).toBe(process.getuid?.() === 0)
  })
})
