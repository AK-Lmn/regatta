// Unit tests for SkillStore: save, update, limits, remove, reload from disk, a broken
// file, importable discovery and import.

import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { SkillStore } from './skills'
import type { Skill } from '../shared/chat'

const cleanup: string[] = []

function temp(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  cleanup.push(dir)
  return dir
}

afterAll(() => {
  for (const dir of cleanup) rmSync(dir, { recursive: true, force: true })
})

interface Setup {
  store: SkillStore
  dataDir: string
  home: string
  emitted: Skill[][]
}

function setup(): Setup {
  const base = temp('regatta-skills-')
  const dataDir = join(base, 'data')
  const home = join(base, 'home')
  mkdirSync(dataDir, { recursive: true })
  const emitted: Skill[][] = []
  const store = new SkillStore({ dataDir, home, emit: (list) => emitted.push(list), now: () => 1700000000000 })
  return { store, dataDir, home, emitted }
}

function writeSkillFile(home: string, folder: string, content: string): string {
  const dir = join(home, '.claude', 'skills', folder)
  mkdirSync(dir, { recursive: true })
  const file = join(dir, 'SKILL.md')
  writeFileSync(file, content, 'utf8')
  return file
}

describe('save and update', () => {
  it('adds a skill with a new id, source regatta and one emit', () => {
    const { store, emitted } = setup()
    const list = store.save({ name: 'Release checklist', description: 'Steps before a release', instructions: 'Run the tests.' })
    expect(list).toHaveLength(1)
    expect(list[0]!.id).toHaveLength(8)
    expect(list[0]!.source).toBe('regatta')
    expect(list[0]!.createdAt).toBe(1700000000000)
    expect(emitted).toHaveLength(1)
    expect(emitted[0]).toHaveLength(1)
  })

  it('trims the name, description and instructions', () => {
    const { store } = setup()
    const list = store.save({ name: '  Release checklist  ', description: '  Steps  ', instructions: '  Run the tests.  ' })
    expect(list[0]!.name).toBe('Release checklist')
    expect(list[0]!.description).toBe('Steps')
    expect(list[0]!.instructions).toBe('Run the tests.')
  })

  it('updates by id, keeping source and createdAt', () => {
    const { store } = setup()
    const first = store.save({ name: 'Release checklist', description: 'Steps', instructions: 'Run the tests.' })
    const id = first[0]!.id
    const updated = store.save({ id, name: 'Release checklist v2', description: 'More steps', instructions: 'Run the tests twice.' })
    expect(updated).toHaveLength(1)
    expect(updated[0]!.id).toBe(id)
    expect(updated[0]!.name).toBe('Release checklist v2')
    expect(updated[0]!.source).toBe('regatta')
    expect(updated[0]!.createdAt).toBe(first[0]!.createdAt)
    expect(updated[0]!.updatedAt).toBe(1700000000000)
  })

  it('refuses an update to an unknown id', () => {
    const { store } = setup()
    expect(() => store.save({ id: 'nope1234', name: 'A', description: '', instructions: 'x' })).toThrow(
      'That skill no longer exists.'
    )
  })
})

describe('validation', () => {
  it('rejects a missing or too long name', () => {
    const { store } = setup()
    expect(() => store.save({ name: '   ', description: '', instructions: 'x' })).toThrow('Name is required.')
    expect(() => store.save({ name: 'x'.repeat(61), description: '', instructions: 'x' })).toThrow(
      'Name must be 60 characters or fewer.'
    )
  })

  it('rejects a too long description', () => {
    const { store } = setup()
    expect(() => store.save({ name: 'A', description: 'x'.repeat(141), instructions: 'x' })).toThrow(
      'Description must be 140 characters or fewer.'
    )
  })

  it('rejects missing or too long instructions', () => {
    const { store } = setup()
    expect(() => store.save({ name: 'A', description: '', instructions: '  ' })).toThrow('Instructions are required.')
    expect(() => store.save({ name: 'A', description: '', instructions: 'x'.repeat(20_001) })).toThrow(
      'Instructions must be 20,000 characters or fewer.'
    )
  })

  it('rejects a duplicate name, ignoring case', () => {
    const { store } = setup()
    store.save({ name: 'Release checklist', description: '', instructions: 'one' })
    expect(() => store.save({ name: 'release checklist', description: '', instructions: 'two' })).toThrow(
      'That name is already used by another skill.'
    )
  })
})

