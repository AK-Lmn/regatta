// Unit tests for ScheduleEngine: validation, timing, runs and persistence.

import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'
import { nextRunAfter } from '../shared/schedules'
import type { NewSchedule } from '../shared/schedules'
import { ScheduleEngine } from './schedules'

const cleanup: string[] = []

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'regatta-schedules-'))
  cleanup.push(dir)
  return join(dir, 'data')
}

afterAll(() => {
  for (const dir of cleanup) rmSync(dir, { recursive: true, force: true })
})

interface EngineHarness {
  engine: ScheduleEngine
  emitted: number
  crewCalls: Array<{ teammateId: string; prompt: string }>
  flowCalls: string[]
  failCrewWith: (err: Error | null) => void
  failFlowWith: (err: Error | null) => void
  setNow: (value: number) => void
  now: () => number
}

function harness(dataDir: string, startNow = 1_700_000_000_000): EngineHarness {
  let nowValue = startNow
  let crewError: Error | null = null
  let flowError: Error | null = null
  const crewCalls: Array<{ teammateId: string; prompt: string }> = []
  const flowCalls: string[] = []
  let emitted = 0
  const engine = new ScheduleEngine({
    dataDir,
    now: () => nowValue,
    runCrew: async (teammateId, prompt) => {
      crewCalls.push({ teammateId, prompt })
      if (crewError) throw crewError
      return { conversationId: `conv-${crewCalls.length}` }
    },
    runFlow: async (flowId) => {
      flowCalls.push(flowId)
      if (flowError) throw flowError
      return { flowRunId: `flowrun-${flowCalls.length}` }
    },
    emit: () => {
      emitted += 1
    }
  })
  return {
    engine,
    emitted: 0,
    crewCalls,
    flowCalls,
    failCrewWith: (err) => {
      crewError = err
    },
    failFlowWith: (err) => {
      flowError = err
    },
    setNow: (value) => {
      nowValue = value
    },
    now: () => nowValue
  }
}

function crewSchedule(overrides: Partial<NewSchedule> = {}): NewSchedule {
  return {
    name: 'Daily check',
    target: { kind: 'crew', teammateId: 'mate-1', prompt: 'Check the open issues' },
    every: { kind: 'daily', time: '09:30' },
    enabled: true,
    ...overrides
  }
}

const flush = async (ms = 20): Promise<void> => {
  await new Promise((resolve) => setTimeout(resolve, ms))
}

let engines: ScheduleEngine[] = []
afterEach(() => {
  for (const e of engines) e.stop()
  engines = []
  vi.useRealTimers()
})

function track(engine: ScheduleEngine): ScheduleEngine {
  engines.push(engine)
  return engine
}

describe('validation', () => {
  it('rejects a missing or long name', () => {
    const h = harness(tempDir())
    expect(() => h.engine.save(crewSchedule({ name: '' }))).toThrow()
    expect(() => h.engine.save(crewSchedule({ name: '   ' }))).toThrow()
    expect(() => h.engine.save(crewSchedule({ name: 'x'.repeat(61) }))).toThrow()
  })

  it('rejects crew schedules without a teammate or prompt', () => {
    const h = harness(tempDir())
    expect(() => h.engine.save(crewSchedule({ target: { kind: 'crew', teammateId: '', prompt: 'hi' } }))).toThrow()
    expect(() => h.engine.save(crewSchedule({ target: { kind: 'crew', teammateId: 'm', prompt: '' } }))).toThrow()
    expect(() =>
      h.engine.save(crewSchedule({ target: { kind: 'crew', teammateId: 'm', prompt: 'x'.repeat(4001) } }))
    ).toThrow()
  })

  it('rejects flow schedules without a flow', () => {
    const h = harness(tempDir())
    expect(() => h.engine.save({ name: 'F', target: { kind: 'flow', flowId: '' }, every: { kind: 'daily', time: '09:30' }, enabled: true })).toThrow()
  })

  it('rejects a bad cadence with the shared message', () => {
    const h = harness(tempDir())
    expect(() => h.engine.save(crewSchedule({ every: { kind: 'hours', hours: 0 } }))).toThrow('Pick 1 to 24 hours.')
    expect(() => h.engine.save(crewSchedule({ every: { kind: 'daily', time: 'nope' } }))).toThrow('Pick a time like 09:30.')
    expect(() => h.engine.save(crewSchedule({ every: { kind: 'weekly', day: 9, time: '09:30' } }))).toThrow('Pick a day of the week.')
  })

  it('gives new schedules an 8 character id', () => {
    const h = harness(tempDir())
    const list = h.engine.save(crewSchedule())
    expect(list[0]!.id).toHaveLength(8)
  })
})

