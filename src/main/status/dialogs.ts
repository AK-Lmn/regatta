// The questions agents draw on the screen and wait on until somebody answers.
//
// While such a dialog is open it takes the place of the agent's input box, so it is the last thing on the
// screen. That tells it from an answer that only talks about one: below an answer stands the input box.
// So every rule here starts at the lowest row and wants whole rows, never words inside a sentence. When in
// doubt it says nothing, and the patterns in patterns.ts decide as before.
//
// The rows are those of the released sources:
//   Codex 0.180.0        codex-rs/tui/src/bottom_pane (approval_overlay.rs, request_user_input)
//   Gemini CLI 0.74.1    packages/cli/src/ui/components/messages/ToolConfirmationMessage.tsx
//   Qwen Code 0.32.0     the same file, and components/LoadingIndicator.tsx
//   OpenCode 2.6.7       packages/tui/src/routes/session/permission.tsx and form.tsx
//   Aider 0.86.2         aider/io.py, confirm_ask
//
// The first screens, what an agent asks before it takes its first prompt, come from the same releases:
//   Codex 0.180.0        codex-rs/tui/src/onboarding (trust_directory.rs, auth.rs, gcp.rs, gateway.rs,
//                        bedrock_tests.rs) and the snapshots in codex-rs/tui/src/onboarding/snapshots,
//                        tag rust-v0.180.0
//   Gemini CLI 0.74.1    packages/cli/src/ui/auth/AuthDialog.tsx, components/FolderTrustDialog.tsx,
//                        components/ThemeDialog.tsx and their own test snapshots, tag v0.74.1
//   Qwen Code 0.32.0     the same files (its auth hint stands at AuthDialog.tsx:167), tag v0.32.0
// Agents whose source is not public (Claude Code, Cursor, Amp, Grok) get no rows of their own here;
// choiceListWaits below covers an unknown first screen while a pane is still starting.

import type { AgentKind } from '../../shared/types'

export interface Dialog {
  /** Short reason shown to the user. */
  label: string
  /** What stands on the screen, without the pointer and a typed answer. Another question has another text. */
  text: string
}

const PERMISSION = 'asked for permission'
const QUESTION = 'asked a question'

/** A row that only draws the frame around a dialog, or the scroll bar beside it, which can end in half a cell. */
const FRAME = /^[\s\u2500-\u257f█▀▄]*$/u
/** One choice of a numbered list, with the pointer in front of the chosen one. */
const CHOICE = /^\s*([●›❯]?)\s*(\d+)\. (\S.*)$/u
/** How the choices of a Gemini or Qwen confirmation begin. The last one always says no. */
const CONFIRMATION = /^(?:yes|no|allow|always allow|modify with|switch to)\b/i

/** Without the left and right line of a frame. */
const unframed = (row: string): string => row.replace(/^\s*[│┃]/u, '').replace(/[│┃]?[█▀▄]?\s*$/u, '').trimEnd()

/** Gemini and Qwen: "● 1. Allow once" down to "3. No, suggest changes (esc)", at the very end. */
function confirmation(rows: string[]): boolean {
  let i = rows.length - 1
  while (i >= 0 && FRAME.test(rows[i]!)) i--
  let next = 0
  let count = 0
  let pointers = 0
  for (; i >= 0; i--) {
    const choice = CHOICE.exec(unframed(rows[i]!))
    if (!choice) return false
    const n = Number(choice[2])
    const words = choice[3]!
    if (count === 0 ? !/^no\b/i.test(words) : n !== next || !CONFIRMATION.test(words)) return false
    if (choice[1]) pointers++
    count++
    next = n - 1
    if (n === 1) break
  }
  return count > 1 && pointers === 1
}

/** Qwen shows this frame of its spinner, standing still, while it waits. A narrow pane cuts the words. */
const QWEN_WAITS = /^\s*⠏ (Waiting for user c[a-z]*)(?:\.{1,3}|…)?\s*$/u
const qwenWaits = (row: string): boolean => 'Waiting for user confirmation'.startsWith(QWEN_WAITS.exec(row)?.[1] ?? '-')

const CODEX_CONFIRM = /^\s*Press \S+ to confirm or \S+ to (?:cancel|go back)(?: or \S+ to open thread)?\s*$/
const CODEX_TIP =
  /^(?:option \d+\/\d+|tab to add notes|tab or esc to clear notes|.{1,12} to submit (?:answer|all)|←\/→ to navigate questions|.{1,20} change question|.{1,12} to interrupt)$/u

/** The key hints under the questions Codex asks. In a narrow pane they take several rows. */
function codexForm(rows: string[]): boolean {
  for (let i = rows.length - 1; i >= 0; i--) {
    const tips = rows[i]!.trim().split(' | ')
    if (!tips.every((tip) => CODEX_TIP.test(tip))) return false
    if (tips.some((tip) => / to submit (?:answer|all)$/.test(tip))) return true
  }
  return false
}