describe('remove and disk', () => {
  it('removes the skill, writes the file and emits the full list', () => {
    const { store, dataDir, emitted } = setup()
    const list = store.save({ name: 'Release checklist', description: '', instructions: 'Run the tests.' })
    const after = store.remove(list[0]!.id)
    expect(after).toEqual([])
    expect(emitted[emitted.length - 1]).toEqual([])
    expect(readFileSync(join(dataDir, 'skills.json'), 'utf8')).toBe('[]')
    expect(readdirSync(dataDir)).toEqual(['skills.json'])
  })

  it('reloads skills from disk in a new store', () => {
    const { store, dataDir, home } = setup()
    store.save({ name: 'Release checklist', description: 'Steps', instructions: 'Run the tests.' })
    const again = new SkillStore({ dataDir, home, emit: () => undefined })
    expect(again.list()).toHaveLength(1)
    expect(again.list()[0]!.name).toBe('Release checklist')
  })

  it('treats a broken file as no skills', () => {
    const { dataDir, home } = setup()
    writeFileSync(join(dataDir, 'skills.json'), 'not json at all', 'utf8')
    const store = new SkillStore({ dataDir, home, emit: () => undefined })
    expect(store.list()).toEqual([])
  })
})

describe('importable', () => {
  it('finds skill folders and reads quoted front matter', async () => {
    const { store, home } = setup()
    writeSkillFile(home, 'alpha-skill', '---\nname: "Alpha helper"\ndescription: "Does alpha things"\n---\nBody of alpha.\n')
    writeSkillFile(home, 'beta-skill', '---\nname: Beta helper\ndescription: Does beta things\n---\nBody of beta.\n')
    const found = await store.importable()
    expect(found.map((s) => s.name)).toEqual(['Alpha helper', 'Beta helper'])
    expect(found[0]!.description).toBe('Does alpha things')
    expect(found[1]!.description).toBe('Does beta things')
    expect(found[0]!.path).toBe(join(home, '.claude', 'skills', 'alpha-skill', 'SKILL.md'))
  })

  it('strips plain front matter comments and preserves quoted hashes', async () => {
    const { store, home } = setup()
    writeSkillFile(home, 'plain', '---\nname: Helper   # displayed name\ndescription: Keep#tag\t# comment\n---\nBody.\n')
    writeSkillFile(home, 'quoted', '---\nname: "Keep # this"\ndescription: \'Keep # that\'\n---\nBody.\n')
    writeSkillFile(home, 'literal', '---\nname: Literal\ndescription: |\n  Keep # block text\n---\nBody.\n')
    writeSkillFile(home, 'empty', '---\nname: Empty\ndescription: # comment only\n---\nBody.\n')
    const found = await store.importable()
    expect(Object.fromEntries(found.map(({ name, description }) => [name, description]))).toEqual({
      Helper: 'Keep#tag',
      'Keep # this': 'Keep # that',
      Literal: 'Keep # block text',
      Empty: '',
    })
  })

  it('reads folded, literal and single-line front matter descriptions', async () => {
    const { store, home } = setup()
    writeSkillFile(
      home,
      'folded',
      '---\nname: Folded\ndescription: >\n  Reads a change\n  and lists what is wrong.\n---\nBody.\n'
    )
    writeSkillFile(
      home,
      'literal',
      '---\nname: Literal\ndescription: |\n  Reads a change\n  and lists what is wrong.\n---\nBody.\n'
    )
    writeSkillFile(
      home,
      'single',
      '---\nname: Single\ndescription: Reads a change.\n---\nBody.\n'
    )
    const found = await store.importable()
    const byName = Object.fromEntries(found.map((s) => [s.name, s.description]))
    expect(byName['Folded']).toBe('Reads a change and lists what is wrong.')
    expect(byName['Literal']).toBe('Reads a change\nand lists what is wrong.')
    expect(byName['Single']).toBe('Reads a change.')
  })

  it('folds indented plain front matter with an inline start or an empty first line', async () => {
    const { store, home } = setup()
    const file = writeSkillFile(
      home,
      'folded-plain',
      '---\nname: Release\n  helper\ndescription:\n  Reads a change\n  and checks links.\n\n  Writes the notes.\nmetadata:\n  author: someone\n---\nBody.\n'
    )
    const found = await store.importable()
    expect(found[0]).toMatchObject({
      name: 'Release helper',
      description: 'Reads a change and checks links.\nWrites the notes.'
    })
    const imported = await store.import(file)
    expect(imported[0]).toMatchObject({
      name: 'Release helper',
      description: 'Reads a change and checks links.\nWrites the notes.',
      instructions: 'Body.'
    })
  })

  it('strips comments from continued plain values without adding paragraph breaks', async () => {
    const { store, home } = setup()
    writeSkillFile(
      home,
      'comments',
      '---\nname: Example\ndescription: Reads a change # opening comment\n  and checks C# links # continuation comment\n  # comment-only line\n  before writing.\n\n  Then summarizes.\n---\nBody.\n'
    )
    const found = await store.importable()
    expect(found[0]?.description).toBe('Reads a change and checks C# links before writing.\nThen summarizes.')
  })

  it('keeps nested mappings and sequences out of empty plain front matter values', async () => {
    const { store, home } = setup()
    writeSkillFile(
      home,
      'nested',
      '---\nname:\n  - ignored\ndescription:\n  text: ignored\n---\nBody.\n'
    )
    const found = await store.importable()
    expect(found[0]).toMatchObject({ name: 'nested', description: '' })
  })

  it('decodes escaped quotes in single and double quoted front matter', async () => {
    const { store, home } = setup()
    const file = writeSkillFile(
      home,
      'quoted',
      '---\nname: \'It\'\'s helpful\'\ndescription: "First line\\nSecond \\"quoted\\" line"\n---\nBody.\n'
    )
    const found = await store.importable()
    expect(found).toHaveLength(1)
    expect(found[0]!.name).toBe("It's helpful")
    expect(found[0]!.description).toBe('First line\nSecond "quoted" line')
    const imported = await store.import(file)
    expect(imported[0]!.name).toBe("It's helpful")
    expect(imported[0]!.description).toBe('First line\nSecond "quoted" line')
  })

  it('keeps an indented divider inside a block scalar in the front matter', async () => {
    const { store, home } = setup()
    writeSkillFile(home, 'blocked', '---\nname: Blocked\ndescription: |\n  first\n  ---\n  last\n---\nBody.\n')
    const found = await store.importable()
    expect(found).toHaveLength(1)
    expect(found[0]!.description).toBe('first\n---\nlast')
  })

  it('falls back to the folder name when there is no front matter', async () => {
    const { store, home } = setup()
    writeSkillFile(home, 'plain', 'Just a body, no front matter.\n')
    const found = await store.importable()
    expect(found).toHaveLength(1)
    expect(found[0]!.name).toBe('plain')
    expect(found[0]!.description).toBe('')
  })

  it('skips a broken symlink, a directory and a file over 64 KB', async () => {
    const { store, home } = setup()
    writeSkillFile(home, 'good', '---\nname: Good\n---\nBody.\n')
    const brokenDir = join(home, '.claude', 'skills', 'broken')
    mkdirSync(brokenDir, { recursive: true })
    symlinkSync(join(home, 'nowhere', 'SKILL.md'), join(brokenDir, 'SKILL.md'))
    mkdirSync(join(home, '.claude', 'skills', 'folder-skill', 'SKILL.md'), { recursive: true })
    writeSkillFile(home, 'huge', `---\nname: Huge\n---\n${'x'.repeat(70_000)}`)
    const found = await store.importable()
    expect(found.map((s) => s.name)).toEqual(['Good'])
  })

  it('is empty when there is no skills folder, and never throws', async () => {
    const { store } = setup()
    expect(await store.importable()).toEqual([])
  })
})

