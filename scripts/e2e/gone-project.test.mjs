// The project folder is renamed while Regatta is open. Nothing may start in the home folder instead: not a schedule, not a
// new pane. With its old name back, everything goes on.

import { existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { launch } from './lib.mjs'

export default async function goneProject() {
  const dir = mkdtempSync(join(tmpdir(), 'regatta-gone-'))
  const project = join(dir, 'project')
  const profile = join(dir, 'profile')
  mkdirSync(project)
  mkdirSync(profile)
  writeFileSync(join(project, 'README.md'), 'start\n')
  // As after a normal start: the project comes from the settings. REGATTA_CWD would be the folder that stands in for it.
  writeFileSync(join(profile, 'regatta-settings.json'), JSON.stringify({ workspaceRoot: project, recent: [project], prefs: { welcomeSeen: true } }))
  const t = await launch('gone-project', { profile, env: { REGATTA_CWD: '', REGATTA_FAKE_DELAY_MS: '200' } })
  const { win, home } = t
  const call = (channel, ...args) => win.evaluate(([c, a]) => window.regatta.invoke(c, ...a), [channel, args])
  const lastRun = async () => (await call('schedules:list'))[0].runs[0]
  const finished = async () => {
    for (let i = 0; i < 100; i++) {
      const runs = await call('flows:runs')
      if (runs.every((run) => run.status !== 'running')) return
      await win.waitForTimeout(100)
    }
  }

  await t.step('a schedule runs its flow in the project', async () => {
    const step = { id: 'one', kind: 'agent', title: 'Tidy up', agent: 'fake', prompt: 'Tidy up', command: '' }
    const flow = await call('flows:save', { id: '', name: 'Tidy up', brief: 'Tidy up', trigger: 'manual', isolate: false, steps: [step], createdAt: 0, updatedAt: 0 })
    const target = { kind: 'flow', flowId: flow.id }
    const [schedule] = await call('schedules:save', { name: 'Every hour', target, every: { kind: 'hours', hours: 1 }, enabled: true })
    await call('schedules:runNow', schedule.id)
    await finished()
    t.check('the agent worked in the project', existsSync(join(project, 'DONE.txt')))
  })

  await t.step('the folder is renamed', async () => {
    renameSync(project, `${project}-renamed`)
    const [schedule] = await call('schedules:list')
    await call('schedules:runNow', schedule.id)
    await finished()
    t.check('the agent did not work in the home folder', !existsSync(join(home, 'DONE.txt')))
    const run = await lastRun()
    t.check('the schedule says why it did not start', !run.ok && run.note.includes(`${project} is not there`), run.note)
    const pane = await call('session:create', { agent: 'fake', cols: 80, rows: 24 }).then((info) => info.cwd, (err) => String(err))
    t.check('a new pane says so too', pane.includes('is not there'), pane)
    t.check('the window has the same project as before', (await call('workspace:get')).root === project)
  })

  await t.step('it gets its name back', async () => {
    renameSync(`${project}-renamed`, project)
    rmSync(join(project, 'DONE.txt'))
    const [schedule] = await call('schedules:list')
    await call('schedules:runNow', schedule.id)
    await finished()
    t.check('the schedule works in the project again', existsSync(join(project, 'DONE.txt')))
  })

  const results = await t.close()
  rmSync(dir, { recursive: true, force: true })
  return results
}
