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
  /**
   * The dialog must be the last thing on the screen: below its last row only the dialog's own
   * hint footers, the agent's input prompt, or rows matching this regex may stand. A dialog
   * pasted into a finished answer has more answer text below it. `true` allows nothing extra.
   * Only the agent-specific patterns carry this; the generic ones keep main's behavior.
   */
  below?: true | RegExp
  /** The agent's input prompt may not stand below this dialog either: aider reads its answer on the prompt line itself. */
  noPromptBelow?: boolean
}

/** A footer that offers a key, such as "esc to cancel". It belongs to the dialog above it, not to new work. */
export const KEY_HINT_FOOTER = /esc to (?:interrupt|cancel)/i

/**
 * What may stand before a question or a choice on a real dialog row: blanks, box lines,
 * a pointer, or the marker a dialog puts in front of its title. Not `>`, digits or dots:
 * a quoted row ("> Apply this change?") or a numbered list item ("1. Allow once") in a
 * finished answer is prose, not a dialog row.
 */
const DECOR = /[ \t\u2500-\u257f❯›●○△⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏]/u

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
const ACTION_DECOR = /[ \t\u2500-\u257f❯›●○]/u

/**
 * True when the row is nothing but OpenCode's choice words and the decoration around them.
 * After the last choice word the row may end, or go on after at least three blanks: the wide
 * layout puts the key hints (such as "⇆ select  enter confirm") on the same row, after a gap.
 * The text after the gap must be key hints, not prose.
 */
function isActionRow(row: string): boolean {
  const words = /allow once|always allow|reject/gi
  let m: RegExpExecArray | null
  let count = 0
  let prevEnd = 0
  let lastEnd = 0
  while ((m = words.exec(row)) !== null) {
    const between = row.slice(prevEnd, m.index)
    if (!/^[ \t\u2500-\u257f❯›●○]*$/u.test(between)) return false
    prevEnd = m.index + m[0].length
    lastEnd = prevEnd
    count++
  }
  if (count < 2) return false
  const after = row.slice(lastEnd)
  const decor = after.match(/^[ \t\u2500-\u257f❯›●○]*/u)?.[0] ?? ''
  const rest = after.slice(decor.length)
  if (rest === '') return true
  // The wide layout: at least three blanks between the last choice word and the key hints.
  if ((decor.match(/[ \t]/g) ?? []).length < 3) return false
  return /(?:⇆|↑|↓|←|→|\bselect\b|\benter\b|\bconfirm\b|\besc\b|\btab\b|\bcancel\b|\binterrupt\b)/i.test(rest)
}

/** Footer rows that belong to the dialog above them, such as "esc to cancel" or "⇆ select". */
const BELOW_HINT =
  /(?:esc to (?:interrupt|cancel|close)|enter to confirm|press enter to|⇆\s*select|tab to\b|enter to submit)/i

/**
 * True when nothing but the dialog's own hint footers, its sibling rows (pattern.below) and the
 * agent's input prompt stand below row `j`. A real dialog is the last thing on the screen; a
 * dialog pasted into a finished answer has more answer text below it. Rows the terminal wrapped
 * onto the row above (continuation rows) are part of that row, not text below it.
 */
