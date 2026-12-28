// A Find in all files starts rg or git. They are stopped when the app quits, so none of them goes on and keeps the
// folder busy.

import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it, vi } from 'vitest'
import { runSearch, stopRunningSearches } from './search'

const root = mkdtempSync(join(tmpdir(), 'regatta-search-exit-'))

afterAll(() => {
  stopRunningSearches()
  rmSync(root, { recursive: true, force: true })
})

/** Whether a process is still there. */
function alive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

describe.skipIf(process.platform === 'win32')('stopRunningSearches', () => {
  it('stops a search tool that is still running', async () => {
    // An rg that writes down its process number and then takes a minute.
    const pidFile = join(root, 'pid')
    const rg = join(root, 'rg')
    writeFileSync(rg, `#!/bin/sh\necho $$ > '${pidFile}'\nexec /bin/sleep 60\n`)
    chmodSync(rg, 0o755)

    const search = runSearch(root, { text: 'needle', regex: false, caseSensitive: true }, { PATH: root }).catch(() => 'stopped')
    const pid = await vi.waitFor(() => {
      const number = existsSync(pidFile) ? Number(readFileSync(pidFile, 'utf8')) : 0
      expect(number).toBeGreaterThan(0)
      return number
    }, 5000)
    expect(alive(pid)).toBe(true)

    stopRunningSearches()
    await search
    expect(alive(pid)).toBe(false)
  })

  it('has nothing to do when no search is running', () => {
    expect(() => stopRunningSearches()).not.toThrow()
  })
})
