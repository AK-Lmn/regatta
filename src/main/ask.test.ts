import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawn, type ChildProcess } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { afterAll, describe, expect, it, vi } from 'vitest'
import { ask } from './ask'

vi.mock('node:child_process', async (load) => {
  const real = await load<typeof import('node:child_process')>()
  return { ...real, spawn: vi.fn(real.spawn) }
})

const dir = mkdtempSync(join(tmpdir(), 'regatta-ask-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))

const env = { PATH: '/usr/bin:/bin' }
const sh = (script: string, timeout = 20_000, enough?: (stdout: string) => boolean) => ask('/bin/sh', ['-c', script], { env, timeout, enough })
/** The process whose id is in the file, once it is there. */
async function pidIn(file: string): Promise<number> {
  for (let i = 0; i < 200 && !(existsSync(file) && readFileSync(file, 'utf8').endsWith('\n')); i++) await new Promise((done) => setTimeout(done, 25))
  return Number(readFileSync(file, 'utf8'))
}
function runs(pid: number): boolean {
  try {
    return process.kill(pid, 0)
  } catch {
    return false
  }
}

describe.skipIf(process.platform === 'win32')('ask', () => {
  it('returns the output and the exit code, or null for a program that does not start', async () => {
    expect(await sh('echo yes')).toEqual({ stdout: 'yes\n', code: 0 })
    expect(await sh('echo no; exit 3')).toEqual({ stdout: 'no\n', code: 3 })
    expect(await ask(join(dir, 'missing'), [], { env, timeout: 1000 })).toEqual({ stdout: '', code: null })
  })

  it('returns null when this process can open no more files', async () => {
    // What node returns then: no output to read, and an error a moment later.
    vi.mocked(spawn).mockImplementationOnce(() => {
      const child = new EventEmitter()
      process.nextTick(() => child.emit('error', new Error('spawn EMFILE')))
      return child as ChildProcess
    })
    expect(await sh('echo yes')).toEqual({ stdout: '', code: null })
  })

  it('kills a program that is late and ignores SIGTERM, with what it waits for', async () => {
    const file = join(dir, 'waited')
    const answer = sh(`trap "" TERM; echo begun; sleep 30 & echo $! > '${file}'; wait`, 1500)
    const pid = await pidIn(file)
    expect(runs(pid)).toBe(true)
    expect(await answer).toEqual({ stdout: 'begun\n', code: null })
    await expect.poll(() => runs(pid)).toBe(false)
  })

  it('does not wait for a job that was left behind, and leaves it running', async () => {
    const file = join(dir, 'left')
    const began = Date.now()
    expect(await sh(`echo done; sleep 30 & echo $! > '${file}'`)).toEqual({ stdout: 'done\n', code: 0 })
    expect(Date.now() - began).toBeLessThan(10_000)
    const pid = await pidIn(file)
    expect(runs(pid)).toBe(true)
    process.kill(pid)
  }, 30_000)

  it('does not wait for the end once it has heard enough', async () => {
    const began = Date.now()
    expect(await sh('echo done; sleep 15', 20_000, (out) => out.includes('done'))).toMatchObject({ stdout: 'done\n' })
    expect(Date.now() - began).toBeLessThan(10_000)
  }, 30_000)

  it('gives a program that asks something an empty answer', async () => {
    expect((await sh('read answer; echo "got $answer"')).stdout).toBe('got \n')
  })
})