/** The choices of an OpenCode permission and its key hints, on one row or, in a narrow pane, on two. */
const OPENCODE_PERMISSION =
  /^[\s\u2500-\u257f]*(?:(?:Allow once|Always allow|Reject|Confirm|Cancel)\s{2,})*(?:\S+ (?:fullscreen|minimize)\s+)?⇆ select\s+enter confirm\s*$/u
/** The key hints where OpenCode asks why a permission was rejected. In a wide pane they stand behind the answer. */
const OPENCODE_REASON = /^(?:[\s\u2500-\u257f]*|\s*┃.*\s{2,})enter confirm\s+esc cancel\s*$/u
/** The key hints under the forms of OpenCode. An error may stand behind them. */
const OPENCODE_FORM =
  /^[\s\u2500-\u257f]*(?:⇆ tab\s+)?(?:↑↓ (?:select|scroll)\s+)?enter (?:submit|confirm|toggle|done|edit|continue|open link|I finished)\s+(?:c copy\s+)?esc (?:dismiss|close)(?:\s{3,}\S.*)?\s*$/u

/**
 * Aider asks on one line and reads the answer on the same one. It has no input box while an answer comes in,
 * so any other line can be the lowest one for a moment. Only its own questions count, from the start of the row.
 */
const AIDER_QUESTIONS = [
  'Create new file',
  "No files matched '.+'\\. Do you want to create .+",
  'Allow edits to file that has not been added to the chat',
  'Edit the files',
  'Add (?:file|URL|command output|[\\d.]+k tokens of command output) to the chat',
  'Add .+ to \\.gitignore \\(recommended\\)',
  'Run (?:shell commands?|pip install)',
  'Install playwright',
  'Attempt to fix (?:lint|test) errors',
  'Fix lint errors in .+',
  'Try to proceed anyway',
  "No git repo found, create one to track aider's changes \\(recommended\\)",
  'Login to OpenRouter or create a free account',
  'Allow collection of anonymous analytics to help improve aider',
  'Open (?:documentation )?url for more info',
  'Open documentation about edit formats',
  "Would you like to see what's new in this version"
]
const AIDER_ASKS = new RegExp(
  `^(?:${AIDER_QUESTIONS.join('|')})\\? \\(Y\\)es/\\(N\\)o(?:/\\(A\\)ll)?(?:/\\(S\\)kip all)?(?:/\\(D\\)on't ask again)?` +
    ` \\[(?:Yes|No)\\]:([ \\w']{0,14})$`,
  'i'
)

// First screens: what an agent asks before it takes its first prompt. Same rules as above: every rule
// starts at the lowest row and wants whole rows, never words inside a sentence.

/** The key hint under the Codex folder trust screen, as the lowest row (trust_directory.rs, 0.180.0). */
const CODEX_TRUST_HINT = /^enter continue(?: and create sandbox)? · esc (?:quit|back|cancel)(?: · ⌃c quit)?$/u
/** The key hints under the Codex screens that read a text answer (auth.rs, gcp.rs, gateway.rs). */
const CODEX_TEXT_HINTS = [/^enter set up · esc back$/u, /^tab move · enter next\/save · esc back$/u]
/** The key hints under the Codex screens that wait for a key (auth.rs, onboarding_screen.rs, gateway.rs). */
const CODEX_WAIT_HINTS = [
  /^Press enter to continue$/u,
  /^Press esc to go back$/u,
  /^Press enter to use as default or esc to go back$/u,
  /^Press esc to cancel$/u,
  /^Press Ctrl\+C to quit\.$/u
]

/** The first screens of Codex 0.180.0 (codex-rs/tui/src/onboarding), or null. */
function codexFirstScreen(rows: string[]): string | null {
  const filled = rows.map((r) => r.trim()).filter((r) => r.length > 0)
  const last = filled[filled.length - 1] ?? ''
  const before = filled[filled.length - 2] ?? ''
  // A narrow pane wraps a hint onto two rows, so read the last row and the last pair together.
  const tails = [last, `${before} ${last}`.trim()]
  const hinted = (res: RegExp[]): boolean => res.some((re) => tails.some((t) => re.test(t)))
  // Every first screen draws a pointer on the choice it waits on. Without one above the hint, the
  // rows are an answer that only quotes a hint, and patterns.ts decides as before.
  const pointed = filled.some((r) => /^[>›❯●]\s*\S/u.test(r))
  if (!pointed) return null
  if (hinted([CODEX_TRUST_HINT])) return 'asked to trust this folder'
  if (last === 'Press esc to go back' && before === 'Press enter to save') return 'asked for a text answer'
  if (hinted(CODEX_TEXT_HINTS)) return 'asked for a text answer'
  if (hinted(CODEX_WAIT_HINTS)) {
    return filled.some((r) => /Sign in/i.test(r)) ? 'asked to sign in' : QUESTION
  }
  return null
}