describe('next run on save', () => {
  it('sets nextRunAt from the cadence when enabled, null when off', () => {
    const now = 1_700_000_000_000
    const h = harness(tempDir(), now)
    const on = h.engine.save(crewSchedule({ every: { kind: 'hours', hours: 3 } }))
    expect(on[0]!.nextRunAt).toBe(nextRunAfter({ kind: 'hours', hours: 3 }, now))
    const off = h.engine.save(crewSchedule({ name: 'Off one', enabled: false, every: { kind: 'hours', hours: 3 } }))
    expect(off.find((s) => s.name === 'Off one')!.nextRunAt).toBeNull()
  })

  it('recomputes nextRunAt when turning on or changing the cadence', () => {
    const h = harness(tempDir(), 1_700_000_000_000)
    const created = h.engine.save(crewSchedule({ enabled: false }))
    const id = created.find((s) => s.name === 'Daily check')!.id
    expect(created.find((s) => s.id === id)!.nextRunAt).toBeNull()
    h.setNow(1_700_000_100_000)
    const turnedOn = h.engine.save({ id, name: 'Daily check', target: { kind: 'crew', teammateId: 'mate-1', prompt: 'Check the open issues' }, every: { kind: 'daily', time: '09:30' }, enabled: true })
    expect(turnedOn.find((s) => s.id === id)!.nextRunAt).toBe(nextRunAfter({ kind: 'daily', time: '09:30' }, 1_700_000_100_000))
    h.setNow(1_700_000_200_000)
    const changed = h.engine.save({ id, name: 'Daily check', target: { kind: 'crew', teammateId: 'mate-1', prompt: 'Check the open issues' }, every: { kind: 'hours', hours: 2 }, enabled: true })
    expect(changed.find((s) => s.id === id)!.nextRunAt).toBe(nextRunAfter({ kind: 'hours', hours: 2 }, 1_700_000_200_000))
  })

  it('keeps nextRunAt when only the name changes', () => {
    const h = harness(tempDir(), 1_700_000_000_000)
    const created = h.engine.save(crewSchedule())
    const id = created[0]!.id
    const before = created[0]!.nextRunAt
    h.setNow(1_700_000_050_000)
    const renamed = h.engine.save({ id, name: 'Renamed', target: { kind: 'crew', teammateId: 'mate-1', prompt: 'Check the open issues' }, every: { kind: 'daily', time: '09:30' }, enabled: true })
    expect(renamed.find((s) => s.id === id)!.nextRunAt).toBe(before)
  })

  it('clears nextRunAt when turning off', () => {
    const h = harness(tempDir())
    const created = h.engine.save(crewSchedule())
    const id = created[0]!.id
    const turnedOff = h.engine.save({ id, name: 'Daily check', target: { kind: 'crew', teammateId: 'mate-1', prompt: 'Hi' }, every: { kind: 'daily', time: '09:30' }, enabled: false })
    expect(turnedOff.find((s) => s.id === id)!.nextRunAt).toBeNull()
  })
})

