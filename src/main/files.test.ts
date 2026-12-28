import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { chmodSync, linkSync, lstatSync, mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { listDir, readFile, writeFile } from './files'

let root = ''
let outside = ''

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'rg-files-'))
  outside = mkdtempSync(join(tmpdir(), 'rg-files-out-'))

  writeFileSync(join(root, 'README.md'), '# Regatta\n')
  writeFileSync(join(root, 'notes.txt'), 'hello')
  writeFileSync(join(root, 'apple.txt'), 'a')
  writeFileSync(join(root, '.DS_Store'), 'finder')
  writeFileSync(join(root, 'blob.bin'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x00, 0x1a, 0x0a]))
  writeFileSync(join(root, 'huge.log'), Buffer.alloc(2 * 1024 * 1024 + 1, 0x61))
  mkdirSync(join(root, 'node_modules', 'left-pad'), { recursive: true })
  writeFileSync(join(root, 'node_modules', 'left-pad', 'index.js'), '')
  mkdirSync(join(root, '.git'), { recursive: true })
  writeFileSync(join(root, '.git', 'HEAD'), 'ref')
  mkdirSync(join(root, 'src'), { recursive: true })
  writeFileSync(join(root, 'src', 'index.ts'), 'export {}\n')
  mkdirSync(join(root, 'docs'), { recursive: true })
  writeFileSync(join(root, 'docs', 'guide.md'), '# Guide\n')

  writeFileSync(join(outside, 'secret.txt'), 'not yours')
  symlinkSync(outside, join(root, 'escape'), 'dir')
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
  rmSync(outside, { recursive: true, force: true })
})

describe('listDir', () => {
  it('puts folders first, sorts each group without regard to case and skips heavy folders', async () => {
    const entries = await listDir(root, '')
    expect(entries.map((e) => `${e.kind}:${e.name}`)).toEqual([
      'dir:docs',
      'dir:escape',
      'dir:src',
      'file:apple.txt',
      'file:blob.bin',
      'file:huge.log',
      'file:notes.txt',
      'file:README.md'
    ])
    expect(entries.map((e) => e.path)).toEqual([
      'docs',
      'escape',
      'src',
      'apple.txt',
      'blob.bin',
      'huge.log',
      'notes.txt',
      'README.md'
    ])
    expect(entries.find((e) => e.name === 'notes.txt')?.size).toBe(5)
    expect(entries.find((e) => e.name === 'docs')?.size).toBeNull()
  })

  it('lists a folder inside the project', async () => {
    const entries = await listDir(root, 'docs')
    expect(entries).toEqual([{ name: 'guide.md', path: 'docs/guide.md', kind: 'file', size: 8 }])
  })
})

describe('paths that leave the project', () => {
  it('rejects a relative path that climbs out', async () => {
    await expect(listDir(root, '../')).rejects.toThrow('That path is outside the project')
    await expect(readFile(root, '../secret.txt')).rejects.toThrow('That path is outside the project')
    await expect(writeFile(root, '../escape.txt', 'no', root)).rejects.toThrow('That path is outside the project')
  })

  it('rejects an absolute path outside the root', async () => {
    await expect(readFile(root, join(outside, 'secret.txt'))).rejects.toThrow('That path is outside the project')
    await expect(writeFile(root, join(outside, 'secret.txt'), 'no', root)).rejects.toThrow('That path is outside the project')
    await expect(listDir(root, outside)).rejects.toThrow('That path is outside the project')
  })

  it('rejects a symlink that points at a folder outside the root', async () => {
    await expect(listDir(root, 'escape')).rejects.toThrow('That path is outside the project')
    await expect(readFile(root, 'escape/secret.txt')).rejects.toThrow('That path is outside the project')
    await expect(writeFile(root, 'escape/secret.txt', 'no', root)).rejects.toThrow('That path is outside the project')
  })
})

describe('writeFile through a broken link', () => {
  it('makes no file outside the root', async () => {
    symlinkSync(join(outside, 'made.txt'), join(root, 'broken-link.txt'))
    try {
      await expect(writeFile(root, 'broken-link.txt', 'no', root)).rejects.toThrow('That file is a link to a file that does not exist')
      expect(readdirSync(outside)).toEqual(['secret.txt'])
    } finally {
      rmSync(join(root, 'broken-link.txt'))
      rmSync(join(outside, 'made.txt'), { force: true })
    }
  })

  it('makes the missing file when the target stays inside the root', async () => {
    symlinkSync('missing-in.txt', join(root, 'link-in.txt'))
    try {
      await expect(writeFile(root, 'link-in.txt', 'new', root)).resolves.toBe('saved')
      expect(lstatSync(join(root, 'link-in.txt')).isSymbolicLink()).toBe(true)
      expect(readFileSync(join(root, 'missing-in.txt'), 'utf8')).toBe('new')
    } finally {
      rmSync(join(root, 'link-in.txt'), { force: true })
      rmSync(join(root, 'missing-in.txt'), { force: true })
    }
  })
})

describe('readFile', () => {
  it('returns text', async () => {
    const file = await readFile(root, 'src/index.ts')
    expect(file.content).toBe('export {}\n')
    expect(file.size).toBe(10)
    expect(file.binary).toBe(false)
    expect(file.tooLarge).toBe(false)
    expect(file.path).toBe('src/index.ts')
  })

  it('calls a file with a NUL byte near the start binary', async () => {
    const file = await readFile(root, 'blob.bin')
    expect(file.binary).toBe(true)
    expect(file.tooLarge).toBe(false)
    expect(file.content).toBe('')
  })

  it('refuses a file over 2 MB', async () => {
    const file = await readFile(root, 'huge.log')
    expect(file.tooLarge).toBe(true)
    expect(file.binary).toBe(false)
    expect(file.content).toBe('')
    expect(file.size).toBeGreaterThan(2 * 1024 * 1024)
  })
})

