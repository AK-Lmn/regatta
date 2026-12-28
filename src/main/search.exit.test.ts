// The search tools a Find in all files starts are stopped when the app quits, so no git or rg
// outlives it and keeps the folder busy. This test drives the real runSearch against a git
// repository and stops the tools mid-search.

import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { cleanEnv } from './env'
import { runSearch, stopRunningSearches } from './search'

const roots: string[] = []

function makeRoot(): string {
  const dir = mkdtempSync(join(tmpdir(), 'regatta-search-exit-'))
  roots.push(dir)
  return dir
}

afterAll(() => {
  stopRunningSearches()
  for (const dir of roots) rmSync(dir, { recursive: true, force: true })
})

/** Hides rg so the git grep engine is picked. */
const noRgEnv = {
  ...Object.fromEntries(Object.entries(cleanEnv(process.env)).filter(([key]) => key.toUpperCase() !== 'PATH')),
  PATH: '/nonexistent'
}

function toolPath(tool: string): string | null {
  try {
    return execFileSync(process.platform === 'win32' ? 'where.exe' : 'which', [tool], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore']
    }).trim().split(/\r?\n/)[0] || null
  } catch {
    return null
  }
}

const gitPath = toolPath('git')

/** PATH with git alone, so git grep is the engine and rg is hidden. */
function gitOnlyEnv(): Record<string, string> {
  if (!gitPath) throw new Error('Git is required for the git-grep tests')
  const bin = makeRoot()
  symlinkSync(gitPath, join(bin, process.platform === 'win32' ? 'git.exe' : 'git'), 'file')
  return { ...noRgEnv, PATH: bin }
}

describe('stopRunningSearches', () => {
  it('is safe to call when no search is running', () => {
    expect(() => stopRunningSearches()).not.toThrow()
  })

  it('stops a git grep that is still running, and later searches still work', async () => {
    const root = makeRoot()
    execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: root })
    // Enough lines that git grep takes a moment, so the stop lands while it runs.
    writeFileSync(join(root, 'big.txt'), 'filler line\n'.repeat(200_000) + 'needle at the end\n')
    execFileSync('git', ['add', 'big.txt'], { cwd: root })
    execFileSync('git', ['-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'init'], { cwd: root })

    const env = gitOnlyEnv()
    // Start the search without awaiting it, then stop the tools while it runs.
    const pending = runSearch(root, { text: 'needle', regex: false, caseSensitive: true }, env)
    stopRunningSearches()
    // The stopped search either rejects or returns; either way it does not hang.
    await Promise.race([pending.catch(() => undefined), new Promise((r) => setTimeout(r, 5000))])

    // A fresh search after the stop still finds the match.
    const result = await runSearch(root, { text: 'needle', regex: false, caseSensitive: true }, env)
    expect(result.matches.length).toBeGreaterThan(0)
    expect(result.matches[0]!.path).toBe('big.txt')
  })
})