describe('running', () => {
  it('keeps a new daily time saved while an older flow is starting', async () => {
    vi.useFakeTimers()
    let now = new Date(2026, 5, 15, 8, 0).getTime()
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    const engine = track(new ScheduleEngine({
      dataDir: tempDir(),
      now: () => now,
      runCrew: async () => ({ conversationId: 'unused' }),
      runFlow: async () => {
        await gate
        return { flowRunId: 'slow' }
      },
      emit: () => undefined
    }))
    const first = engine.save(crewSchedule({ target: { kind: 'flow', flowId: 'build' } }))[0]!
    now = first.nextRunAt!
    engine.start()
    const edited = engine.save({ ...first, every: { kind: 'daily', time: '09:31' } })[0]!
    now += 65_000
    release()
    await vi.advanceTimersByTimeAsync(0)
    expect(engine.list()[0]?.runs[0]?.flowRunId).toBe('slow')
    expect(engine.list()[0]?.nextRunAt).toBe(edited.nextRunAt)
  })

  it.each(['disabled', 'rescheduled', 'clock moved back', 'already started', 'engine stopped'])(
    'rechecks a queued schedule after a slow start when %s',
    async (change) => {
      vi.useFakeTimers()
      let now = 1_700_000_000_000
      let release!: () => void
      const gate = new Promise<void>((resolve) => { release = resolve })
      const runFlow = vi.fn(async () => ({ flowRunId: 'run' }))
      const engine = track(new ScheduleEngine({
        dataDir: tempDir(),
        now: () => now,
        runCrew: async () => {
          await gate
          return { conversationId: 'slow' }
        },
        runFlow,
        emit: () => undefined
      }))
      const hourly = crewSchedule({ every: { kind: 'hours', hours: 1 } })
      engine.save(hourly)
      const queued = engine.save({ ...hourly, target: { kind: 'flow', flowId: 'next' } })[1]!
      now += 3_600_000
      engine.start()
      if (change === 'disabled') engine.save({ ...queued, enabled: false })
      if (change === 'rescheduled') engine.save({ ...queued, every: { kind: 'hours', hours: 2 } })
      if (change === 'clock moved back') now -= 60_000
      if (change === 'already started') await vi.advanceTimersByTimeAsync(30_000)
      if (change === 'engine stopped') engine.stop()
      release()
      await vi.advanceTimersByTimeAsync(0)
      expect(runFlow).toHaveBeenCalledTimes(change === 'already started' ? 1 : 0)
    }
  )

  it('runs due schedules and moves nextRunAt forward', async () => {
    const start = 1_700_000_000_000
    const h = harness(tempDir(), start)
    h.engine.save(crewSchedule({ every: { kind: 'hours', hours: 1 } }))
    expect(h.crewCalls).toHaveLength(0)
    h.setNow(start + 3_601_000)
    track(h.engine).start()
    await flush(50)
    expect(h.crewCalls).toHaveLength(1)
    expect(h.crewCalls[0]).toEqual({ teammateId: 'mate-1', prompt: 'Check the open issues' })
    const after = h.engine.list()[0]!
    expect(after.runs).toHaveLength(1)
    expect(after.runs[0]!.ok).toBe(true)
    expect(after.runs[0]!.conversationId).toBe('conv-1')
    expect(after.nextRunAt).toBe(nextRunAfter({ kind: 'hours', hours: 1 }, start + 3_601_000))
  })

  it('runs flows through runFlow', async () => {
    const start = 1_700_000_000_000
    const h = harness(tempDir(), start)
    h.engine.save({ name: 'Fix bug nightly', target: { kind: 'flow', flowId: 'flow-9' }, every: { kind: 'hours', hours: 1 }, enabled: true })
    h.setNow(start + 3_601_000)
    track(h.engine).start()
    await flush(50)
    expect(h.flowCalls).toEqual(['flow-9'])
    const after = h.engine.list()[0]!
    expect(after.runs[0]!.ok).toBe(true)
    expect(after.runs[0]!.flowRunId).toBe('flowrun-1')
  })

  it('a failing run records the error and other schedules still run', async () => {
    const start = 1_700_000_000_000
    const h = harness(tempDir(), start)
    h.failCrewWith(new Error('The agent fell over.'))
    h.engine.save(crewSchedule({ name: 'Fails', every: { kind: 'hours', hours: 1 } }))
    h.engine.save({ name: 'Flow ok', target: { kind: 'flow', flowId: 'flow-1' }, every: { kind: 'hours', hours: 1 }, enabled: true })
    h.setNow(start + 3_601_000)
    track(h.engine).start()
    await flush(80)
    const byName = Object.fromEntries(h.engine.list().map((s) => [s.name, s]))
    expect(byName['Fails']!.runs[0]!.ok).toBe(false)
    expect(byName['Fails']!.runs[0]!.note).toBe('The agent fell over.')
    expect(byName['Flow ok']!.runs[0]!.ok).toBe(true)
    expect(h.flowCalls).toHaveLength(1)
  })

  it('keeps the timer going after a failure', async () => {
    vi.useFakeTimers()
    const start = 1_700_000_000_000
    const h = harness(tempDir(), start)
    h.engine.save(crewSchedule({ every: { kind: 'hours', hours: 1 } }))
    track(h.engine).start()
    h.failCrewWith(new Error('Boom.'))
    h.setNow(start + 3_601_000)
    await vi.advanceTimersByTimeAsync(30_000)
    await vi.advanceTimersByTimeAsync(0)
    expect(h.engine.list()[0]!.runs[0]!.ok).toBe(false)
    h.failCrewWith(null)
    h.setNow(start + 2 * 3_601_000)
    await vi.advanceTimersByTimeAsync(30_000)
    await vi.advanceTimersByTimeAsync(0)
    const runs = h.engine.list()[0]!.runs
    expect(runs[0]!.ok).toBe(true)
    expect(runs).toHaveLength(2)
  })

  it('a missed run catches up once at start, never more than once', async () => {
    const start = 1_700_000_000_000
    const h = harness(tempDir(), start)
    h.engine.save(crewSchedule({ every: { kind: 'daily', time: '09:30' } }))
    // Ten days later: many daily runs were missed, but only one catch-up run happens.
    h.setNow(start + 10 * 86_400_000)
    track(h.engine).start()
    await flush(50)
    expect(h.crewCalls).toHaveLength(1)
    const after = h.engine.list()[0]!
    expect(after.runs).toHaveLength(1)
    expect(after.runs[0]!.note).toBe('Caught up after Regatta was closed')
    expect(after.nextRunAt).toBe(nextRunAfter({ kind: 'daily', time: '09:30' }, start + 10 * 86_400_000))
  })

  it.each([
    [{ kind: 'daily', time: '09:30' } as const],
    [{ kind: 'hours', hours: 2 } as const]
  ])('a time planned while the clock was a month ahead does not keep it silent (%o)', async (every) => {
    const dataDir = tempDir()
    const start = 1_700_000_000_000
    const h = harness(dataDir, start + 30 * 86_400_000)
    h.engine.save(crewSchedule({ every }))
    // The clock is right again.
    const later = harness(dataDir, start)
    later.engine.start()
    await vi.waitUntil(() => later.engine.list()[0]!.nextRunAt === nextRunAfter(every, start))
    later.engine.stop()
    expect(later.crewCalls).toEqual([])
    expect(harness(dataDir, start).engine.list()[0]!.nextRunAt).toBe(nextRunAfter(every, start))
  })

  it('a small step back of the clock does not bring a daily run twice', async () => {
    const dataDir = tempDir()
    const every = { kind: 'daily', time: '09:30' } as const
    const at = nextRunAfter(every, 1_700_000_000_000)
    const h = harness(dataDir, at - 1000)
    h.engine.save(crewSchedule({ every }))
    h.setNow(at + 500)
    h.engine.start()
    await vi.waitUntil(() => h.crewCalls.length === 1)
    h.engine.stop()
    h.setNow(at - 60_000)
    h.engine.start()
    h.engine.stop()
    expect(h.engine.list()[0]!.nextRunAt).toBe(nextRunAfter(every, at + 500))
  })

  describe('the clock is changed', () => {
    const daily = { kind: 'daily', time: '09:30' } as const
    const hourly = { kind: 'hours', hours: 1 } as const
    const weekly = { kind: 'weekly', day: 1, time: '09:30' } as const
    const MIN = 60_000
    const HOUR = 60 * MIN
    // A Monday.
    const day = (d: number, h: number, m: number): number => new Date(2026, 5, 15 + d, h, m).getTime()

    /** An engine with a clock that can be set, beside the time that really goes by. */
    function world(every: NewSchedule['every'], start: number) {
      vi.useFakeTimers()
      const dataDir = tempDir()
      let now = start
      let up = 5 * HOUR
      const runs: number[] = []
      const open = (): ScheduleEngine =>
        track(
          new ScheduleEngine({
            dataDir,
            now: () => now,
            uptime: () => up,
            runCrew: async () => ({ conversationId: `at ${runs.push(now)}` }),
            runFlow: async () => ({ flowRunId: 'unused' }),
            emit: () => undefined
          })
        )
      let engine = open()
      engine.save(crewSchedule({ every }))
      engine.start()
      const pass = async (ms: number): Promise<void> => {
        for (let gone = 0; gone < ms; gone += 30_000) {
          now += 30_000
          up += 30_000
          await vi.advanceTimersByTimeAsync(30_000)
        }
      }
      return {
        runs,
        pass,
        /** Somebody sets the clock, and the next look of the engine sees it. */
        set: async (time: number) => {
          now = time
          await pass(30_000)
        },
        restart: async () => {
          engine.stop()
          engine = open()
          engine.start()
          await vi.advanceTimersByTimeAsync(0)
        },
        next: () => engine.list()[0]!.nextRunAt
      }
    }

    describe.each([['in one go', false], ['with a restart of Regatta in between', true]])('%s', (_, restart) => {
      it('back a day and forward again: the daily run of today does not come twice', async () => {
        const w = world(daily, day(0, 9, 0))
        await w.pass(HOUR)
        expect(w.runs).toHaveLength(1)
        await w.set(day(-1, 9, 0))
        if (restart) await w.restart()
        // Also not when the clock comes to 09:30 while it is wrong.
        await w.pass(40 * MIN)
        expect(w.runs).toHaveLength(1)
        await w.set(day(0, 10, 45))
        if (restart) await w.restart()
        await w.pass(10 * MIN)
        expect(w.runs).toHaveLength(1)
        expect(w.next()).toBe(day(1, 9, 30))
        await w.pass(23 * HOUR)
        expect(w.runs).toHaveLength(2)
      })

      it('back a week and forward again: nor does a weekly one', async () => {
        const w = world(weekly, day(0, 9, 0))
        await w.pass(HOUR)
        await w.set(day(-7, 9, 0))
        if (restart) await w.restart()
        await w.pass(HOUR)
        await w.set(day(0, 11, 5))
        if (restart) await w.restart()
        await w.pass(HOUR)
        expect(w.runs).toHaveLength(1)
        expect(w.next()).toBe(day(7, 9, 30))
      })

      it('back two hours, or a day, and forward again: an hourly one goes on every hour', async () => {
        for (const back of [2 * HOUR, 24 * HOUR]) {
          const w = world(hourly, day(0, 9, 0))
          await w.pass(HOUR + 6 * MIN)
          expect(w.runs).toHaveLength(1)
          await w.set(day(0, 10, 6) - back)
          if (restart) await w.restart()
          await w.pass(10 * MIN)
          await w.set(day(0, 10, 17))
          if (restart) await w.restart()
          await w.pass(20 * MIN)
          expect(w.runs).toHaveLength(1)
          await w.pass(70 * MIN)
          expect(w.runs).toHaveLength(2)
          vi.useRealTimers()
        }
      })

      it('a day ahead and right again: the run of tomorrow is not left out', async () => {
        const w = world(daily, day(1, 9, 0))
        await w.pass(HOUR)
        expect(w.runs).toHaveLength(1)
        await w.set(day(0, 10, 0))
        if (restart) await w.restart()
        expect(w.next()).toBe(day(1, 9, 30))
        await w.pass(23 * HOUR)
        expect(w.runs).toHaveLength(1)
        await w.pass(HOUR)
        expect(w.runs).toHaveLength(2)
        expect(w.next()).toBe(day(2, 9, 30))
      })

      it('a month ahead and right again: an hourly one goes on after an hour', async () => {
        const w = world(hourly, day(30, 9, 0))
        await w.pass(3 * HOUR)
        expect(w.runs).toHaveLength(3)
        await w.set(day(0, 12, 0))
        if (restart) await w.restart()
        await w.pass(70 * MIN)
        expect(w.runs).toHaveLength(4)
      })
    })

    it('a run that was missed while the computer slept or Regatta was closed still comes', async () => {
      const w = world(daily, day(0, 9, 0))
      await w.pass(HOUR)
      await w.set(day(0, 10, 0))
      await w.pass(48 * HOUR)
      expect(w.runs).toHaveLength(3)
    })
  })

  it('runNow leaves nextRunAt alone', async () => {
    const h = harness(tempDir())
    const created = h.engine.save(crewSchedule({ every: { kind: 'hours', hours: 1 } }))
    h.setNow(h.now() + 30 * 60_000)
    const before = created[0]!.nextRunAt
    const after = await h.engine.runNow(created[0]!.id)
    expect(h.crewCalls).toHaveLength(1)
    expect(after[0]!.nextRunAt).toBe(before)
    expect(after[0]!.runs[0]!.note).toBe('Started a conversation')
  })

  it('runNow on an overdue schedule counts as the missed run', async () => {
    const h = harness(tempDir())
    const created = h.engine.save(crewSchedule({ every: { kind: 'hours', hours: 1 } }))
    h.setNow(h.now() + 90 * 60_000)
    const after = await h.engine.runNow(created[0]!.id)
    expect(after[0]!.nextRunAt).toBeGreaterThan(h.now())
    h.engine.start()
    await flush(20)
    expect(h.crewCalls).toHaveLength(1)
  })

  it('runNow on an unknown id throws', async () => {
    const h = harness(tempDir())
    await expect(h.engine.runNow('missing-id')).rejects.toThrow()
  })

  it('never runs the same schedule twice at the same time', async () => {
    const start = 1_700_000_000_000
    let release: (() => void) | null = null
    const gate = new Promise<{ conversationId: string }>((resolve) => {
      release = () => resolve({ conversationId: 'conv-gated' })
    })
    let calls = 0
    const dataDir = tempDir()
    const engine = new ScheduleEngine({
      dataDir,
      now: () => start + 3_601_000,
      runCrew: async () => {
        calls += 1
        return gate
      },
      runFlow: async () => ({ flowRunId: 'x' }),
      emit: () => undefined
    })
    track(engine)
    engine.save({ name: 'Slow', target: { kind: 'crew', teammateId: 'm', prompt: 'Go slow' }, every: { kind: 'hours', hours: 1 }, enabled: true })
    const id = engine.list()[0]!.id
    // Force it due by saving when the clock is earlier, then moving on tested via direct runNow overlap.
    const first = engine.runNow(id)
    const second = engine.runNow(id)
    await flush(20)
    release!()
    await first
    await second
    expect(calls).toBe(1)
  })

  it('keeps only 20 runs', async () => {
    const h = harness(tempDir())
    const created = h.engine.save(crewSchedule())
    const id = created[0]!.id
    for (let i = 0; i < 22; i++) {
      await h.engine.runNow(id)
    }
    expect(h.engine.list()[0]!.runs).toHaveLength(20)
  })

  it('remove deletes the schedule', () => {
    const h = harness(tempDir())
    const created = h.engine.save(crewSchedule())
    const after = h.engine.remove(created[0]!.id)
    expect(after).toHaveLength(0)
    expect(h.engine.list()).toHaveLength(0)
  })
})

