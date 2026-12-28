// What the Checkpoints panel offers for a step, decided from the state the engine reports.

import { leftOutFiles, leftOutSentence } from '@shared/checkpoints'
import type { CheckpointStep, HeldFiles, RollbackFile, RollbackResult } from '@shared/checkpoints'

export interface StepView {
  /** Why the engine would refuse to roll this step back or redo it, with a short heading. */
  blocked: { heading: string; text: string } | null
  /** A roll back can be requested. */
  canRollback: boolean
  /** A partly applied operation can be run again to finish it, in the same direction. */
  canRetry: boolean
  /** The direction Retry continues. */
  retryDirection: 'rollback' | 'redo' | null
  canRedo: boolean
  /** Shown while a roll back is half done. */
  partialNote: string | null
}

/** What this turn changed but its checkpoint does not hold. Quiet when all of it is only over the size limit. */
export function leftOutNote(step: CheckpointStep): { text: string; quiet: boolean } | null {
  const files = leftOutFiles(step)
  // A blocked step is never rolled back, and it says itself why.
  if (!files || step.unprotected || step.failed || step.shared || step.blockedReason) return null
  return {
    text: leftOutSentence(files, 'A roll back'),
    quiet: step.skipped!.every((s) => !s.changed || s.kind === 'size')
  }
}

const some = (files: number): string => (files === 1 ? 'one of the files' : `${files} of the files`)

function waitingText(held: HeldFiles | undefined): string {
  if (!held) return 'Retry to roll back the rest too.'
  const { files, label, several } = held
  const who = several ? `${files} of the files were changed by later steps, the newest "${label}".` : `"${label}" changed ${some(files)} later.`
  return `${who} Roll that step back first, then Retry.`
}

function stayingText({ files, label, several }: HeldFiles): string {
  const stay = files === 1 ? 'it stays as it is' : 'they stay as they are'
  if (label === undefined) return `A later step that is not kept any more changed ${some(files)}, so ${stay}.`
  if (several) return `${files} of the files were changed by later steps that cannot be rolled back, the newest "${label}", so ${stay}.`
  return `"${label}" changed ${some(files)} later and cannot be rolled back, so ${stay}.`
}

export function viewStep(step: CheckpointStep): StepView {
  let blocked: StepView['blocked'] = null
  if (step.unprotected) {
    blocked = { heading: 'Not protected', text: step.blockedReason ?? `This turn is not protected: ${step.unprotected}` }
  } else if (step.failed) {
    blocked = { heading: 'Checkpoint failed', text: step.blockedReason ?? step.failed }
  } else if (step.shared) {
    blocked = { heading: 'Shared folder', text: step.blockedReason ?? 'Another agent worked in this folder at the same time, so this step cannot be rolled back.' }
  } else if (step.blockedReason) {
    blocked = { heading: 'Cannot roll back', text: step.blockedReason }
  }
  if (blocked) return { blocked, canRollback: false, canRetry: false, retryDirection: null, canRedo: false, partialNote: null }
  if (!step.rolledBack && step.partial === true) {
    // A roll back that failed before changing anything: Retry is the way forward, with nothing to redo.
    return {
      blocked: null,
      canRollback: false,
      canRetry: true,
      retryDirection: 'rollback',
      canRedo: false,
      partialNote: 'Nothing was rolled back yet: some files could not be changed. Retry to try again.'
    }
  }
  if (step.rolledBack && step.partial !== true && (step.waiting || step.staying)) {
    const waiting = step.waiting ?? 0
    return {
      blocked: null,
      canRollback: false,
      canRetry: waiting > 0,
      retryDirection: waiting > 0 ? 'rollback' : null,
      canRedo: true,
      partialNote: ['Partly rolled back.', ...(waiting > 0 ? [waitingText(step.waitsFor)] : []), ...(step.staying ?? []).map(stayingText)].join(' ')
    }
  }
  const partial = step.rolledBack && step.partial === true
  const direction = step.partialDirection ?? 'rollback'
  if (partial && direction === 'redo') {
    // A redo stopped halfway: Retry finishes it, Roll back undoes what it restored.
    return {
      blocked: null,
      canRollback: true,
      canRetry: true,
      retryDirection: 'redo',
      canRedo: false,
      partialNote: 'Redo is only partly done: some files could not be changed. Retry to finish it, or Roll back to undo it.'
    }
  }
  return {
    blocked: null,
    canRollback: !step.rolledBack,
    canRetry: partial,
    retryDirection: partial ? 'rollback' : null,
    canRedo: step.rolledBack,
    partialNote: partial ? 'Partly rolled back: some files could not be changed. Retry to finish it, or Redo to put them back.' : null
  }
}

