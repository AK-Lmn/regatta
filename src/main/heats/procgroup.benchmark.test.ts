// Opt-in measurement for the complete process inventory. The proof workflows set REGATTA_PROCESS_BENCHMARK=1.

import { spawn } from 'node:child_process'
import type { ChildProcess } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { performance } from 'node:perf_hooks'
import { afterAll, describe, expect, it } from 'vitest'
import { processesInside } from './procgroup'

const children: ChildProcess[] = []
const dirs: string[] = []

afterAll(() => {
  for (const child of children) {
    try {
      child.kill('SIGKILL')
    } catch {
      // Already gone.
    }
  }
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true })
})

describe.skipIf(process.platform === 'win32' || process.env['REGATTA_PROCESS_BENCHMARK'] !== '1')('process inventory measurement', () => {
  it('measures one complete check with 500 live processes outside the lane', async () => {
    const lane = mkdtempSync(join(tmpdir(), 'regatta-benchmark-lane-'))
    const outside = mkdtempSync(join(tmpdir(), 'regatta-benchmark-outside-'))
    dirs.push(lane, outside)
    for (let i = 0; i < 500; i++) {
      const child = spawn('/bin/sleep', ['30'], { cwd: outside, stdio: 'ignore' })
      children.push(child)
    }
    await new Promise((resolve) => setTimeout(resolve, 500))
    const live = children.filter((child) => {
      try {
        process.kill(child.pid!, 0)
        return true
      } catch {
        return false
      }
    })
    expect(live.length).toBe(500)
    const started = performance.now()
    const found = await processesInside(lane)
    const durationMs = performance.now() - started
    console.log(`REGATTA_PROCESS_BENCHMARK ${JSON.stringify({ platform: process.platform, spawned: children.length, live: live.length, durationMs: Math.round(durationMs * 100) / 100, found: found.length })}`)
    expect(found.map((p) => p.pid)).not.toContain(process.pid)
  }, 120000)
})