function nothingBelow(rows: string[], j: number, p: Pattern, agent: AgentKind, wrapped: boolean[]): boolean {
  for (let i = j + 1; i < rows.length; i++) {
    if (wrapped[i] === true) continue
    const row = rows[i]!
    if (row.trim() === '') continue
    if (BELOW_HINT.test(row)) continue
    if (!p.noPromptBelow && looksLikeAgentPrompt(agent, row)) continue
    if (typeof p.below === 'object' && p.below.test(row)) continue
    return false
  }
  return true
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
  // Aider: the question, its (Y)es/(N)o choices and the [Yes]: default together on one line,
  // which is the last line on the screen (io.py confirm_ask). The row may go on with the answer
  // the user is typing. [^?]* keeps the scan linear on a long row. The pattern is anchored at
  // the row start, refuses the markers a list or a quote puts in front (a real prompt begins
  // with its question), and nothing but hints or the input prompt may stand below it, so the
  // same words quoted in a sentence, a list or a code block of a finished answer do not count.
  {
    re: /^\s*(?![-*>]|\d+[.)])\S[^?]*\?\s*\(y\)es\/\(n\)o[^?]*\[(?:yes|no)\]:/i,
    label: 'asked a yes or no question',
    rowStart: true,
    tail: /^\s*(?:yes|no|y|n|s|d|a|all|skip)?\s*$/i,
    below: true,
    noPromptBelow: true
  },
  // Codex approval dialog: the question row ends with its question mark, and a pointed, numbered
  // yes or no choice below it may be followed by the texts Codex really prints (approval_overlay.rs).
  // Below the choices only further numbered choices and the footer may stand.
  {
    re: /would you like to (?:run|make|grant|send)\b[^?]*\?|do you want to approve network access\b[^?]*\?/i,
    label: 'asked a question',
    with: /[›>❯]\s*\d+\.\s*(?:yes|no)\b/i,
    withTail: /,[^›❯]*/i,
    below: /^\s*[›❯]?\s*\d+\.\s/
  },
  // Codex question form: the "Question 1/2" header row, followed only by Codex's own
  // "(N unanswered)" text, and a pointed, numbered option row below it (request_user_input).
  {
    re: /question \d+\/\d+\b/i,
    label: 'asked a question',
    tail: /\s*\(\d+ unanswered\)/i,
    with: /[›>❯]\s*\d+\.\s+\S.*$/i,
    below: /^\s*[›❯]?\s*\d+\.\s/
  },
  // Gemini and Qwen tool confirmations: the question row ends with its question mark, and its
  // "Allow once" choice below it ends the row (ToolConfirmationMessage.tsx). Below the first
  // choice only the dialog's own further choice rows may stand.
  {
    re: /allow execution of\b[^?]*\?|apply this change\?|do you want to proceed\?/i,
    label: 'asked for permission',
    with: /(?:yes,?\s+)?allow once\b/i,
    below: /^\s*(?:allow|yes|no|always)\b/i
  },
  // OpenCode permission prompt: the header row is nothing but "Permission required", and its
  // action row below it is checked by isActionRow (permission.tsx, util/permission.ts). The
  // action row is the last row of the dialog; only its hint footer may follow.
  { re: /permission required\b/i, label: 'asked for permission', withActionRow: true, below: true },
  // OpenCode's action row alone is enough: a long body can push the header out of the window.
  { re: /allow once|always allow|reject/i, label: 'asked for permission', actionRow: true, below: true },
  // OpenCode question form: the "Field 1 of 2 · 0/2 completed" header is the whole row (form.tsx),
  // with the form's own field rows below it. A code fence below the header means the words sit
  // inside a code block of a finished answer. The tabbed and single forms print no such row and
  // are not detected.
  {
    re: /field \d+ of \d+\b\s*·\s*\d+\/\d+ completed/i,
    label: 'asked a question',
    rowStart: true,
    below: /^(?!\s*```)/
  },
  // Qwen shows this while a confirmation dialog is open, next to its waiting frame. The spinner
  // and the words share one row, and the row may be cut at the pane edge, so the tail allows the
  // rest of the word "confirmation" and the ellipsis (useLoadingIndicator.ts, LoadingIndicator.tsx).
  // The line is the last row on the screen while the dialog is open.
  {
    re: /waiting for user\b/i,
    label: 'waiting for input',
    tail: /^\s*(?:conf\w{0,9})?(?:\s*\.\.\.)?\s*$/i,
    with: /⠏.*$/u,
    below: true
  },
  // Qwen confirm dialogs: the question row ends with its question mark, and its confirm footer
  // below it is "Enter to confirm · Esc to cancel" (PermissionsDialog.tsx). The footer is the
  // last row of the dialog.
  {
    re: /are you sure you want to\b[^?]*\?/i,
    label: 'asked to confirm',
    with: /enter to confirm/i,
    withTail: /\s*·\s*esc to cancel/i,
    below: true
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
 * or below it, as a whole row too. Patterns with `below` additionally require the dialog to be
 * the last thing on the screen, so a dialog pasted into an answer with text below it stays quiet.
 * `wrapped` marks the rows the terminal continues onto the row above; they are not text below.
 */
export function matchWaitingAt(
  rows: string[],
  k: number,
  agent: AgentKind = 'shell',
  wrapped: boolean[] = []
): Pattern | null {
  const row = rows[k]!
  for (const p of WAITING) {
    if (p.actionRow) {
      if (isActionRow(row) && (!p.below || nothingBelow(rows, k, p, agent, wrapped))) return p
      continue
    }
    if (!p.with && !p.withActionRow && !p.rowStart) {
      if (p.re.test(row)) return p
      continue
    }
    if (wholeRowAt(row, p.re, p.tail) < 0) continue
    if (!p.with && !p.withActionRow) {
      if (!p.below || nothingBelow(rows, k, p, agent, wrapped)) return p
      continue
    }
    for (let j = k; j < rows.length; j++) {
      if (p.withActionRow ? isActionRow(rows[j]!) : wholeRowAt(rows[j]!, p.with!, p.withTail) >= 0) {
        if (!p.below || nothingBelow(rows, j, p, agent, wrapped)) return p
        break
      }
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
