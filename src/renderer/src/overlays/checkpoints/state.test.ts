import { describe, expect, it, vi } from 'vitest'
import type { CheckpointStep, RollbackFile, RollbackResult } from '@shared/checkpoints'
import { fileLabel, leftOutNote, planText, stepTime, viewResult, viewStep } from './state'

function step(extra: Partial<CheckpointStep> = {}): CheckpointStep {
  return { id: 's', sessionId: 'x', agent: 'fake', label: 'l', startedAt: 1, endedAt: 2, start: 'a', end: 'b', files: [], rolledBack: false, ...extra }
}

describe('leftOutNote', () => {
  const big = (path: string, changed = true) => ({ path, reason: 'larger than 50 MB', kind: 'size' as const, changed })
  const secret = { path: 'secret.txt', reason: 'cannot be read', kind: 'unreadable' as const, changed: true }

  it('says nothing when nothing left out changed, or when an older version did not record whether it did', () => {
    expect(leftOutNote(step())).toBeNull()
    expect(leftOutNote(step({ skipped: [big('old.mov', false), { path: 'node_modules/', reason: 'x', kind: 'folder' }] }))).toBeNull()
    expect(leftOutNote(step({ skipped: [{ path: 'old.mov', reason: 'larger than 50 MB' }] }))).toBeNull()
  })

  it('names up to three files and is quiet when it is only about the size', () => {
    expect(leftOutNote(step({ skipped: [big('a.mov')] }))).toEqual({ text: 'Not recorded: a.mov (larger than 50 MB). A roll back leaves it as it is.', quiet: true })
    expect(leftOutNote(step({ skipped: [big('a.mov'), big('b.mov')] }))!.text).toBe('Not recorded: a.mov and b.mov (larger than 50 MB). A roll back leaves them as they are.')
    const many = leftOutNote(step({ skipped: [secret, big('a.mov'), big('b.mov'), big('c.mov')], skippedChanged: 240 }))
    expect(many).toEqual({
      text: 'Not recorded: secret.txt (cannot be read), a.mov, b.mov (larger than 50 MB) and 237 more. A roll back leaves them as they are.',
      quiet: false
    })
  })

  it('says which repositories nobody looked into, after what changed', () => {
    const own = (path: string, extra: object) => ({ path, reason: 'a git repository of its own', kind: 'repository' as const, ...extra })
    expect(leftOutNote(step({ skipped: [own('a/', { unseen: true })] }))).toEqual({
      text: 'Regatta did not look for changes in a/, a git repository with too many files. A roll back leaves it as it is.',
      quiet: true
    })
    const all = ['a/', 'b/', 'c/', 'd/', 'e/'].map((path) => own(path, { unseen: true }))
    expect(leftOutNote(step({ skipped: [own('new/', { changed: true }), ...all] }))).toEqual({
      text: 'Not recorded: new/ (a git repository of its own). A roll back leaves it as it is. Regatta did not look for changes in a/, b/, c/ and 2 more, git repositories with too many files. A roll back leaves them as they are.',
      quiet: false
    })
  })

  it('leaves it to the reason of a step that cannot be rolled back', () => {
    for (const blocked of [{ unprotected: 'x' }, { failed: 'x' }, { shared: true }]) expect(leftOutNote(step({ skipped: [secret], ...blocked }))).toBeNull()
  })
})