/** The bottom row of the round frame Gemini CLI and Qwen Code draw their first-run questions in. */
const ROUND_FRAME_BOTTOM = /^╰[─\s]*╯$/u
/** The footer under a select list of Gemini CLI or Qwen Code (AuthDialog.tsx, ThemeDialog.tsx). */
const SELECT_FOOTER = /^\(Use Enter to (?:select|apply scope)/u

/** The first screens of Gemini CLI 0.74.1 and Qwen Code 0.32.0 (packages/cli/src/ui), or null. */
function framedFirstScreen(rows: string[]): string | null {
  const cols = rows.map((r) => unframed(r).trim()).filter((r) => r.length > 0)
  const last = cols[cols.length - 1] ?? ''
  // The dialog must be the last thing on the screen: its frame bottom or its select footer is the
  // lowest row. Below an answer stands the input box instead, and then none of this may hold.
  if (!ROUND_FRAME_BOTTOM.test(last) && !SELECT_FOOTER.test(last)) return null
  // Markers that are whole rows of the agents' own sources and name the screen on their own.
  if (cols.some((r) => /Terms of Services and Privacy Notice/.test(r))) return 'asked to sign in'
  if (cols.some((r) => /Enter to select, ↑↓ to navigate/.test(r))) return 'asked to sign in'
  if (cols.some((r) => /^[●›❯>]?\s*\d+\.\s*Trust folder \(/u.test(r))) return 'asked to trust this folder'
  if (cols.some((r) => /Tab to configure scope/.test(r))) return 'asked to choose a theme'
  if (cols.some((r) => SELECT_FOOTER.test(r))) return QUESTION
  return null
}

/** One choice of a numbered list at the lowest rows; the pointer marks the chosen one. */
const GATE_CHOICE = /^\s*([●›❯>]?)\s*(\d+)\.\s+(\S.*)$/u
/** Rows that may stand below a waiting choice list: key hints, never an answer or an input box. */
const KEY_HINT = /(?:\benter\b|\besc\b|\bescape\b|\btab\b|⇆|↑|↓|⌃)/iu

/**
 * Are the lowest rows a choice list somebody must answer: two or more neighbouring numbered choices
 * with the pointer on exactly one of them, and only frame rows and key hints below them. A list inside
 * an answer has no pointer, and a welcome text above an input box has the input box below the list,
 * so neither blocks. Used while a pane is still starting, for first screens nobody knows.
 */
export function choiceListWaits(rows: string[]): boolean {
  const filled = rows.filter((r) => r.trim().length > 0)
  let i = filled.length - 1
  while (i >= 0 && (FRAME.test(filled[i]!) || KEY_HINT.test(unframed(filled[i]!).trim()))) i--
  let count = 0
  let pointers = 0
  let next = -1
  for (; i >= 0; i--) {
    const choice = GATE_CHOICE.exec(unframed(filled[i]!).trim())
    if (!choice) break
    const n = Number(choice[2])
    if (next === -1) next = n - 1
    else if (n !== next) return false
    next = n - 1
    if (choice[1]) pointers++
    count++
  }
  return count >= 2 && pointers === 1
}

/** The question the agent waits on, from the lowest rows of its screen that are not blank, or null. */
export function openDialog(agent: AgentKind, rows: string[]): Dialog | null {
  const last = rows[rows.length - 1]
  if (last === undefined) return null
  let label: string | null = null
  let typed = 0
  switch (agent) {
    case 'codex':
      if (CODEX_CONFIRM.test(last)) label = PERMISSION
      else if (codexForm(rows)) label = QUESTION
      else label = codexFirstScreen(rows)
      break
    case 'gemini':
      if (confirmation(rows)) label = PERMISSION
      else label = framedFirstScreen(rows)
      break
    case 'qwen':
      if (qwenWaits(last) || confirmation(rows)) label = PERMISSION
      else label = framedFirstScreen(rows)
      break
    case 'opencode':
      if (OPENCODE_PERMISSION.test(last) || OPENCODE_REASON.test(last)) label = PERMISSION
      else if (OPENCODE_FORM.test(last)) label = QUESTION
      break
    case 'aider': {
      const asks = AIDER_ASKS.exec(last)
      if (asks) {
        label = 'asked a yes or no question'
        typed = asks[1]!.length
      }
      break
    }
  }
  if (label === null) return null
  const text = rows.join('\n')
  return { label, text: text.slice(0, text.length - typed).replace(/[●›❯]/gu, ' ') }
}