describe('writeFile', () => {
  it('round trips a new file and an existing one', async () => {
    await writeFile(root, 'notes.txt', 'hello world', root)
    expect((await readFile(root, 'notes.txt')).content).toBe('hello world')

    await writeFile(root, 'src/added.ts', 'export const a = 1\n', root)
    expect((await readFile(root, 'src/added.ts')).content).toBe('export const a = 1\n')
  })

  it('keeps hard links and the inode when saving', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'rg-files-links-'))
    try {
      const target = join(dir, 'target.txt')
      const other = join(dir, 'other.txt')
      writeFileSync(target, 'old')
      linkSync(target, other)
      const before = statSync(target)
      await writeFile(dir, 'target.txt', 'new', dir)
      const after = statSync(target)
      expect(readFileSync(other, 'utf8')).toBe('new')
      expect(after.ino).toBe(before.ino)
      expect(after.nlink).toBe(2)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('saves a writable file in a folder where no file can be made', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'rg-files-closed-folder-'))
    try {
      writeFileSync(join(dir, 'notes.txt'), 'old')
      chmodSync(join(dir, 'notes.txt'), 0o644)
      chmodSync(dir, 0o555)
      await expect(writeFile(dir, 'notes.txt', 'new', dir)).resolves.toBe('saved')
      expect(readFileSync(join(dir, 'notes.txt'), 'utf8')).toBe('new')
    } finally {
      chmodSync(dir, 0o755)
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('writes the new text completely and leaves no temporary file', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'rg-files-save-'))
    const file = join(dir, 'notes.txt')
    writeFileSync(file, 'the old text')
    try {
      await writeFile(dir, 'notes.txt', 'new', dir)
      expect(readFileSync(file, 'utf8')).toBe('new')
      expect(readdirSync(dir)).toEqual(['notes.txt'])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('does not replace a file that is read only', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'rg-files-readonly-'))
    try {
      writeFileSync(join(dir, 'locked.txt'), 'keep')
      chmodSync(join(dir, 'locked.txt'), 0o444)
      await expect(writeFile(dir, 'locked.txt', 'new', dir)).rejects.toThrow(/EACCES/)
      expect(readFileSync(join(dir, 'locked.txt'), 'utf8')).toBe('keep')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('refuses to save a file that was opened in another project', async () => {
    const other = mkdtempSync(join(tmpdir(), 'rg-files-other-'))
    try {
      writeFileSync(join(other, 'README.md'), '# Other\n')
      const opened = await readFile(root, 'README.md')
      await expect(writeFile(other, opened.path, 'edited in the first project', opened.root)).rejects.toThrow(/another project is open/)
      expect((await readFile(other, 'README.md')).content).toBe('# Other\n')
    } finally {
      rmSync(other, { recursive: true, force: true })
    }
  })

  it('needs the parent folder to exist already', async () => {
    await expect(writeFile(root, 'nowhere/file.txt', 'x', root)).rejects.toThrow()
  })

  it('refuses to save over a change made on disk since the file was opened', async () => {
    writeFileSync(join(root, 'shared.txt'), 'one\ntwo\n')
    const opened = await readFile(root, 'shared.txt')
    writeFileSync(join(root, 'shared.txt'), 'one\ntwo\nadded by an agent\n')
    const edited = 'one edited\ntwo\n'
    expect(await writeFile(root, 'shared.txt', edited, root, opened.content)).toBe('changed')
    expect(readFileSync(join(root, 'shared.txt'), 'utf8')).toBe('one\ntwo\nadded by an agent\n')

    // Saving anyway is the user's choice: without the opened text there is nothing to compare.
    expect(await writeFile(root, 'shared.txt', edited, root)).toBe('saved')
    expect(readFileSync(join(root, 'shared.txt'), 'utf8')).toBe(edited)
  })

  it('saves twice in a row, and saves a file that is already gone', async () => {
    writeFileSync(join(root, 'twice.txt'), 'a')
    expect(await writeFile(root, 'twice.txt', 'ab', root, 'a')).toBe('saved')
    expect(await writeFile(root, 'twice.txt', 'abc', root, 'ab')).toBe('saved')
    rmSync(join(root, 'twice.txt'))
    expect(await writeFile(root, 'twice.txt', 'abcd', root, 'abc')).toBe('saved')
    expect(readFileSync(join(root, 'twice.txt'), 'utf8')).toBe('abcd')
  })
})

describe('text that is not UTF-8', () => {
  it('is not opened for editing, because saving would replace the bytes it cannot read', async () => {
    const latin1 = Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x0a])
    writeFileSync(join(root, 'old.csv'), latin1)
    const opened = await readFile(root, 'old.csv')
    expect(opened.binary).toBe(true)
    expect(opened.content).toBe('')
    await expect(writeFile(root, 'old.csv', 'caf\uFFFD\nnew line\n', root, opened.content)).resolves.toBe('changed')
    expect(readFileSync(join(root, 'old.csv')).equals(latin1)).toBe(true)
  })

  it('keeps a byte order mark and accented UTF-8 text as they are', async () => {
    const bytes = Buffer.from('\uFEFFcafé\n', 'utf8')
    writeFileSync(join(root, 'bom.txt'), bytes)
    const opened = await readFile(root, 'bom.txt')
    expect(opened.binary).toBe(false)
    await writeFile(root, 'bom.txt', opened.content, root, opened.content)
    expect(readFileSync(join(root, 'bom.txt')).equals(bytes)).toBe(true)
  })
})