describe('viewStep', () => {
  it('offers a roll back for an ordinary step and a redo after it', () => {
    expect(viewStep(step())).toMatchObject({ canRollback: true, canRedo: false, canRetry: false, blocked: null })
    expect(viewStep(step({ rolledBack: true }))).toMatchObject({ canRollback: false, canRedo: true, canRetry: false })
  })

  it('offers retry and redo for a partial roll back', () => {
    const v = viewStep(step({ rolledBack: true, partial: true }))
    expect(v).toMatchObject({ canRetry: true, retryDirection: 'rollback', canRedo: true, canRollback: false })
    expect(v.partialNote).toMatch(/Partly rolled back/)
  })

  it('offers Retry for a roll back that failed before changing anything', () => {
    const v = viewStep(step({ rolledBack: false, partial: true, partialDirection: 'rollback' }))
    expect(v).toMatchObject({ canRetry: true, retryDirection: 'rollback', canRollback: false, canRedo: false })
    expect(v.partialNote).toMatch(/Nothing was rolled back yet/)
  })

  it('continues a partial redo in the redo direction and offers roll back as the way back', () => {
    const v = viewStep(step({ rolledBack: true, partial: true, partialDirection: 'redo' }))
    expect(v).toMatchObject({ canRetry: true, retryDirection: 'redo', canRedo: false, canRollback: true })
    expect(v.partialNote).toMatch(/Redo is only partly done/)
  })

  it('offers the rest of a step again that a later step had changed too', () => {
    const v = viewStep(step({ rolledBack: true, waiting: 1, waitsFor: { files: 1, label: 'add a footer' } }))
    expect(v).toMatchObject({ canRetry: true, retryDirection: 'rollback', canRedo: true, canRollback: false })
    expect(v.partialNote).toBe('Partly rolled back. "add a footer" changed one of the files later. Roll that step back first, then Retry.')
    expect(viewStep(step({ rolledBack: true, waiting: 3, waitsFor: { files: 3, label: 'x' } })).partialNote).toContain('3 of the files')
    // Of two files one is free already, and with several steps none of them changed them all.
    expect(viewStep(step({ rolledBack: true, waiting: 2, waitsFor: { files: 1, label: 'x' } })).partialNote).toContain('"x" changed one of the files later.')
    expect(viewStep(step({ rolledBack: true, waiting: 2, waitsFor: { files: 2, label: 'M', several: true } })).partialNote).toBe(
      'Partly rolled back. 2 of the files were changed by later steps, the newest "M". Roll that step back first, then Retry.'
    )
    // Rolled back by now: nothing to send the user to.
    expect(viewStep(step({ rolledBack: true, waiting: 1 }))).toMatchObject({ canRetry: true, partialNote: 'Partly rolled back. Retry to roll back the rest too.' })
    // An unfinished redo or roll back goes first.
    expect(viewStep(step({ rolledBack: true, waiting: 1, partial: true, partialDirection: 'redo' })).retryDirection).toBe('redo')
  })

  it('sends nobody to a step that cannot be rolled back, and offers no Retry that cannot work', () => {
    const stays = viewStep(step({ rolledBack: true, staying: [{ files: 1, label: 'agent B' }] }))
    expect(stays).toMatchObject({ canRetry: false, retryDirection: null, canRedo: true, canRollback: false })
    expect(stays.partialNote).toBe('Partly rolled back. "agent B" changed one of the files later and cannot be rolled back, so it stays as it is.')
    expect(viewStep(step({ rolledBack: true, staying: [{ files: 2 }] })).partialNote).toBe(
      'Partly rolled back. A later step that is not kept any more changed 2 of the files, so they stay as they are.'
    )
    expect(viewStep(step({ rolledBack: true, staying: [{ files: 2, label: 'agent D', several: true }] })).partialNote).toBe(
      'Partly rolled back. 2 of the files were changed by later steps that cannot be rolled back, the newest "agent D", so they stay as they are.'
    )
    const both = viewStep(step({ rolledBack: true, waiting: 1, waitsFor: { files: 1, label: 'x' }, staying: [{ files: 1, label: 'agent B' }] }))
    expect(both.canRetry).toBe(true)
    expect(both.partialNote).toMatch(/^Partly rolled back\. "x" changed .* then Retry\. "agent B" changed .* so it stays as it is\.$/)
  })

  it('offers nothing for shared, unprotected and failed steps, and says why', () => {
    const shared = viewStep(step({ shared: true, blockedReason: 'Another agent was here.' }))
    expect(shared).toMatchObject({ canRollback: false, canRedo: false, canRetry: false })
    expect(shared.blocked?.text).toBe('Another agent was here.')
    const unprotected = viewStep(step({ unprotected: 'slow', blockedReason: 'This turn is not protected: slow' }))
    expect(unprotected.blocked).toEqual({ heading: 'Not protected', text: 'This turn is not protected: slow' })
    expect(unprotected.canRollback).toBe(false)
    expect(viewStep(step({ failed: 'Checkpoint end failed: x' })).blocked?.heading).toBe('Checkpoint failed')
  })
})

describe('viewResult and fileLabel', () => {
  const file = { path: 'a', added: 1, removed: 0 }
  it('shows only the refusal for a refused request', () => {
    const r: RollbackResult = { stepId: 's', files: [{ ...file, action: 'kept', note: 'No.' }], verified: false, summary: 'No.', refused: 'No.' }
    expect(viewResult(r)).toEqual({ refusal: 'No.', showFiles: false, canRedo: false, retry: false, retryDirection: 'rollback' })
  })

  it('uses the engine note instead of a fixed badge', () => {
    expect(fileLabel({ ...file, action: 'kept', note: 'not touched: a parent folder is now a symbolic link' })).toBe('kept: not touched: a parent folder is now a symbolic link')
    expect(fileLabel({ ...file, action: 'kept', note: 'could not be written: EACCES', error: true })).toBe('could not be written: EACCES')
    expect(fileLabel({ ...file, action: 'kept', note: '' })).toBe('kept: you edited it since')
  })

  it('says before a roll back what will happen to a file, and after it what did', () => {
    const labels = (['goes back', 'will be deleted', ''] as const).map((note) => fileLabel({ ...file, action: 'rewound', note }))
    expect(labels).toEqual(['goes back', 'will be deleted', 'rewound'])
    expect(fileLabel({ ...file, action: 'kept', note: 'rolled back already' })).toBe('rolled back already')
  })

  it('offers retry when a failure left no file changed', () => {
    const r: RollbackResult = { stepId: 's', files: [{ ...file, action: 'kept', note: 'x', error: true }], verified: false, summary: 's', direction: 'rollback' }
    expect(viewResult(r)).toMatchObject({ retry: true, canRedo: false })
  })

  it('offers retry when some files failed and some were rewound', () => {
    const r: RollbackResult = {
      stepId: 's',
      files: [{ ...file, action: 'rewound', note: '' }, { ...file, path: 'b', action: 'kept', note: 'x', error: true }],
      verified: false,
      summary: 's'
    }
    expect(viewResult(r)).toMatchObject({ canRedo: true, retry: true, retryDirection: 'rollback' })
    expect(viewResult({ ...r, direction: 'redo' })).toMatchObject({ canRedo: false, retry: true, retryDirection: 'redo' })
  })
})

