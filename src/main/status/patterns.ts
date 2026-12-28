// Text patterns that reveal what an agent is doing when it offers no other signal.
// Each pattern is checked against the last few lines of plain text the agent printed.

import type { AgentKind } from '../../shared/types'

export interface Pattern {
  re: RegExp
  /** Short reason shown to the user. */
  label: string
  /** When set, some line on screen must match this too, so the same words quoted in code or a log do not count. */
  with?: RegExp
  /** A key hint rather than a question. A question still on screen wins over it. */
  hint?: boolean
}

/** A footer that offers a key, such as "esc to cancel". It belongs to the dialog above it, not to new work. */
export const KEY_HINT_FOOTER = /esc to (?:interrupt|cancel)/i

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
  { re: /\?\s*\(y\)es\/\(n\)o[^\n]*\[(?:yes|no)\]:/i, label: 'asked a yes or no question' },
  // Codex approval dialog: the question and its numbered yes and no choices together.
  {
    re: /would you like to (?:run|make|grant|send)\b|do you want to approve network access/i,
    label: 'asked a question',
    with: /^\s*[›>]?\s*\d+\.\s+(?:yes|no)\b/im
  },
  // Codex question form: the "Question 1/2" header and its submit hint together.
  { re: /question \d+\/\d+\b/i, label: 'asked a question', with: /to submit (?:answer|all)\b/i },
  // Gemini and Qwen tool confirmations: the question and the "Allow once" choice together.
  { re: /allow execution of\b|apply this change\?/i, label: 'asked for permission', with: /allow once/i },
  // OpenCode permission prompt: the header and its choices together.
  { re: /permission required\b/i, label: 'asked for permission', with: /allow once|always allow/i },
  // OpenCode question form: the "Field 1 of 2" line and its progress or Submit tab together.
  { re: /field \d+ of \d+\b/i, label: 'asked a question', with: /\d+\/\d+ completed|\bsubmit\b/i },
  // Qwen shows this while a confirmation dialog is open, next to its waiting frame.
  { re: /waiting for user confirmation/i, label: 'waiting for input', with: /⠏/u },
  // Qwen confirm dialogs: the question and its confirm footer together.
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

export function matchWaiting(text: string, screen: string = text): Pattern | null {
  return WAITING.find((p) => p.re.test(text) && (!p.with || p.with.test(screen))) ?? null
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
