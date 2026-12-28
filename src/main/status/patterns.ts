// Text patterns that reveal what an agent is doing when it offers no other signal.
// Each pattern is checked against the last few lines of plain text the agent printed.

import type { AgentKind } from '../../shared/types'

export interface Pattern {
  re: RegExp
  /** Short reason shown to the user. */
  label: string
  /** When set, a choice row on or below the question row must match this too, so the same words quoted in code or a log do not count. */
  with?: RegExp
  /** A key hint rather than a question. A question still on screen wins over it. */
  hint?: boolean
  /** The question words must start their row, with only decoration before them. */
  rowStart?: boolean
  /** The row itself must be nothing but choice words and decoration, such as OpenCode's action row. */
  actionRow?: boolean
}

/** A footer that offers a key, such as "esc to cancel". It belongs to the dialog above it, not to new work. */
export const KEY_HINT_FOOTER = /esc to (?:interrupt|cancel)/i

/**
 * What may stand before a question or a choice on a real dialog row: blanks, box lines,
 * a pointer, a number, or the marker a dialog puts in front of its title.
 */
const DECOR = /[ \t\u2500-\u257f❯›>●○•△⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏0-9.)]/u

/** True when only decoration stands before `at` in `row`. */
function decorated(row: string, at: number): boolean {
  for (let i = 0; i < at; i++) if (!DECOR.test(row[i]!)) return false
  return true
}

/** Where `re` first matches in `row`, when only decoration stands before the match; otherwise -1. */
function decoratedAt(row: string, re: RegExp): number {
  const at = row.search(re)
  return at >= 0 && decorated(row, at) ? at : -1
}

/** OpenCode's action row allows only blanks, pointers and box lines around its choice words. */
const ACTION_DECOR = /[ \t\u2500-\u257f❯›>●○•]/u
const ACTION_WORDS = /^(?:allowonce|alwaysallow|reject)+$/i

/** True when the row is nothing but OpenCode's choice words and the decoration around them. */
function isActionRow(row: string): boolean {
  let rest = ''
  for (const ch of row) if (!ACTION_DECOR.test(ch)) rest += ch
  return (rest.match(/allowonce|alwaysallow|reject/gi) ?? []).length >= 2 && ACTION_WORDS.test(rest)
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
  // Codex approval dialog: the question row and a pointed, numbered yes or no choice below it.
  {
    re: /would you like to (?:run|make|grant|send)\b|do you want to approve network access/i,
    label: 'asked a question',
    with: /[›>❯]\s*\d+\.\s*(?:yes|no)\b/i
  },
  // Codex question form: the "Question 1/2" header row and a pointed, numbered option row below it.
  { re: /question \d+\/\d+\b/i, label: 'asked a question', with: /[›>❯]\s*\d+\.\s+\S/i },
  // Gemini and Qwen tool confirmations: the question row and its "Allow once" choice below it.
  { re: /allow execution of\b|apply this change\?/i, label: 'asked for permission', with: /(?:yes,?\s+)?allow once/i },
  // OpenCode permission prompt: the header row and its action row below it.
  { re: /permission required\b/i, label: 'asked for permission', with: /allow once|always allow/i },
  // OpenCode's action row alone is enough: a long body can push the header out of the window.
  { re: /allow once|always allow|reject/i, label: 'asked for permission', actionRow: true },
  // OpenCode question form: the "Field 1 of 2 · 0/2 completed" header starts its row.
  { re: /field \d+ of \d+\b\s*·\s*\d+\/\d+ completed/i, label: 'asked a question', rowStart: true },
  // Qwen shows this while a confirmation dialog is open, next to its waiting frame. The short
  // form still matches when a narrow pane cuts the phrase.
  { re: /waiting for user\b/i, label: 'waiting for input', with: /⠏/u },
  // Qwen confirm dialogs: the question row and its confirm footer below it.
  { re: /are you sure you want to\b/i, label: 'asked to confirm', with: /enter to confirm/i }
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
 * The pattern that fires with its question on row `k` of `rows`. A paired pattern also needs its
 * choice on that row or below it, on a row where only decoration stands before the choice words,
 * so the same words inside a sentence, a bullet, a quote or a code line do not count.
 */
export function matchWaitingAt(rows: string[], k: number): Pattern | null {
  const row = rows[k]!
  for (const p of WAITING) {
    if (p.actionRow) {
      if (isActionRow(row)) return p
      continue
    }
    if (!p.with && !p.rowStart) {
      if (p.re.test(row)) return p
      continue
    }
    if (decoratedAt(row, p.re) < 0) continue
    if (!p.with) return p
    for (let j = k; j < rows.length; j++) {
      if (decoratedAt(rows[j]!, p.with) >= 0) return p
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
