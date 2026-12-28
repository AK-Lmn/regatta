// What runs in front in a pane, asked of real shells in real terminals.

import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, expect, it, vi } from 'vitest'
import type { DetectedAgent } from '../shared/types'
import { SessionManager } from './sessions'

vi.setConfig({ testTimeout: 30_000 })

const dir = realpathSync(mkdtempSync(join(tmpdir(), 'regatta-front-')))
writeFileSync(join(dir, 'build.sh'), '#!/bin/bash\necho started\nsleep 60\necho over\n', { mode: 0o755 })
const managers: SessionManager[] = []

/** A bash pane at its prompt. */
async function pane() {
  const agent = { kind: 'shell', name: 'Terminal', short: 'sh', command: 'bash', args: ['--norc', '--noprofile', '-i'], monogram: 'T', color: '#000000', signals: 'output', installed: true, path: '/bin/bash', version: null } as DetectedAgent
  const manager = new SessionManager({
    env: () => ({ ...(process.env as Record<string, string>), PS1: 'ready> ' }),
    agents: () => [agent],
    hooks: {} as never,
    workspaceRoot: () => dir,
    emit: () => undefined,
    quietAfterSec: () => 60,
    createWorktree: () => Promise.reject(new Error('not used'))
  })
  managers.push(manager)
  const { id } = await manager.create({ agent: 'shell', cols: 80, rows: 24, cwd: dir })
  await vi.waitUntil(() => manager.screenText(id).includes('ready>'), { timeout: 15_000 })
  return { manager, id }
}

afterEach(() => {
  for (const manager of managers.splice(0)) manager.disposeAll()
})
afterAll(() => rmSync(dir, { recursive: true, force: true }))

it('names the shell at its prompt', async () => {
  const { manager, id } = await pane()
  expect(await manager.foreground(id)).toEqual({ name: 'bash', isShell: true })
})

it('does not take a script for the shell, although both are called bash', async () => {
  const { manager, id } = await pane()
  manager.write(id, './build.sh\r')
  await vi.waitUntil(() => manager.screenText(id).includes('started'), { timeout: 15_000 })
  expect(await manager.foreground(id)).toMatchObject({ isShell: false })
})

it('names a command, and leaves a job in the background out', async () => {
  const { manager, id } = await pane()
  manager.write(id, 'sleep 60 & echo went\r')
  await vi.waitUntil(() => /\nwent/.test(manager.screenText(id)), { timeout: 15_000 })
  await vi.waitUntil(async () => (await manager.foreground(id))?.isShell, { timeout: 15_000 })
  manager.write(id, 'sleep 61\r')
  await vi.waitUntil(async () => (await manager.foreground(id))?.name === 'sleep', { timeout: 15_000 })
  expect(await manager.foreground(id)).toEqual({ name: 'sleep', isShell: false })
})

it('does not know a program that took the place of the shell as a shell', async () => {
  const { manager, id } = await pane()
  manager.write(id, 'exec sleep 60\r')
  await vi.waitUntil(async () => (await manager.foreground(id))?.name === 'sleep', { timeout: 15_000 })
  expect(await manager.foreground(id)).toEqual({ name: 'sleep', isShell: false })
})

it('names a program that is paused behind the prompt', async () => {
  const { manager, id } = await pane()
  manager.write(id, 'sleep 60\r')
  await vi.waitUntil(async () => (await manager.foreground(id))?.name === 'sleep', { timeout: 15_000 })
  manager.write(id, '\x1a')
  await vi.waitUntil(async () => (await manager.foreground(id))?.paused, { timeout: 15_000 })
  expect(await manager.foreground(id)).toEqual({ name: 'sleep', isShell: false, paused: true })
})

it('says nothing about a pane that is gone', async () => {
  const { manager, id } = await pane()
  manager.remove(id)
  expect(await manager.foreground(id)).toBeNull()
  expect(await manager.foreground('missing')).toBeNull()
})
