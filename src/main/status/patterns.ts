// Text patterns that reveal what an agent is doing when it offers no other signal.
// Each pattern is checked against the last few lines of plain text the agent printed.

import type { AgentKind } from '../../shared/types'

export interface Pattern {
  re: RegExp
  /** Short reason shown to the user. */
  label: string
  /** When set, a choice row on or below the question row must match this too, so the same words quoted in code or a log do not count. */
  with?: RegExp
  /** The choice row is an OpenCode action row, checked by isActionRow rather than a regex. */
  withActionRow?: boolean
  /** A key hint rather than a question. A question still on screen wins over it. */
  hint?: boolean
  /** The question words must start their row, with only decoration before them. */
  rowStart?: boolean
  /** The row itself must be nothing but choice words and decoration, such as OpenCode's action row. */
  actionRow?: boolean
  /** Text that may follow the question match on a real dialog row, before the trailing blanks and box lines. */
  tail?: RegExp
  /** Text that may follow the choice match on a real dialog row, before the trailing blanks and box lines. */
  withTail?: RegExp
}

/** A footer that offers a key, such as "esc to cancel". It belongs to the dialog above it, not to new work. */
export const KEY_HINT_FOOTER = /esc to (?:interrupt|cancel)/i

/**
 * What may stand before a question or a choice on a real dialog row: blanks, box lines,
 * a pointer, a number, or the marker a dialog puts in front of its title.
 */
const DECOR = /[ \t\u2500-\u257f❯›>●○△⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏0-9.)]/u

/** What may stand after a question or a choice on a real dialog row: only blanks and a closing box line. */
const ROW_END = /^[ \t\u2500-\u257f]*$/u

/** True when only decoration stands before `at` in `row`. */
function decorated(row: string, at: number): boolean {
  for (let i = 0; i < at; i++) if (!DECOR.test(row[i]!)) return false
  return true
}

/**
 * Where `re` matches in `row` as a whole row between decoration: only decoration before the match,
 * and after it only `tail` (when set) plus blanks and a closing box line. Real dialog rows hold
 * nothing but the question or the choice, so prose that quotes the words does not count.
 */
function wholeRowAt(row: string, re: RegExp, tail?: RegExp): number {
  const m = re.exec(row)
  if (!m || !decorated(row, m.index)) return -1
  let rest = row.slice(m.index + m[0].length)
  if (tail) {
    const t = tail.exec(rest)
    if (!t || t.index !== 0) return -1
    rest = rest.slice(t[0].length)
  }
  return ROW_END.test(rest) ? m.index : -1
}

/** OpenCode's action row allows only blanks, pointers and box lines around its choice words. */
const ACTION_DECOR = /[ \t\u2500-\u257f❯›>●○]/u

/**
 * True when the row is nothing but OpenCode's choice words and the decoration around them.
 * After the last choice word the row may end, or go on after at least three blanks: the wide
 * layout puts the key hints (such as "⇆ select  enter confirm") on the same row, after a gap.
 */
function isActionRow(row: string): boolean {
  const words = /allow once|always allow|reject/gi
  let m: RegExpExecArray | null
  let count = 0
  let prevEnd = 0
  let lastEnd = 0
  while ((m = words.exec(row)) !== null) {
    const between = row.slice(prevEnd, m.index)
    if (!/^[ \t\u2500-\u257f❯›>●○]*$/u.test(between)) return false
    prevEnd = m.index + m[0].length
    lastEnd = prevEnd
    count++
  }
  if (count < 2) return false
  const after = row.slice(lastEnd)
  const decor = after.match(/^[ \t\u2500-\u257f❯›>●○]*/u)?.[0] ?? ''
  const rest = after.slice(decor.length)
  if (rest === '') return true
  // The wide layout: at least three blanks between the last choice word and the key hints.
  return (decor.match(/[ \t]/g) ?? []).length >= 3
}

