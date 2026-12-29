// Which folder is the project when the one that was opened is not there.

import { existsSync, mkdirSync, mkdtempSync, renameSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { SettingsStore } from './settings'

let dir: string
let home: string
let project: string

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'regatta-settings-'))
  home = join(dir, 'home')
  project = join(dir, 'project')
  mkdirSync(home)
  mkdirSync(project)
  new SettingsStore(dir).setWorkspace(project)
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

it('never takes the home folder for a project that goes away while it is open', () => {
  const settings = new SettingsStore(dir)
  expect(settings.workspace(home).root).toBe(project)
  renameSync(project, `${project}-old`)
  expect(settings.workspace(home).root).toBe(project)
  expect(() => settings.root(home)).toThrow(`The project folder ${project} is not there.`)
  renameSync(`${project}-old`, project)
  expect(settings.root(home)).toBe(project)
  renameSync(project, `${project}-new`)
  settings.setWorkspace(`${project}-new`)
  expect(settings.root(home)).toBe(`${project}-new`)
})

it('opens the home folder when the project is not there at the start, and starts nothing unattended in it', () => {
  renameSync(project, `${project}-old`)
  const settings = new SettingsStore(dir)
  expect(settings.workspace(home)).toMatchObject({ root: home, recent: [project] })
  expect(settings.root(home)).toBe(home)
  expect(() => settings.root(home, true)).toThrow(`The project ${project} is not open`)
  // The window goes on to show the home folder, so that stays the project until the person opens the other one.
  renameSync(`${project}-old`, project)
  expect(settings.root(home)).toBe(home)
  expect(() => settings.root(home, true)).toThrow('is not open')
  settings.setWorkspace(project)
  expect(settings.root(home, true)).toBe(project)
})

it('lets unattended work run in the home folder when no project was ever opened', () => {
  rmSync(join(dir, 'regatta-settings.json'))
  expect(existsSync(home)).toBe(true)
  expect(new SettingsStore(dir).root(home, true)).toBe(home)
})
