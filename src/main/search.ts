// Backend for the Find panel.

import { execFile, type ChildProcess } from 'node:child_process'
import { accessSync, constants, existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { withoutRepoRouting } from './env'
import type { SearchMatch, SearchQuery, SearchResult } from '../shared/types'

const TIMEOUT_MS = 10_000
const MAX_COLUMNS = 300
const MAX_FILE_BYTES = 1024 * 1024
const DEFAULT_LIMIT = 500
/** How long a search without a search tool works before everything else gets a turn. */
const SLICE_MS = 10
const SKIP_DIRS = new Set(['.git', 'node_modules'])

/** Search tools still running. A tool that outlives the app keeps the folder busy, so they are stopped at exit. */
const running = new Set<ChildProcess>()

/** Stops every search tool still running. Called when the app quits, so no git or rg outlives it. */
export function stopRunningSearches(): void {
  for (const child of running) {
    try {
      child.kill('SIGKILL')
    } catch {
      // The process is already gone.
    }
  }
  running.clear()
}

process.on('exit', stopRunningSearches)

type RgRecord = {
  type?: string
  data?: {
    path?: { text?: string }
    lines?: { text?: string }
    line_number?: number
    submatches?: { match?: { text?: string }; start?: number }[]
  }
}

interface ToolError extends Error {
  code?: number | string
  stdout?: string
}

/**
 * Runs a search tool without a shell and reads the matches out of what it prints. The tool is stopped as soon as there
 * are more than `limit`: a common word in a big project prints far more than anyone gets to see. Exit code 1 means "no
 * matches", not an error.
 */
function runTool(cmd: string, args: string[], root: string, env: Record<string, string>, limit: number, read: (out: string) => SearchMatch[]): Promise<SearchMatch[]> {
  return new Promise((resolve, reject) => {
    const child = execFile(
      cmd,
      args,
      { cwd: root, env, timeout: TIMEOUT_MS, maxBuffer: 32 * 1024 * 1024 },
      (err, stdout) => {
        running.delete(child)
        if (enough) return resolve(enough)
        if (err && (err as ToolError).code !== 1) return reject(err)
        resolve(read(stdout))
      }
    )
    running.add(child)
    let enough: SearchMatch[] | null = null
    let out = ''
    let lines = 0
    let lookAt = limit
    child.stdout?.on('data', (chunk: string) => {
      if (enough) return
      out += chunk
      lines += chunk.split('\n').length - 1
      if (lines <= lookAt) return
      // Not every line is a match, so what is there is read again each time as many lines more have come.
      const matches = read(out)
      if (matches.length > limit) {
        enough = matches
        child.kill()
      }
      lookAt = lines * 2
    })
  })
}

/** Absolute path of the rg binary when it is on env.PATH, otherwise null. */
function findRg(env: Record<string, string>): string | null {
  for (const dir of (env['PATH'] ?? '').split(process.platform === 'win32' ? ';' : ':')) {
    if (!dir) continue
    for (const name of process.platform === 'win32' ? ['rg.exe'] : ['rg']) {
      const candidate = join(dir, name)
      try {
        accessSync(candidate, constants.X_OK)
        return candidate
      } catch {
        // keep looking
      }
    }
  }
  return null
}

function isGitRepo(root: string): boolean {
  return existsSync(join(root, '.git'))
}

function posix(path: string): string {
  return path.split(sep).join('/').replace(/^\.\//, '')
}

/** Converts a tool's zero-based UTF-8 byte offset to a one-based JavaScript string column. */
function characterColumn(line: string, byteOffset: number): number {
  if (!Number.isFinite(byteOffset) || byteOffset <= 0) return 1
  return Buffer.from(line, 'utf8').subarray(0, byteOffset).toString('utf8').length + 1
}

/** Keeps the match in the displayed window instead of always keeping the line prefix. */
function clipLine(line: string, column: number): string {
  if (line.length <= MAX_COLUMNS) return line
  const start = Math.max(0, Math.min(column - 1 - Math.floor(MAX_COLUMNS / 2), line.length - MAX_COLUMNS))
  return line.slice(start, start + MAX_COLUMNS)
}

async function searchRg(rg: string, root: string, query: SearchQuery, env: Record<string, string>): Promise<SearchResult> {
  const limit = query.limit ?? DEFAULT_LIMIT
  const args = ['--json', '--max-columns', String(MAX_COLUMNS), '--glob', '!node_modules', '--glob', '!.git']
  if (!query.regex) args.push('--fixed-strings')
  if (!query.caseSensitive) args.push('--ignore-case')
  args.push('--', query.text, '.')
  const matches = await runTool(rg, args, root, env, limit, parseRgOutput)
  return { matches: matches.slice(0, limit), truncated: matches.length > limit, engine: 'rg' }
}

function parseRgOutput(out: string): SearchMatch[] {
  const matches: SearchMatch[] = []
  for (const line of out.split('\n')) {
    if (!line.trim()) continue
    let record: RgRecord
    try {
      record = JSON.parse(line) as RgRecord
    } catch {
      continue
    }
    if (record.type !== 'match' || !record.data) continue
    const data = record.data
    const sub = data.submatches?.[0]
    const lineText = (data.lines?.text ?? '').replace(/[\r\n]+$/, '')
    const column = characterColumn(lineText, Number(sub?.start ?? 0))
    const text = clipLine(lineText, column)
    matches.push({ path: posix(data.path?.text ?? ''), line: Number(data.line_number ?? 0), column, text })
  }
  return matches
}

async function searchGitGrep(root: string, query: SearchQuery, env: Record<string, string>): Promise<SearchResult> {
  const limit = query.limit ?? DEFAULT_LIMIT
  // NUL after the path, line and column: names come as they are, and text that looks like a position stays text.
  const args = ['grep', '-z', '-n', '--column', '--no-color', '-I', '--untracked', '--exclude-standard']
  args.push(query.regex ? '-P' : '-F')
  if (!query.caseSensitive) args.push('-i')
  args.push('-e', query.text, '--', ':(exclude,glob)**/node_modules/**')
  const matches = await runTool('git', args, root, withoutRepoRouting(env), limit, parseGitGrepOutput)
  return { matches: matches.slice(0, limit), truncated: matches.length > limit, engine: 'git-grep' }
}

/**
 * Reads git grep's fields in order. The path ends at NUL, so even a newline inside it is only text.
 * A match is one line of the file, so the newline after its text is the end of the record.
 */
function parseGitGrepOutput(out: string): SearchMatch[] {
  const matches: SearchMatch[] = []
  let at = 0
  while (at < out.length) {
    const pathEnd = out.indexOf('\0', at)
    if (pathEnd < 0) break
    const lineEnd = out.indexOf('\0', pathEnd + 1)
    if (lineEnd < 0) break
    const columnEnd = out.indexOf('\0', lineEnd + 1)
    if (columnEnd < 0) break
    const textEnd = out.indexOf('\n', columnEnd + 1)
    const end = textEnd < 0 ? out.length : textEnd
    const lineText = out.slice(columnEnd + 1, end)
    const column = characterColumn(lineText, Number(out.slice(lineEnd + 1, columnEnd)) - 1)
    matches.push({
      path: posix(out.slice(at, pathEnd)),
      line: Number(out.slice(pathEnd + 1, lineEnd)),
      column,
      text: clipLine(lineText, column)
    })
    at = end + 1
  }
  return matches
}

/** Column of the first match of query in line, or null when the line does not match. */
function firstMatchColumn(line: string, query: SearchQuery, re: RegExp | null): number | null {
  if (re) {
    const m = re.exec(line)
    return m ? m.index + 1 : null
  }
  const hay = query.caseSensitive ? line : line.toLowerCase()
  const needle = query.caseSensitive ? query.text : query.text.toLowerCase()
  const at = hay.indexOf(needle)
  return at >= 0 ? at + 1 : null
}

function isTextFile(full: string): boolean {
  let size: number
  try {
    size = statSync(full).size
  } catch {
    return false
  }
  if (size > MAX_FILE_BYTES) return false
  let head: Buffer
  try {
    head = readFileSync(full).subarray(0, 8192)
  } catch {
    return false
  }
  return !head.includes(0)
}

/** The files under `root`, folder by folder in the order of their names. */
function* walk(root: string): Generator<string> {
  let entries
  try {
    entries = readdirSync(root, { withFileTypes: true })
  } catch {
    return
  }
  entries.sort((a, b) => a.name.localeCompare(b.name))
  for (const entry of entries) {
    if (SKIP_DIRS.has(entry.name) || entry.isSymbolicLink()) continue
    const full = join(root, entry.name)
    if (entry.isDirectory()) yield* walk(full)
    else if (entry.isFile()) yield full
  }
}

async function searchNode(root: string, query: SearchQuery): Promise<SearchResult> {
  const limit = query.limit ?? DEFAULT_LIMIT
  const matches: SearchMatch[] = []
  // Compile before walking so a bad pattern reaches Find even in an empty folder.
  const re = query.regex ? new RegExp(query.text, query.caseSensitive ? '' : 'i') : null
  let pauseAt = performance.now() + SLICE_MS
  for (const full of walk(root)) {
    // The panes and the window share this process, so they get their turn in between.
    if (performance.now() >= pauseAt) {
      await new Promise((resolve) => setImmediate(resolve))
      pauseAt = performance.now() + SLICE_MS
    }
    if (!isTextFile(full)) continue
    let text: string
    try {
      text = readFileSync(full, 'utf8')
    } catch {
      continue
    }
    const path = posix(relative(root, full))
    const lines = text.split(/\r?\n/)
    // A final newline ends the last line; what follows it is not another one.
    if (lines[lines.length - 1] === '') lines.pop()
    for (let i = 0; i < lines.length; i++) {
      const lineText = lines[i] ?? ''
      const column = firstMatchColumn(lineText, query, re)
      if (column == null) continue
      matches.push({ path, line: i + 1, column, text: clipLine(lineText, column) })
      if (matches.length > limit) return { matches: matches.slice(0, limit), truncated: true, engine: 'node' }
    }
  }
  return { matches, truncated: false, engine: 'node' }
}

/** Searches every text file under `root`. */
export async function runSearch(root: string, query: SearchQuery, env: Record<string, string>): Promise<SearchResult> {
  const rg = findRg(env)
  const useGit = rg == null && isGitRepo(root)
  const engine: SearchResult['engine'] = rg ? 'rg' : useGit ? 'git-grep' : 'node'
  if (!query.text) return { matches: [], truncated: false, engine }
  if (rg) return searchRg(rg, root, query, env)
  if (useGit) {
    try {
      return await searchGitGrep(root, query, env)
    } catch (err) {
      // No git, or a git built without Perl patterns.
      if ((err as NodeJS.ErrnoException).code === 'ENOENT' || /Perl-compatible/.test(String(err))) return searchNode(root, query)
      throw err
    }
  }
  return searchNode(root, query)
}