/** The agent is asking the user something and is blocked until they answer. */
export const WAITING: Pattern[] = [
  { re: /\(y\/n\)|\[y\/N\]|\[Y\/n\]|\(yes\/no\)/i, label: 'asked a yes or no question' },
  { re: /do you want to (?:proceed|continue|make this edit|create|run|allow|apply)/i, label: 'asked to proceed' },
  { re: /allow (?:this|edits?|command|access|the tool)\b/i, label: 'asked for permission' },
  { re: /(?:needs?|requires?) (?:your )?(?:approval|permission)/i, label: 'needs approval' },
  { re: /waiting for (?:your )?(?:approval|confirmation|input)/i, label: 'waiting for input' },
  { re: /press enter to (?:continue|confirm)/i, label: 'press Enter to continue', hint: true },
  { re: /approve\?|\bapprove (?:this|the) (?:command|change|edit)/i, label: 'asked for approval' },
  // Aider: the question, its (Y)es/(N)o choices and the [Yes]: default together on one line.
  // [^?]* keeps the scan linear on a long row.
  { re: /\?\s*\(y\)es\/\(n\)o[^?]*\[(?:yes|no)\]:/i, label: 'asked a yes or no question' },
  // Codex approval dialog: the question row ends with its question mark, and a pointed, numbered
  // yes or no choice below it may be followed by the texts Codex really prints (approval_overlay.rs).
  {
    re: /would you like to (?:run|make|grant|send)\b[^?]*\?|do you want to approve network access\b[^?]*\?/i,
    label: 'asked a question',
    with: /[›>❯]\s*\d+\.\s*(?:yes|no)\b/i,
    withTail: /,[^›❯]*/i
  },
  // Codex question form: the "Question 1/2" header row, followed only by Codex's own
  // "(N unanswered)" text, and a pointed, numbered option row below it (request_user_input).
  {
    re: /question \d+\/\d+\b/i,
    label: 'asked a question',
    tail: /\s*\(\d+ unanswered\)/i,
    with: /[›>❯]\s*\d+\.\s+\S.*$/i
  },
  // Gemini and Qwen tool confirmations: the question row ends with its question mark, and its
  // "Allow once" choice below it ends the row (ToolConfirmationMessage.tsx).
  {
    re: /allow execution of\b[^?]*\?|apply this change\?|do you want to proceed\?/i,
    label: 'asked for permission',
    with: /(?:yes,?\s+)?allow once\b/i
  },
  // OpenCode permission prompt: the header row is nothing but "Permission required", and its
  // action row below it is checked by isActionRow (permission.tsx, util/permission.ts).
  { re: /permission required\b/i, label: 'asked for permission', withActionRow: true },
  // OpenCode's action row alone is enough: a long body can push the header out of the window.
  { re: /allow once|always allow|reject/i, label: 'asked for permission', actionRow: true },
  // OpenCode question form: the "Field 1 of 2 · 0/2 completed" header is the whole row (form.tsx).
  // The tabbed and single forms print no such row and are not detected.
  { re: /field \d+ of \d+\b\s*·\s*\d+\/\d+ completed/i, label: 'asked a question', rowStart: true },
  // Qwen shows this while a confirmation dialog is open, next to its waiting frame. The spinner
  // and the words share one row, so both regexes run to the end of the row. The short form still
  // matches when a narrow pane cuts the phrase (useLoadingIndicator.ts, LoadingIndicator.tsx).
  { re: /waiting for user\b.*$/i, label: 'waiting for input', with: /⠏.*$/u },
  // Qwen confirm dialogs: the question row ends with its question mark, and its confirm footer
  // below it is "Enter to confirm · Esc to cancel" (PermissionsDialog.tsx).
  {
    re: /are you sure you want to\b[^?]*\?/i,
    label: 'asked to confirm',
    with: /enter to confirm/i,
    withTail: /\s*·\s*esc to cancel/i
  }
]

/** The agent says it is busy right now. */
export const WORKING: Pattern[] = [
  { re: KEY_HINT_FOOTER, label: 'busy (shows esc to interrupt)', hint: true },
  { re: /\bworking\b.*\(\d+s/i, label: 'busy (shows a timer)' },
  { re: /\bthinking\b|\breasoning\b/i, label: 'thinking' },
  { re: /[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏✻✶✳✢·]\s+\w+(?:ing|…)/u, label: 'busy (spinner)' }
]

/** A shell prompt at the end of the output: the shell is ready for a command. */
const SHELL_PROMPT = /(?:[%$#❯➜>]\s*)$/u

/**
 * The pattern that fires with its question on row `k` of `rows`. Patterns with `with`, `rowStart`
 * or `actionRow` match the whole row between decoration, so the same words inside a sentence, a
 * bullet, a quote or a code line do not count. A paired pattern also needs its choice on that row
 * or below it, as a whole row too.
 */
export function matchWaitingAt(rows: string[], k: number): Pattern | null {
  const row = rows[k]!
  for (const p of WAITING) {
    if (p.actionRow) {
      if (isActionRow(row)) return p
      continue
    }
    if (!p.with && !p.withActionRow && !p.rowStart) {
      if (p.re.test(row)) return p
      continue
    }
    if (wholeRowAt(row, p.re, p.tail) < 0) continue
    if (!p.with && !p.withActionRow) return p
    for (let j = k; j < rows.length; j++) {
      if (p.withActionRow ? isActionRow(rows[j]!) : wholeRowAt(rows[j]!, p.with!, p.withTail) >= 0) return p
    }
  }
  return null
}

export function matchWorking(text: string): Pattern | null {
  return WORKING.find((p) => p.re.test(text)) ?? null
}

/** Work that really started again below a question: a spinner, a timer or thinking, not a key hint footer. */
export function matchBusy(text: string): Pattern | null {
  return WORKING.find((p) => !p.hint && p.re.test(text)) ?? null
}

export function looksLikeShellPrompt(agent: AgentKind, lastLine: string): boolean {
  return agent === 'shell' && SHELL_PROMPT.test(lastLine.trimEnd() + ' ')
}

/** An agent's own input prompt with nothing typed yet, for example a bare "> " line. */
export function looksLikeAgentPrompt(agent: AgentKind, lastLine: string): boolean {
  return agent !== 'shell' && /^\s*[>❯›]\s*$/u.test(lastLine)
}