/** "14:32" today, "Yesterday, 14:32", then "Mon, Dec 21, 14:32" as this computer writes dates. */
export function stepTime(ms: number, now: number): string {
  const at = new Date(ms)
  const time = at.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
  const day = new Date(now)
  if (at.toDateString() === day.toDateString()) return time
  const thisYear = at.getFullYear() === day.getFullYear()
  day.setDate(day.getDate() - 1)
  if (at.toDateString() === day.toDateString()) return `Yesterday, ${time}`
  const date = at.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric', ...(thisYear ? {} : { year: 'numeric' }) })
  return `${date}, ${time}`
}

/** Names the files a roll back would leave, each with the reason it stays, up to three then a count. */
function keptSentence(kept: RollbackFile[]): string {
  const shown = kept.slice(0, 3)
  const names = shown.map((f) => (f.note ? `${f.path} (${f.note})` : f.path))
  const last = kept.length > shown.length ? `${kept.length - shown.length} more` : names.length > 1 ? names.pop()! : null
  const text = last === null ? names[0]! : `${names.join(', ')} and ${last}`
  return kept.length === 1 ? ` 1 file stays: ${text}.` : ` ${kept.length} files stay: ${text}.`
}

/** What the confirmation says about the plan the engine made: how many files change, and which stay and why. */
export function planText(files: RollbackFile[]): { text: string; changes: string[] } {
  const changes = files.filter((f) => f.action !== 'kept').map((f) => f.path)
  const kept = files.filter((f) => f.action === 'kept')
  if (changes.length === 0) {
    if (kept.length === 0) return { text: 'No files would change.', changes }
    const shown = kept.slice(0, 3)
    const names = shown.map((f) => (f.note ? `${f.path} (${f.note})` : f.path))
    const last = kept.length > shown.length ? `${kept.length - shown.length} more` : names.length > 1 ? names.pop()! : null
    const text = last === null ? names[0]! : `${names.join(', ')} and ${last}`
    return { text: kept.length === 1 ? `The file stays: ${text}.` : `All ${kept.length} files stay: ${text}.`, changes }
  }
  const go = changes.length === 1 ? '1 file goes back to how it was before it.' : `${changes.length} files go back to how they were before it.`
  const deleted = files.filter((f) => f.action !== 'kept' && f.note === 'will be deleted').length
  const gone = deleted === 0 ? '' : deleted < changes.length ? ` ${deleted} of them will be deleted.` : deleted === 1 ? ' It will be deleted.' : ' All of them will be deleted.'
  const rest = kept.length === 0 ? '' : keptSentence(kept)
  return { text: `Roll back this step? ${go}${gone}${rest}`, changes }
}

/** The badge text for a file in a result: the engine's own note, never a guess. */
export function fileLabel(file: RollbackFile): string {
  if (file.action === 'rewound') return file.note || 'rewound'
  if (file.action === 'restored') return 'restored'
  if (file.error) return file.note || 'could not be written'
  if (file.note === 'rolled back already') return file.note
  return `kept: ${file.note || 'you edited it since'}`
}

export interface ResultView {
  /** The request was refused: show only this, with no file badges, no Redo and no "not touched" line. */
  refusal: string | null
  showFiles: boolean
  canRedo: boolean
  retry: boolean
  /** The direction Retry continues: the operation that produced this result. */
  retryDirection: 'rollback' | 'redo'
}

export function viewResult(result: RollbackResult): ResultView {
  if (result.refused) return { refusal: result.refused, showFiles: false, canRedo: false, retry: false, retryDirection: result.direction ?? 'rollback' }
  const failed = result.files.some((f) => f.error) || !result.verified
  const rewound = result.files.some((f) => f.action === 'rewound' || f.action === 'restored')
  const direction = result.direction ?? 'rollback'
  // After a redo, "Redo" would do nothing; the way back is a roll back, offered from the step itself.
  return { refusal: null, showFiles: true, canRedo: rewound && direction === 'rollback', retry: failed, retryDirection: direction }
}