describe('import', () => {
  it('copies a found skill file, body included', async () => {
    const { store, home } = setup()
    writeSkillFile(home, 'alpha-skill', '---\nname: "Alpha helper"\ndescription: "Does alpha things"\n---\nBody of alpha.\n')
    const found = await store.importable()
    const after = await store.import(found[0]!.path)
    expect(after).toHaveLength(1)
    expect(after[0]!.source).toBe('claude')
    expect(after[0]!.name).toBe('Alpha helper')
    expect(after[0]!.description).toBe('Does alpha things')
    expect(after[0]!.instructions).toBe('Body of alpha.')
  })

  it('allows an imported long description to stay the same or shrink, but not grow', async () => {
    const { store, home } = setup()
    const description = 'x'.repeat(200)
    const file = writeSkillFile(home, 'review', '---\nname: review\ndescription: ' + description + '\n---\nBody.\n')
    const skill = (await store.import(file))[0]!
    const edited = store.save({ ...skill, instructions: 'New instructions.' })[0]!
    expect(edited.instructions).toBe('New instructions.')
    expect(edited.description).toBe(description)
    const shorter = store.save({ ...edited, description: description.slice(0, 160) })[0]!
    expect(shorter.description).toHaveLength(160)
    expect(() => store.save({ ...shorter, description })).toThrow(/160 characters/)
    store.save({ ...shorter, description: 'Short.' })
    expect(() => store.save({ ...shorter, description: 'x'.repeat(141) })).toThrow(/140 characters/)
  })

  it('preserves line breaks around more-indented folded content', async () => {
    const { store, home } = setup()
    const file = writeSkillFile(
      home,
      'code',
      '---\nname: code\ndescription: >\n  line\n    code\n  next\n---\nBody.\n'
    )
    const found = await store.importable()
    expect(found[0]!.description).toBe('line\n  code\nnext')
    const imported = await store.import(file)
    expect(imported[0]!.description).toBe('line\n  code\nnext')
  })

  it('folds ordinary lines but not indented lines in each paragraph', async () => {
    const { store, home } = setup()
    const file = writeSkillFile(
      home,
      'paragraphs',
      '---\nname: paragraphs\ndescription: >-\n  ordinary\n  text\n    code 1\n    code 2\n  more\n  text\n\n  another\n  paragraph\n---\nBody.\n'
    )
    const imported = await store.import(file)
    expect(imported[0]!.description).toBe('ordinary text\n  code 1\n  code 2\nmore text\nanother paragraph')
  })

  it('imports folded and literal multiline descriptions without keeping the indicator', async () => {
    const { store, home } = setup()
    const foldedFile = writeSkillFile(
      home,
      'review',
      '---\nname: review\ndescription: >-\n  Reads a change\n  and lists what is wrong.\n\n  Focuses on bugs.\n---\nBody.\n'
    )
    const literalFile = writeSkillFile(
      home,
      'checklist',
      '---\nname: checklist\ndescription: |\n  First step.\n  Second step.\n---\nBody.\n'
    )
    const afterFolded = await store.import(foldedFile)
    expect(afterFolded[0]!.description).toBe('Reads a change and lists what is wrong.\nFocuses on bugs.')
    const afterLiteral = await store.import(literalFile)
    expect(afterLiteral[1]!.description).toBe('First step.\nSecond step.')
  })

  it('refuses any path Regatta did not find, including tricks and files outside the skills folder', async () => {
    const { store, home } = setup()
    const file = writeSkillFile(home, 'alpha-skill', '---\nname: Alpha\n---\nBody.\n')
    const outside = join(home, 'elsewhere')
    mkdirSync(outside, { recursive: true })
    writeFileSync(join(outside, 'SKILL.md'), '---\nname: Sneaky\n---\nBody.\n', 'utf8')
    await expect(store.import(join(outside, 'SKILL.md'))).rejects.toThrow('That skill file is not one Regatta found.')
    await expect(store.import(join(home, '.claude', 'skills', '..', '..', 'elsewhere', 'SKILL.md'))).rejects.toThrow(
      'That skill file is not one Regatta found.'
    )
    await expect(store.import(join(home, 'nope', 'SKILL.md'))).rejects.toThrow('That skill file is not one Regatta found.')
    // A path that leaves the skills folder through a found file still realpaths to itself, so it is accepted.
    await expect(store.import(file)).resolves.toHaveLength(1)
  })

  it('preserves dividers in a skill without front matter', async () => {
    const { store, home } = setup()
    const body = 'Step one.\n---\nStep two.\n---\nStep three.'
    const file = writeSkillFile(home, 'steps', body)
    const imported = await store.import(file)
    expect(imported[0]!.instructions).toBe(body)
  })

  it('adds a suffix when the name is taken', async () => {
    const { store, home } = setup()
    store.save({ name: 'Alpha', description: '', instructions: 'Mine.' })
    writeSkillFile(home, 'alpha-skill', '---\nname: Alpha\n---\nTheir body.\n')
    const found = await store.importable()
    const first = await store.import(found[0]!.path)
    expect(first[1]!.name).toBe('Alpha (Claude Code)')
    const second = await store.import(found[0]!.path)
    expect(second[2]!.name).toBe('Alpha (Claude Code) 2')
    const third = await store.import(found[0]!.path)
    expect(third[3]!.name).toBe('Alpha (Claude Code) 3')
    expect(existsSync(join(home, '.claude', 'skills', 'alpha-skill', 'SKILL.md'))).toBe(true)
  })

  it('uses the folder name when front matter omits name, including collision suffixes', async () => {
    const { store, home } = setup()
    writeSkillFile(home, 'release', 'Just a body, no front matter.\n')
    const found = await store.importable()
    expect(found[0]!.name).toBe('release')

    const first = await store.import(found[0]!.path)
    expect(first[0]!.name).toBe('release')
    const second = await store.import(found[0]!.path)
    expect(second[1]!.name).toBe('release (Claude Code)')
    const third = await store.import(found[0]!.path)
    expect(third[2]!.name).toBe('release (Claude Code) 2')
  })
})