describe('stepTime', () => {
  const at = (year: number, month: number, day: number, hour = 14): number => new Date(year, month - 1, day, hour, 32).getTime()
  const wallClock = (value: Date): string => value.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
  const time = wallClock(new Date(at(2026, 1, 2)))

  it('says the time today, and the day of anything older', () => {
    const now = at(2026, 1, 2, 23)
    expect(stepTime(at(2026, 1, 2), now)).toBe(time)
    expect(stepTime(at(2026, 1, 1), now)).toBe(`Yesterday, ${time}`)
    const olderAt = new Date(at(2025, 12, 30))
    const olderDate = olderAt.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' })
    expect(stepTime(olderAt.getTime(), now)).toBe(`${olderDate}, ${wallClock(olderAt)}`)
    const thisYearAt = new Date(at(2026, 1, 2))
    const thisYearDate = thisYearAt.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' })
    expect(stepTime(thisYearAt.getTime(), at(2026, 1, 9))).toBe(`${thisYearDate}, ${time}`)
  })

  it('knows the day before one that is an hour shorter or longer', () => {
    vi.stubEnv('TZ', 'America/New_York')
    // The clocks change on March 8 and November 1.
    for (const [month, day] of [[3, 7], [3, 8], [10, 31], [11, 1]] as const) expect(stepTime(at(2026, month, day), at(2026, month, day + 1, 0))).toContain('Yesterday')
    vi.unstubAllEnvs()
  })
})

describe('planText', () => {
  const plan = (...actions: RollbackFile['action'][]): RollbackFile[] => actions.map((action, i) => ({ path: `f${i}`, added: 0, removed: 0, action, note: '' }))
  const noted = (path: string, action: RollbackFile['action'], note: string): RollbackFile => ({ path, added: 0, removed: 0, action, note })

  it('says how many files change and names the ones that stay, with the reason each stays', () => {
    expect(planText(plan('rewound'))).toEqual({ text: 'Roll back this step? 1 file goes back to how it was before it.', changes: ['f0'] })
    expect(planText(plan('rewound', 'kept', 'rewound'))).toEqual({
      text: 'Roll back this step? 2 files go back to how they were before it. 1 file stays: f1.',
      changes: ['f0', 'f2']
    })
    expect(planText([noted('a.ts', 'rewound', ''), noted('b.ts', 'kept', 'you edited it since'), noted('c.ts', 'kept', 'open in a program')])).toEqual({
      text: 'Roll back this step? 1 file goes back to how it was before it. 2 files stay: b.ts (you edited it since) and c.ts (open in a program).',
      changes: ['a.ts']
    })
    const deleted = (...files: RollbackFile[]): string => planText(files.map((f) => (f.action === 'rewound' && f.path === 'f0' ? { ...f, note: 'will be deleted' } : f))).text
    expect(deleted(...plan('rewound', 'rewound', 'kept'))).toBe(
      'Roll back this step? 2 files go back to how they were before it. 1 of them will be deleted. 1 file stays: f2.'
    )
    expect(deleted(...plan('rewound'))).toBe('Roll back this step? 1 file goes back to how it was before it. It will be deleted.')
    expect(planText(plan('kept', 'kept'))).toEqual({ text: 'All 2 files stay: f0 and f1.', changes: [] })
    expect(planText(plan('kept')).text).toBe('The file stays: f0.')
    expect(planText([noted('a.ts', 'kept', 'you edited it since')]).text).toBe('The file stays: a.ts (you edited it since).')
  })

  it('names at most three files that stay, then a count of the rest', () => {
    const many = Array.from({ length: 5 }, (_, i) => noted(`f${i}.ts`, 'kept', `reason ${i}`))
    expect(planText([noted('go.ts', 'rewound', ''), ...many]).text).toBe(
      'Roll back this step? 1 file goes back to how it was before it. 5 files stay: f0.ts (reason 0), f1.ts (reason 1), f2.ts (reason 2) and 2 more.'
    )
  })
})