describe('persistence', () => {
  it('reports a failed disable or deletion and keeps showing what will run after restart', () => {
    const dir = tempDir()
    const { engine } = harness(dir)
    const saved = engine.save(crewSchedule())
    const id = saved[0]!.id
    mkdirSync(join(dir, `schedules.json.tmp-${process.pid}`))

    expect(() => engine.save(crewSchedule({ id, enabled: false }))).toThrow()
    expect(engine.list()).toEqual(saved)
    expect(() => engine.remove(id)).toThrow()
    expect(engine.list()).toEqual(saved)
    expect(harness(dir).engine.list()).toEqual(saved)
  })

  it('reloads from disk and writes atomically', async () => {
    const dataDir = tempDir()
    const first = harness(dataDir)
    const created = first.engine.save(crewSchedule())
    await first.engine.runNow(created[0]!.id)
    const file = join(dataDir, 'schedules.json')
    expect(existsSync(file)).toBe(true)
    const parsed = JSON.parse(readFileSync(file, 'utf8'))
    expect(Array.isArray(parsed)).toBe(true)
    const leftovers = readdirSync(dataDir).filter((f) => f.startsWith('schedules.json.tmp'))
    expect(leftovers).toEqual([])
    const second = new ScheduleEngine({
      dataDir,
      runCrew: async () => ({ conversationId: 'c' }),
      runFlow: async () => ({ flowRunId: 'f' }),
      emit: () => undefined
    })
    expect(second.list()).toHaveLength(1)
    expect(second.list()[0]!.runs).toHaveLength(1)
    expect(second.list()[0]!.nextRunAt).toBe(first.engine.list()[0]!.nextRunAt)
  })

  it('a missing or broken file means none', () => {
    const dataDir = tempDir()
    const empty = new ScheduleEngine({
      dataDir,
      runCrew: async () => ({ conversationId: 'c' }),
      runFlow: async () => ({ flowRunId: 'f' }),
      emit: () => undefined
    })
    expect(empty.list()).toEqual([])
    mkdirSync(dataDir, { recursive: true })
    writeFileSync(join(dataDir, 'schedules.json'), '{ not json', 'utf8')
    const broken = new ScheduleEngine({
      dataDir,
      runCrew: async () => ({ conversationId: 'c' }),
      runFlow: async () => ({ flowRunId: 'f' }),
      emit: () => undefined
    })
    expect(broken.list()).toEqual([])
  })
})
