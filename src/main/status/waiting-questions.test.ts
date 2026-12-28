import { describe, expect, it } from 'vitest'
import type { AgentKind, SignalSource } from '../../shared/types'
import { StatusTracker } from './tracker'

// Whole screens as the released agents draw them, copied from the sources linked beside each
// case. The tracker reads the eight lowest nonblank rows, so screens here stay within that.
// Working and idle screens are invented; every question screen copies its agent's own words.
//
// Codex 0.180.0 (rust-v0.180.0):
//   codex-rs/tui/src/bottom_pane/approval_overlay.rs (titles, options, footer)
//   codex-rs/tui/src/bottom_pane/popup_consts.rs (accept_cancel_hint_line)
//   codex-rs/tui/src/chatwidget/snapshots/...approval_modal_exec.snap (rendered screen)
//   codex-rs/tui/src/bottom_pane/request_user_input/mod.rs (question form, footer tips)
//   https://github.com/openai/codex/tree/rust-v0.180.0/codex-rs/tui/src/bottom_pane
// Gemini CLI 0.74.1 (v0.74.1):
//   packages/cli/src/ui/components/messages/ToolConfirmationMessage.tsx (questions, choices)
//   https://github.com/google-gemini/gemini-cli/tree/v0.74.1/packages/cli/src/ui/components/messages
// OpenCode 2.6.7 (v2.6.7):
//   packages/tui/src/routes/session/permission.tsx (Permission required, SessionQuestion)
//   packages/tui/src/util/permission.ts (Allow once, Always allow, Reject)
//   packages/tui/src/routes/session/form.tsx (Field 1 of 2, completed, Submit)
//   https://github.com/anomalyco/opencode/tree/v2.6.7/packages/tui/src
// Qwen Code 0.32.0 (v0.32.0):
//   packages/cli/src/ui/components/messages/ToolConfirmationMessage.tsx (Apply this change?,
//     Allow execution of:, Do you want to proceed?, Yes allow once)
//   packages/cli/src/ui/hooks/useLoadingIndicator.ts (Waiting for user confirmation...)
//   packages/cli/src/ui/components/LoadingIndicator.tsx (waiting frame, esc to cancel)
//   packages/cli/src/ui/components/PermissionsDialog.tsx (Are you sure..., Enter to confirm)
//   https://github.com/QwenLM/qwen-code/tree/v0.32.0/packages/cli/src/ui
// Aider 0.86.2 (v0.86.2):
//   aider/io.py confirm_ask (questions, (Y)es/(N)o options, [Yes]: default)
//   aider/coders/base_coder.py (Create new file?, Run shell command?, Add URL to the chat?)
//   https://github.com/Aider-AI/aider/tree/v0.86.2/aider
// Claude Code hooks (https://code.claude.com/docs/en/hooks):
//   Notification input carries message and notification_type; auth_success means
//   "Authentication completes", permission_prompt means a tool use needs approval.

/** The codex exec approval dialog, from the rendered snapshot approval_modal_exec.snap. */
const CODEX_DIALOG = `  Would you like to run the following command?

  Reason: this is a test reason such as one that would be produced by the model

  $ echo hello world


› 1. Yes, proceed (y)
  2. Yes, and don't ask again for commands that start with \`echo hello world\` (p)
  3. No, and tell Codex what to do differently (esc)

  Press enter to confirm or esc to cancel`

/** The same dialog with the footer scrolled out of the eight rows, as in a short terminal. */
const CODEX_DIALOG_CLIPPED = `  Would you like to run the following command?
  $ echo hello world
› 1. Yes, proceed (y)
  2. No, and tell Codex what to do differently (esc)`

/** The codex permissions approval, from the snapshot approval_overlay_permissions_prompt.snap. */
const CODEX_PERMISSIONS = `  Would you like to grant these permissions?

  Reason: need workspace access

  Permission rule: network; read \`/tmp/readme.txt\`; write \`/tmp/out.txt\`


› 1. Yes, grant these permissions for this turn (y)
  2. Yes, grant for this turn with strict auto review (r)
  3. Yes, grant these permissions for this session (a)
  4. No, continue without permissions (d)

  Press enter to confirm or esc to cancel`

/** The codex question form, from the snapshot request_user_input_multi_question_first.snap. */
const CODEX_FORM = `  Question 1/2 (2 unanswered)
  Choose an option.

  › 1. Option 1  First choice.
    2. Option 2  Second choice.
    3. Option 3  Third choice.

  tab to add notes | enter to submit answer | ←/→ to navigate questions | esc to interrupt`

/** Gemini shell confirmation: ToolConfirmationMessage.tsx allowQuestion and the choice labels. */
const GEMINI_SHELL = `Allow execution of [Shell]?
  command: npm test
❯ Allow once
  Allow for this session
  No, suggest changes (esc)`

const GEMINI_EDIT = `Apply this change?
❯ Allow once
  Allow for this session
  No, suggest changes (esc)`

const GEMINI_MCP = `Allow execution of MCP tool "grep" from server "docs"?
❯ Allow once
  Allow for this session
  No, suggest changes (esc)`

/** OpenCode permission prompt: permission.tsx header and the SessionQuestion actions row. */
const OPENCODE_PERMISSION = `△ Permission required
 Allow once  Reject
⇆ select  enter confirm`

const OPENCODE_PERMISSION_SAVE = `△ Permission required
 Allow once  Always allow  Reject
⇆ select  enter confirm`

/** OpenCode permission prompt for an edit, from permission.tsx: header, EditBody diff, action row.
 *  Eleven rows, so the eight-row window keeps only the diff, the action row and the footer. */
const OPENCODE_PERMISSION_DIFF = `△ Permission required
  → Edit src/a.ts
  @@ -1,7 +1,7 @@
   const one = 1
-  const value = 1
+  const value = 2
   const three = 3
   const four = 4
   const five = 5
Allow once  Always allow  Reject
⇆ select  enter confirm`

/** OpenCode question form: form.tsx title, "Field 1 of 2 · 0/2 completed" and the answer rows. */
const OPENCODE_FORM = `Format the output
Field 1 of 2 · 0/2 completed
Choose a format
1. JSON
2. Text`

/** Qwen loading line while a confirmation is open: LoadingIndicator.tsx with the waiting frame. */
const QWEN_LOADING = `  ⠏ Waiting for user confirmation...`

/** The same line in a narrow pane, where LoadingIndicator.tsx truncates the phrase at the pane edge. */
const QWEN_LOADING_CUT = `  ⠏ Waiting for user confirma`

/** Qwen remove-directory confirm: PermissionsDialog.tsx ws-remove-confirm view. */
const QWEN_CONFIRM = `Remove directory?
  /home/aariv/project/src

Are you sure you want to remove this directory from the workspace?

Enter to confirm · Esc to cancel`

/** Qwen edit confirmation: ToolConfirmationMessage.tsx edit branch. */
const QWEN_EDIT = `Apply this change?
❯ Yes, allow once
  Yes, allow always
  No, suggest changes (esc)`

/** Qwen exec confirmation: ToolConfirmationMessage.tsx exec branch. */
const QWEN_EXEC = `Allow execution of: 'npm test'?
❯ Yes, allow once
  Always allow in this project
  No, suggest changes (esc)`

/** Qwen shell confirmation, already read as waiting on main: ShellConfirmationDialog.tsx. */
const QWEN_SHELL = `Shell Command Execution
A custom command wants to run the following shell commands:
  npm test
Do you want to proceed?
❯ Yes, allow once
  Always allow in this project
  No (esc)`

/** Aider prompts: io.py confirm_ask with the questions base_coder.py asks. */
const AIDER_CREATE = `src/new_feature.py
Create new file? (Y)es/(N)o [Yes]: `

const AIDER_SHELL = `npm test
Run shell command? (Y)es/(N)o/(S)kip all/(D)on't ask again [Yes]: `

const AIDER_URL = `https://example.com
Add URL to the chat? (Y)es/(N)o/(A)ll/(S)kip all/(D)on't ask again [Yes]: `

const AIDER_LINT = `Attempt to fix lint errors? (Y)es/(N)o [Yes]: `

/** The claude permission screen the existing tests already use. */
const CLAUDE_ASK = `Edit src/a.ts
Do you want to proceed?
❯ 1. Yes
  2. No`

function clock(start = 1_000_000) {
  let t = start
  return { now: () => t, advance: (ms: number) => (t += ms) }
}

type Flow = 'submit' | 'idle' | 'answered'

interface Case {
  flow: Flow
  screen: string
  /** The question shown before the screen, for the answered flow. */
  question?: string
  cursorRow?: number
  questionCursorRow?: number
  /** Per row of the screen, whether the terminal wrapped it onto the row above. */
  wrapped?: boolean[]
}

/** Runs one screen through the real tracker after a submit, an idle prompt or an answer. */
function run(agent: AgentKind, signals: SignalSource, c: Case) {
  const s = new StatusTracker(agent, signals, { now: () => 1_000_000 })
  if (c.flow === 'idle') {
    s.onScreen('Earlier answer line\n> ')
  } else {
    s.onInput('do the task\r')
  }
  if (c.flow === 'answered') {
    s.onScreen(c.question ?? '', c.questionCursorRow ?? -1)
    s.onInput('\r')
  }
  s.onScreen(c.screen, c.cursorRow ?? -1, c.wrapped ?? [])
  return s.get()
}

describe('questions the agents ask', () => {
  it('codex: reads the command question itself, not its footer', () => {
    const s = new StatusTracker('codex', 'notify', { now: () => 1_000_000 })
    s.onInput('run the tests\r')
    s.onScreen(CODEX_DIALOG)
    expect(s.get().state).toBe('waiting')
    expect(s.get().reason).toBe('asked a question')
  })

  it('codex: reads the command question when the footer scrolled out of view', () => {
    const s = new StatusTracker('codex', 'notify', { now: () => 1_000_000 })
    s.onInput('run the tests\r')
    s.onScreen(CODEX_DIALOG_CLIPPED)
    expect(s.get().state).toBe('waiting')
  })

  it('codex: reads the permissions question', () => {
    const s = new StatusTracker('codex', 'notify', { now: () => 1_000_000 })
    s.onInput('read the file\r')
    s.onScreen(CODEX_PERMISSIONS)
    expect(s.get().state).toBe('waiting')
    expect(s.get().reason).toBe('asked a question')
  })

  it('codex: keeps waiting when the same command question appears again', () => {
    const s = new StatusTracker('codex', 'notify', { now: () => 1_000_000 })
    s.onInput('run the tests\r')
    s.onScreen(CODEX_DIALOG)
    expect(s.get().state).toBe('waiting')
    s.onInput('\r')
    expect(s.get().state).toBe('working')
    s.onScreen('✓ Running echo hello world\n• Working (1s • esc to interrupt)')
    s.onScreen('✓ Done\n> ')
    expect(s.get().state).toBe('idle')
    s.onInput('run the tests again\r')
    s.onScreen(CODEX_DIALOG)
    expect(s.get().state).toBe('waiting')
  })

  it('codex: reads the question form, whose footer offers esc to interrupt', () => {
    const s = new StatusTracker('codex', 'notify', { now: () => 1_000_000 })
    s.onInput('answer the form\r')
    s.onScreen(CODEX_FORM)
    expect(s.get().state).toBe('waiting')
  })

  it('claude: does not mark a pane waiting when sign-in completes', () => {
    const s = new StatusTracker('claude', 'hooks', { now: () => 1_000_000 })
    s.onHook('SessionStart', {})
    expect(s.get().state).toBe('idle')
    s.onHook('Notification', { message: 'Signed in', notification_type: 'auth_success' })
    expect(s.get().state).toBe('idle')
  })

  it('claude: leaves a working turn working when sign-in completes', () => {
    const s = new StatusTracker('claude', 'hooks', { now: () => 1_000_000 })
    s.onHook('UserPromptSubmit', {})
    expect(s.get().state).toBe('working')
    s.onHook('Notification', { message: 'Signed in', notification_type: 'auth_success' })
    expect(s.get().state).toBe('working')
  })

  it('claude: does not mark a pane waiting when a background session finishes', () => {
    const s = new StatusTracker('claude', 'hooks', { now: () => 1_000_000 })
    s.onHook('SessionStart', {})
    s.onHook('Notification', { message: 'Background session finished', notification_type: 'agent_completed' })
    expect(s.get().state).toBe('idle')
  })

  it('claude: still waits for a permission notification by its type', () => {
    const s = new StatusTracker('claude', 'hooks', { now: () => 1_000_000 })
    s.onHook('Notification', { message: 'Claude needs your permission', notification_type: 'permission_prompt' })
    expect(s.get().state).toBe('waiting')
  })

  it('claude: still reads the idle notification as idle by its type', () => {
    const s = new StatusTracker('claude', 'hooks', { now: () => 1_000_000 })
    s.onHook('Notification', { message: 'Claude is waiting for your input', notification_type: 'idle_prompt' })
    expect(s.get().state).toBe('idle')
  })

  it('claude: waits for a notification of a type that is not known yet', () => {
    const s = new StatusTracker('claude', 'hooks', { now: () => 1_000_000 })
    s.onHook('Notification', { message: 'Claude has a question', notification_type: 'something_new' })
    expect(s.get().state).toBe('waiting')
  })

  it('claude: keeps the old message reading when the type is missing', () => {
    const s = new StatusTracker('claude', 'hooks', { now: () => 1_000_000 })
    s.onHook('Notification', { message: 'Claude needs your permission to use Bash' })
    expect(s.get().state).toBe('waiting')
    s.onHook('Notification', { message: 'Claude is waiting for your input' })
    expect(s.get().state).toBe('idle')
  })

  it('gemini: reads the shell confirmation with its Allow once choice', () => {
    const s = new StatusTracker('gemini', 'output', { now: () => 1_000_000 })
    s.onInput('run the tests\r')
    s.onScreen(GEMINI_SHELL)
    expect(s.get().state).toBe('waiting')
  })

  it('gemini: reads the edit confirmation', () => {
    const s = new StatusTracker('gemini', 'output', { now: () => 1_000_000 })
    s.onInput('change the file\r')
    s.onScreen(GEMINI_EDIT)
    expect(s.get().state).toBe('waiting')
  })

  it('gemini: reads the MCP tool confirmation', () => {
    const s = new StatusTracker('gemini', 'output', { now: () => 1_000_000 })
    s.onInput('search the docs\r')
    s.onScreen(GEMINI_MCP)
    expect(s.get().state).toBe('waiting')
  })

  it('opencode: reads the permission prompt with its Allow once choice', () => {
    const s = new StatusTracker('opencode', 'output', { now: () => 1_000_000 })
    s.onInput('run the tests\r')
    s.onScreen(OPENCODE_PERMISSION)
    expect(s.get().state).toBe('waiting')
  })

  it('opencode: reads the permission prompt that also offers Always allow', () => {
    const s = new StatusTracker('opencode', 'output', { now: () => 1_000_000 })
    s.onInput('run the tests\r')
    s.onScreen(OPENCODE_PERMISSION_SAVE)
    expect(s.get().state).toBe('waiting')
  })

  it('opencode: does not go quiet while the permission prompt is open', () => {
    const c = clock()
    const s = new StatusTracker('opencode', 'output', { now: c.now, quietAfterMs: 8000 })
    s.onInput('run the tests\r')
    s.onScreen(OPENCODE_PERMISSION)
    expect(s.get().state).toBe('waiting')
    c.advance(60_000)
    s.tick()
    expect(s.get().state).toBe('waiting')
  })

  it('opencode: reads the question form', () => {
    const s = new StatusTracker('opencode', 'output', { now: () => 1_000_000 })
    s.onInput('answer the form\r')
    s.onScreen(OPENCODE_FORM)
    expect(s.get().state).toBe('waiting')
  })

  it('qwen: reads the waiting line while a confirmation is open', () => {
    const s = new StatusTracker('qwen', 'output', { now: () => 1_000_000 })
    s.onInput('run the tests\r')
    s.onScreen(QWEN_LOADING)
    expect(s.get().state).toBe('waiting')
  })

  it('qwen: reads the confirm dialog whose footer offers Esc to cancel', () => {
    const s = new StatusTracker('qwen', 'output', { now: () => 1_000_000 })
    s.onScreen(QWEN_CONFIRM)
    expect(s.get().state).toBe('waiting')
  })

  it('qwen: reads the edit confirmation', () => {
    const s = new StatusTracker('qwen', 'output', { now: () => 1_000_000 })
    s.onInput('change the file\r')
    s.onScreen(QWEN_EDIT)
    expect(s.get().state).toBe('waiting')
  })

  it('qwen: reads the exec confirmation', () => {
    const s = new StatusTracker('qwen', 'output', { now: () => 1_000_000 })
    s.onInput('run the tests\r')
    s.onScreen(QWEN_EXEC)
    expect(s.get().state).toBe('waiting')
  })

  it('qwen: still reads the shell confirmation it already caught', () => {
    const s = new StatusTracker('qwen', 'output', { now: () => 1_000_000 })
    s.onInput('run the tests\r')
    s.onScreen(QWEN_SHELL)
    expect(s.get().state).toBe('waiting')
  })

  it('aider: reads the create-new-file prompt', () => {
    const s = new StatusTracker('aider', 'output', { now: () => 1_000_000 })
    s.onInput('make the file\r')
    s.onScreen(AIDER_CREATE)
    expect(s.get().state).toBe('waiting')
  })

  it('aider: reads the shell command prompt with its extra choices', () => {
    const s = new StatusTracker('aider', 'output', { now: () => 1_000_000 })
    s.onInput('run it\r')
    s.onScreen(AIDER_SHELL)
    expect(s.get().state).toBe('waiting')
  })

  it('aider: reads the add-URL prompt', () => {
    const s = new StatusTracker('aider', 'output', { now: () => 1_000_000 })
    s.onInput('read the page\r')
    s.onScreen(AIDER_URL)
    expect(s.get().state).toBe('waiting')
  })

  it('aider: reads the lint prompt', () => {
    const s = new StatusTracker('aider', 'output', { now: () => 1_000_000 })
    s.onInput('fix it\r')
    s.onScreen(AIDER_LINT)
    expect(s.get().state).toBe('waiting')
  })

  it('aider: keeps waiting while the answer is being typed', () => {
    const s = new StatusTracker('aider', 'output', { now: () => 1_000_000 })
    s.onInput('make the file\r')
    s.onScreen(AIDER_CREATE, 1)
    expect(s.get().state).toBe('waiting')
    s.onInput('y')
    s.onScreen('src/new_feature.py\nCreate new file? (Y)es/(N)o [Yes]: y', 1)
    expect(s.get().state).toBe('waiting')
  })
})

describe('screens where nothing is asked', () => {
  interface Group {
    agent: AgentKind
    signals: SignalSource
    cases: Case[]
  }

  const seconds = [1, 2, 3, 4, 5, 6, 8, 10, 12, 15, 20, 30, 45, 60, 90, 120]
  const frames = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏']

  const groups: Group[] = [
    {
      agent: 'codex',
      signals: 'notify',
      cases: [
        // Working status lines.
        ...seconds.map((s) => ({ flow: 'submit' as Flow, screen: `• Working (${s}s • esc to interrupt)` })),
        ...frames.map((f) => ({ flow: 'submit' as Flow, screen: `${f} Working (7s • esc to interrupt)` })),
        { flow: 'submit', screen: '✓ Approved\n• Working (9s • esc to interrupt)' },
        // A finished answer that quotes the question words, back at the prompt.
        { flow: 'idle', screen: 'You asked whether to run it:\n  Would you like to run the following command?\nI said yes.\n> ' },
        { flow: 'idle', screen: 'Codex asks "Would you like to run the following command?" before running commands.\n> ' },
        { flow: 'idle', screen: 'The title is "Would you like to make the following edits?" in the source.\n> ' },
        { flow: 'idle', screen: 'See "Would you like to grant these permissions?" above.\n> ' },
        { flow: 'idle', screen: 'It shows "Do you want to approve network access to \\"example.com\\"" for network calls.\n> ' },
        { flow: 'idle', screen: 'The form header reads "Question 1/2 (2 unanswered)".\n> ' },
        { flow: 'idle', screen: 'Would you like to run the following command? is the prompt codex shows.\n> ' },
        { flow: 'idle', screen: 'Run it and pick "Yes, proceed" when asked.\n> ' },
        // Code and logs that contain the words.
        { flow: 'idle', screen: '```ts\nconst title = "Would you like to run the following command?"\n```\n> ' },
        { flow: 'idle', screen: '```rs\n"Would you like to grant these permissions?".to_string()\n```\n> ' },
        { flow: 'idle', screen: '```py\nquestion = "Would you like to make the following edits?"\n```\n> ' },
        { flow: 'idle', screen: '```\nQuestion 1/2 (2 unanswered)\n```\n> ' },
        { flow: 'idle', screen: '```ts\nconst hint = "enter to submit answer"\n```\n> ' },
        { flow: 'idle', screen: '```json\n{"title": "Would you like to send input to the existing terminal?"}\n```\n> ' },
        { flow: 'idle', screen: '```\n› 1. Yes, proceed (y)\n  2. No, continue without running it (esc)\n```\n> ' },
        { flow: 'idle', screen: '[debug] approval requested: Would you like to run the following command?\n> ' },
        { flow: 'idle', screen: '[warn] Question 1/3 (1 unanswered) shown\n> ' },
        { flow: 'submit', screen: '[info] title: Would you like to run the following command?\n• Working (5s • esc to interrupt)' },
        { flow: 'submit', screen: '[info] footer: enter to submit answer | esc to interrupt\n• Working (2s • esc to interrupt)' },
        { flow: 'submit', screen: '[debug] Press enter to confirm or esc to cancel\n• Working (6s • esc to interrupt)' },
        // The question words alone, with no choices on screen.
        { flow: 'submit', screen: 'Would you like to run the following command?' },
        // Idle prompts.
        { flow: 'submit', screen: '✓ Done\n> ' },
        { flow: 'submit', screen: '✓ Done\n❯ ' },
        { flow: 'submit', screen: 'All tests pass.\n> ' },
        { flow: 'submit', screen: '✓ Running echo hello world\n✓ Done\n> ' },
        { flow: 'submit', screen: '> ' },
        { flow: 'submit', screen: 'Some answer text\n› ' },
        // Prose that mentions the cancel key.
        { flow: 'idle', screen: 'Press esc to cancel if you change your mind.\n> ' },
        { flow: 'idle', screen: 'You can press esc to cancel the run.\n> ' },
        { flow: 'idle', screen: 'esc to cancel is shown while it works.\n> ' },
        { flow: 'idle', screen: 'The footer says esc to cancel.\n> ' },
        // Thinking and spinner screens.
        { flow: 'submit', screen: '✻ Thinking… (esc to interrupt)' },
        { flow: 'submit', screen: '✻ Reasoning… (esc to interrupt)' },
        { flow: 'submit', screen: '⠋ Reading files… (3s, esc to interrupt)' },
        { flow: 'submit', screen: '⠙ Editing files… (1s, esc to interrupt)' },
        { flow: 'submit', screen: '⠹ Thinking… (12s, esc to interrupt)' },
        { flow: 'submit', screen: '⠸ Working (20s • esc to interrupt)' },
        // Numbered choices with no question above them.
        { flow: 'idle', screen: '1. Yes, proceed\n2. No, cancel\n> ' },
        { flow: 'idle', screen: '› 1. Yes, proceed (y)\n> ' },
        { flow: 'idle', screen: 'Pick one:\n  1. Yes\n  2. No\n> ' },
        { flow: 'idle', screen: 'Options: 1. Yes 2. No\n> ' },
        // An answered question scrolling away.
        { flow: 'answered', question: CODEX_DIALOG, screen: '✓ Running echo hello world\n• Working (2s • esc to interrupt)' },
        { flow: 'answered', question: CODEX_DIALOG, screen: '✓ Done\n> ' },
        { flow: 'answered', question: CODEX_DIALOG, screen: '✓ Approved\n• Working (5s • esc to interrupt)' },
        { flow: 'answered', question: CODEX_DIALOG, screen: '• Working (1s • esc to interrupt)\n  $ echo hello world' },
        { flow: 'answered', question: CODEX_DIALOG, screen: '✓ Done\n❯ ' },
        { flow: 'answered', question: CODEX_DIALOG, screen: 'All output written.\n> ' }
      ]
    },
    {
      agent: 'gemini',
      signals: 'output',
      cases: [
        ...seconds.map((s) => ({ flow: 'submit' as Flow, screen: `⠋ Thinking... (esc to cancel, ${s}s)` })),
        ...frames.map((f) => ({ flow: 'submit' as Flow, screen: `${f} Thinking... (esc to cancel, 3s)` })),
        { flow: 'submit', screen: '⠙ Waiting for the model… (esc to cancel, 4s)' },
        { flow: 'submit', screen: '✓ Done\n> ' },
        // The question words quoted in an answer, a code block or a log, with no choices beside them.
        { flow: 'idle', screen: 'Allow execution of [Shell]? is the question gemini asks.\n> ' },
        { flow: 'idle', screen: 'The choice "Allow once" runs it once.\n> ' },
        { flow: 'idle', screen: '```ts\nconst q = "Allow execution of [Shell]?"\n```\n> ' },
        { flow: 'idle', screen: '```\nAllow execution of MCP tool "grep" from server "docs"?\n```\n> ' },
        { flow: 'idle', screen: '```\nApply this change?\n```\n> ' },
        { flow: 'idle', screen: "```ts\nlabel: 'Allow once',\n```\n> " },
        { flow: 'idle', screen: "[debug] Allow execution of [Shell]? requested\n> " },
        { flow: 'idle', screen: '[debug] user picked Allow once\n> ' },
        { flow: 'idle', screen: "```\nAllow execution of: 'npm test'?\n```\n> " },
        { flow: 'idle', screen: 'The dialog asks Allow execution of [Edit]? before edits.\n> ' },
        { flow: 'idle', screen: 'Gemini asks "Allow execution of [Shell]?" here.\n> ' },
        { flow: 'idle', screen: 'The words Apply this change? appear in the log.\n> ' },
        { flow: 'idle', screen: '[log] Allow once selected\n> ' },
        { flow: 'idle', screen: 'No, suggest changes (esc) is the last choice.\n> ' },
        // A quoted question with the answer working below it.
        { flow: 'submit', screen: 'Do you want to proceed?\n✓ Continuing\n⠋ Thinking... (esc to cancel, 3s)' },
        { flow: 'submit', screen: 'Do you want to proceed?\n✓ Continuing\n• Working (2s • esc to interrupt)' },
        { flow: 'submit', screen: 'Earlier: Do you want to proceed?\n✓ Done\n⠙ Editing… (1s, esc to cancel)' },
        { flow: 'submit', screen: 'Do you want to proceed?\n⠹ Thinking... (esc to cancel, 8s)' },
        { flow: 'submit', screen: 'All tests pass.\n> ' },
        { flow: 'submit', screen: '✓ Saved\n❯ ' },
        // Idle prompts.
        { flow: 'submit', screen: '> ' },
        { flow: 'submit', screen: '❯ ' },
        { flow: 'submit', screen: '✓ Done\n> ' },
        { flow: 'submit', screen: 'All done.\n❯ ' },
        { flow: 'submit', screen: 'Type a message\n> ' },
        { flow: 'submit', screen: '✓ Saved\n> ' },
        { flow: 'submit', screen: 'Here is the result.\n> ' },
        { flow: 'submit', screen: 'Done. Ask me anything.\n> ' },
        // An answered question scrolling away.
        { flow: 'answered', question: GEMINI_SHELL, screen: '✓ Running npm test\n⠋ Thinking... (esc to cancel, 2s)' },
        { flow: 'answered', question: GEMINI_SHELL, screen: '✓ Done\n> ' },
        { flow: 'answered', question: GEMINI_SHELL, screen: '✓ Done\n❯ ' },
        { flow: 'answered', question: GEMINI_SHELL, screen: '⠋ Thinking... (esc to cancel, 6s)' },
        {
          flow: 'answered',
          question: GEMINI_SHELL,
          screen: 'Allow execution of [Shell]?\n❯ Allow once\n✓ Done\n> '
        },
        { flow: 'answered', question: GEMINI_EDIT, screen: '✓ Applied\n> ' },
        { flow: 'answered', question: GEMINI_EDIT, screen: '⠋ Thinking... (esc to cancel, 2s)' },
        { flow: 'answered', question: GEMINI_EDIT, screen: '✓ Done\n❯ ' },
        {
          flow: 'answered',
          question: GEMINI_EDIT,
          screen: 'Apply this change?\n❯ Allow once\n✓ Applied\n> '
        },
        { flow: 'answered', question: GEMINI_MCP, screen: '✓ Done\n> ' },
        { flow: 'answered', question: GEMINI_MCP, screen: '⠋ Thinking... (esc to cancel, 4s)' }
      ]
    },
    {
      agent: 'opencode',
      signals: 'output',
      cases: [
        ...seconds.map((s) => ({ flow: 'submit' as Flow, screen: `• Working (${s}s • esc to interrupt)` })),
        ...frames.map((f) => ({ flow: 'submit' as Flow, screen: `${f} Thinking…` })),
        { flow: 'submit', screen: '✓ Done\n> ' },
        { flow: 'submit', screen: '> ' },
        // The permission words quoted in an answer, a code block or a log, with no choices beside them.
        { flow: 'idle', screen: 'The header says "Permission required" in the source.\n> ' },
        { flow: 'idle', screen: '```\n△ Permission required\n```\n> ' },
        { flow: 'idle', screen: '```\nPermission required: Bash\n```\n> ' },
        { flow: 'idle', screen: '```\nAllow once\n```\n> ' },
        { flow: 'idle', screen: '```\nAlways allow\n```\n> ' },
        { flow: 'idle', screen: '[debug] Permission required shown\n> ' },
        { flow: 'idle', screen: '[debug] user chose Allow once\n> ' },
        { flow: 'idle', screen: 'The choice Reject declines it.\n> ' },
        { flow: 'idle', screen: '```\nField 1 of 2\n```\n> ' },
        { flow: 'idle', screen: 'Progress shows as 0/2 completed in the form.\n> ' },
        { flow: 'idle', screen: '"Always allow" saves it for later.\n> ' },
        { flow: 'idle', screen: '```\nReject\n```\n> ' },
        { flow: 'idle', screen: '[log] Field 2 of 3 shown\n> ' },
        { flow: 'idle', screen: 'The form asks Field 1 of 2 questions.\n> ' },
        // A quoted prompt with the answer working below it.
        { flow: 'submit', screen: 'Permission required\n✓ Continuing\n• Working (2s • esc to interrupt)' },
        {
          flow: 'submit',
          screen: 'Permission required\n Allow once  Reject\n✓ Continuing\n• Working (5s • esc to interrupt)'
        },
        { flow: 'submit', screen: 'Field 1 of 2 · 0/2 completed\n✓ Continuing\n• Working (1s • esc to interrupt)' },
        { flow: 'submit', screen: '△ Permission required\n✓ Done\n⠋ Thinking…' },
        { flow: 'submit', screen: 'Permission required: Bash\n✓ Continuing\n⠙ Reading…' },
        { flow: 'submit', screen: 'Field 2 of 3 · 1/3 completed\n✓ Next\n• Working (3s • esc to interrupt)' },
        // Idle prompts.
        { flow: 'submit', screen: '❯ ' },
        { flow: 'submit', screen: '✓ Done\n> ' },
        { flow: 'submit', screen: 'Answer text\n❯ ' },
        { flow: 'submit', screen: '✓ Saved\n> ' },
        { flow: 'submit', screen: 'Type below\n> ' },
        { flow: 'submit', screen: 'All finished.\n> ' },
        // An answered question scrolling away.
        {
          flow: 'answered',
          question: OPENCODE_PERMISSION,
          screen: '✓ Allowed\n• Working (2s • esc to interrupt)'
        },
        { flow: 'answered', question: OPENCODE_PERMISSION, screen: '✓ Done\n> ' },
        { flow: 'answered', question: OPENCODE_PERMISSION, screen: '✓ Done\n❯ ' },
        { flow: 'answered', question: OPENCODE_PERMISSION, screen: '• Working (4s • esc to interrupt)' },
        { flow: 'answered', question: OPENCODE_FORM, screen: '✓ Submitted\n> ' },
        { flow: 'answered', question: OPENCODE_FORM, screen: '• Working (3s • esc to interrupt)' },
        {
          flow: 'answered',
          question: OPENCODE_PERMISSION,
          screen: '△ Permission required\n Allow once  Reject\n✓ Done\n> '
        },
        {
          flow: 'answered',
          question: OPENCODE_FORM,
          screen: 'Field 1 of 2 · 0/2 completed\n✓ Submitted\n> '
        },
        { flow: 'answered', question: OPENCODE_PERMISSION_SAVE, screen: '✓ Allowed\n> ' },
        { flow: 'answered', question: OPENCODE_PERMISSION_SAVE, screen: '⠋ Thinking…' }
      ]
    },
    {
      agent: 'qwen',
      signals: 'output',
      cases: [
        ...seconds.map((s) => ({ flow: 'submit' as Flow, screen: `⠋ Thinking… (${s}s · esc to cancel)` })),
        ...frames.map((f) => ({ flow: 'submit' as Flow, screen: `${f} Thinking… (3s · esc to cancel)` })),
        { flow: 'submit', screen: '⠋ Reading files… (4s · esc to cancel)' },
        { flow: 'submit', screen: '✓ Done\n> ' },
        // The waiting words quoted without their frame, in an answer, a code block or a log.
        { flow: 'idle', screen: 'The line "Waiting for user confirmation..." shows while it waits.\n> ' },
        { flow: 'idle', screen: '```\nWaiting for user confirmation...\n```\n> ' },
        { flow: 'idle', screen: '[log] Waiting for user confirmation... shown\n> ' },
        { flow: 'idle', screen: '```\nEnter to confirm · Esc to cancel\n```\n> ' },
        { flow: 'idle', screen: 'The footer reads "Enter to confirm · Esc to cancel".\n> ' },
        { flow: 'idle', screen: 'Are you sure you want to continue? is a phrase in the docs.\n> ' },
        { flow: 'idle', screen: '```\nAre you sure you want to delete this rule?\n```\n> ' },
        { flow: 'idle', screen: 'It says "Are you sure you want to remove this directory from the workspace?" above.\n> ' },
        { flow: 'idle', screen: '```\nYes, allow once\n```\n> ' },
        { flow: 'idle', screen: 'The choice "No (esc)" declines it.\n> ' },
        { flow: 'idle', screen: '[log] Apply this change? shown\n> ' },
        // A quoted question with the answer working below it.
        { flow: 'submit', screen: 'Waiting for user confirmation...\n✓ Continuing\n⠋ Thinking… (2s · esc to cancel)' },
        {
          flow: 'submit',
          screen: '⠏ Waiting for user confirmation...\n✓ Continuing\n⠋ Thinking… (2s · esc to cancel)'
        },
        { flow: 'submit', screen: 'Are you sure you want to proceed?\n✓ Continuing\n• Working (4s • esc to interrupt)' },
        {
          flow: 'submit',
          screen: 'Are you sure you want to proceed?\nEnter to confirm · Esc to cancel\n✓ Continuing\n• Working (4s • esc to interrupt)'
        },
        { flow: 'submit', screen: 'Apply this change?\n✓ Continuing\n⠙ Editing… (1s · esc to cancel)' },
        { flow: 'submit', screen: "Allow execution of: 'npm test'?\n✓ Continuing\n• Working (6s • esc to interrupt)" },
        // Idle prompts.
        { flow: 'submit', screen: '> ' },
        { flow: 'submit', screen: '❯ ' },
        { flow: 'submit', screen: '✓ Done\n> ' },
        { flow: 'submit', screen: 'Answer text\n❯ ' },
        { flow: 'submit', screen: '✓ Saved\n> ' },
        { flow: 'submit', screen: 'Ask me anything\n> ' },
        // An answered question scrolling away.
        { flow: 'answered', question: QWEN_EDIT, screen: '✓ Applied\n⠋ Thinking… (2s · esc to cancel)' },
        { flow: 'answered', question: QWEN_EDIT, screen: '✓ Done\n> ' },
        { flow: 'answered', question: QWEN_CONFIRM, screen: '✓ Removed\n> ' },
        { flow: 'answered', question: QWEN_LOADING, screen: '✓ Confirmed\n• Working (3s • esc to interrupt)' },
        { flow: 'answered', question: QWEN_LOADING, screen: '✓ Done\n> ' },
        { flow: 'answered', question: QWEN_EXEC, screen: '✓ Ran\n> ' },
        {
          flow: 'answered',
          question: QWEN_EDIT,
          screen: 'Apply this change?\n❯ Yes, allow once\n✓ Applied\n> '
        },
        {
          flow: 'answered',
          question: QWEN_CONFIRM,
          screen: 'Are you sure you want to remove this directory from the workspace?\nEnter to confirm · Esc to cancel\n✓ Removed\n> '
        },
        { flow: 'answered', question: QWEN_SHELL, screen: '✓ Done\n> ' },
        { flow: 'answered', question: QWEN_SHELL, screen: '⠋ Thinking… (5s · esc to cancel)' }
      ]
    },
    {
      agent: 'aider',
      signals: 'output',
      cases: [
        // Aider shows its own spinner words while it works.
        { flow: 'submit', screen: '| Waiting for LLM' },
        { flow: 'submit', screen: '/ Waiting for LLM' },
        { flow: 'submit', screen: '- Waiting for LLM' },
        { flow: 'submit', screen: '\\ Waiting for LLM' },
        { flow: 'submit', screen: 'Waiting for LLM' },
        { flow: 'submit', screen: '⠋ Waiting for LLM' },
        ...seconds.map((s) => ({ flow: 'submit' as Flow, screen: `• Working (${s}s • esc to interrupt)` })),
        ...frames.map((f) => ({ flow: 'submit' as Flow, screen: `${f} Thinking…` })),
        // The prompt words quoted in an answer, a code block or a log, without the full prompt shape.
        { flow: 'idle', screen: 'The prompt ends with "(Y)es/(N)o [Yes]: " in the source.\n> ' },
        { flow: 'idle', screen: '```py\noptions = " (Y)es/(N)o"\n```\n> ' },
        { flow: 'idle', screen: '```py\nquestion += options + " [Yes]: "\n```\n> ' },
        { flow: 'idle', screen: 'It asks "Create new file?" before creating.\n> ' },
        { flow: 'idle', screen: 'The choices are (Y)es/(N)o with a default.\n> ' },
        { flow: 'idle', screen: '```\nRun shell command? (Y)es/(N)o\n```\n> ' },
        { flow: 'idle', screen: '[log] Create new file? asked\n> ' },
        { flow: 'idle', screen: 'Default is [Yes] when empty.\n> ' },
        { flow: 'idle', screen: 'Answer with y or n.\n> ' },
        { flow: 'idle', screen: '```\n(Y)es/(N)o/(A)ll/(S)kip all\n```\n> ' },
        { flow: 'idle', screen: 'The question "Attempt to fix lint errors?" comes first.\n> ' },
        { flow: 'idle', screen: '```\nAdd URL to the chat?\n```\n> ' },
        { flow: 'idle', screen: '[log] Run shell commands? shown\n> ' },
        { flow: 'idle', screen: 'Pick (A)ll to allow every file.\n> ' },
        // Idle prompts.
        { flow: 'submit', screen: '> ' },
        { flow: 'submit', screen: 'multi> ' },
        { flow: 'submit', screen: '✓ Done\n> ' },
        { flow: 'submit', screen: 'Ask me anything\n> ' },
        { flow: 'submit', screen: '✓ Saved\n> ' },
        { flow: 'submit', screen: 'code> ' },
        { flow: 'submit', screen: 'All finished.\n> ' },
        { flow: 'submit', screen: '❯ ' },
        // An answered question scrolling away.
        {
          flow: 'answered',
          question: AIDER_CREATE,
          screen: 'src/new_feature.py\nCreate new file? (Y)es/(N)o [Yes]: y\n✓ Created\n> '
        },
        {
          flow: 'answered',
          question: AIDER_CREATE,
          screen: 'src/new_feature.py\nCreate new file? (Y)es/(N)o [Yes]: y\n✓ Created\n| Waiting for LLM'
        },
        {
          flow: 'answered',
          question: AIDER_CREATE,
          screen: 'Create new file? (Y)es/(N)o [Yes]: y\n✓ Created\n| Waiting for LLM'
        },
        { flow: 'answered', question: AIDER_CREATE, screen: '✓ Done\n> ' },
        {
          flow: 'answered',
          question: AIDER_SHELL,
          screen: "npm test\nRun shell command? (Y)es/(N)o/(S)kip all/(D)on't ask again [Yes]: y\n✓ Ran\n> "
        },
        { flow: 'answered', question: AIDER_SHELL, screen: '✓ Ran\n| Waiting for LLM' },
        { flow: 'answered', question: AIDER_URL, screen: '✓ Added\n> ' },
        { flow: 'answered', question: AIDER_LINT, screen: '✓ Fixed\n> ' },
        { flow: 'answered', question: AIDER_LINT, screen: '| Waiting for LLM' },
        // Working on after an answer.
        { flow: 'submit', screen: '✓ Created\n| Waiting for LLM' },
        { flow: 'submit', screen: '✓ Done\n> ' },
        { flow: 'submit', screen: '✓ Ran\n/ Waiting for LLM' }
      ]
    },
    {
      agent: 'claude',
      signals: 'hooks',
      cases: [
        ...seconds.map((s) => ({ flow: 'submit' as Flow, screen: `✻ Thinking… (esc to interrupt, ${s}s)` })),
        ...frames.map((f) => ({ flow: 'submit' as Flow, screen: `${f} Thinking… (esc to interrupt)` })),
        { flow: 'submit', screen: '✓ Done\n> ' },
        { flow: 'submit', screen: '> ' },
        // Question words quoted in an answer, a code block or a log, with no choices beside them.
        { flow: 'idle', screen: 'Claude asks "Do you want to proceed?" before edits.\n✻ Thinking… (esc to interrupt)' },
        { flow: 'idle', screen: '```\nDo you want to proceed?\n✓ Continuing\n✻ Thinking… (esc to interrupt)\n```\n> ' },
        { flow: 'idle', screen: '[debug] Do you want to proceed? shown\n✻ Thinking… (esc to interrupt)' },
        { flow: 'idle', screen: 'The words "needs your permission" appear in the log.\n✻ Thinking… (esc to interrupt)' },
        { flow: 'idle', screen: '```\nClaude needs your permission to use Bash\n```\n✻ Thinking… (esc to interrupt)' },
        { flow: 'idle', screen: 'It waits for your approval before running commands.\n> ' },
        { flow: 'idle', screen: '```ts\nconst msg = "waiting for your input"\n```\n✻ Thinking… (esc to interrupt)' },
        { flow: 'idle', screen: '[log] approval requested\n> ' },
        { flow: 'idle', screen: 'Press esc to interrupt at any time.\n> ' },
        // A quoted question with the answer working below it.
        { flow: 'submit', screen: 'Do you want to proceed?\n✓ Continuing\n✻ Thinking… (esc to interrupt)' },
        { flow: 'submit', screen: 'Do you want to proceed?\n❯ 1. Yes\n  2. No\n✓ Continuing\n✻ Thinking… (esc to interrupt)' },
        { flow: 'submit', screen: 'Claude needs your permission to use Bash\n✓ Continuing\n• Working (2s • esc to interrupt)' },
        { flow: 'submit', screen: 'Do you want to proceed?\n✓ Done\n✻ Thinking… (esc to interrupt)' },
        { flow: 'submit', screen: 'All tests pass.\n> ' },
        { flow: 'submit', screen: 'waiting for your input\n✓ Continuing\n✻ Thinking… (esc to interrupt)' },
        // Idle prompts.
        { flow: 'submit', screen: '❯ ' },
        { flow: 'submit', screen: '✓ Done\n> ' },
        { flow: 'submit', screen: 'Answer text\n❯ ' },
        { flow: 'submit', screen: '✓ Saved\n> ' },
        { flow: 'submit', screen: 'Type below\n> ' },
        { flow: 'submit', screen: 'All finished.\n> ' },
        { flow: 'submit', screen: '› ' },
        { flow: 'submit', screen: 'Done.\n> ' },
        // An answered question scrolling away.
        { flow: 'answered', question: CLAUDE_ASK, screen: '✓ Edited\n✻ Thinking… (esc to interrupt)' },
        { flow: 'answered', question: CLAUDE_ASK, screen: '✓ Done\n> ' },
        { flow: 'answered', question: CLAUDE_ASK, screen: '✓ Done\n❯ ' },
        {
          flow: 'answered',
          question: CLAUDE_ASK,
          screen: 'Edit src/a.ts\nDo you want to proceed?\n❯ 1. Yes\n  2. No\n✓ Edited\n> '
        },
        { flow: 'answered', question: CLAUDE_ASK, screen: '✻ Thinking… (esc to interrupt)' },
        { flow: 'answered', question: CLAUDE_ASK, screen: '✓ Edited\n❯ ' },
        { flow: 'answered', question: CLAUDE_ASK, screen: 'All done.\n> ' },
        { flow: 'answered', question: CLAUDE_ASK, screen: '• Working (3s • esc to interrupt)' },
        // Hook events that ask for nothing.
        { flow: 'idle', screen: '✻ Thinking… (esc to interrupt)' }
      ]
    }
  ]

  for (const g of groups) {
    it(`${g.agent}: none of ${g.cases.length} screens reads as waiting`, () => {
      expect(g.cases.length).toBeGreaterThanOrEqual(60)
      for (const c of g.cases) {
        const status = run(g.agent, g.signals, c)
        expect(status.state, `screen: ${JSON.stringify(c.screen)}`).not.toBe('waiting')
      }
    })
  }
})

// Repairs after the review of this pull request. Every test here fails on the previous head:
// the paired patterns read the question and its choice anywhere in the window, the OpenCode
// action row alone counted for nothing, a same-word question below its answered copy was
// suppressed, and the Aider pattern scanned a long row quadratically.
describe('review repairs', () => {
  it('gemini: a finished answer that names the question and the choice in separate sentences stays quiet', () => {
    const status = run('gemini', 'output', {
      flow: 'idle',
      screen: 'The confirmation uses "Apply this change?" as its title.\nThe first choice is labeled "Allow once".\nAll done.\n> '
    })
    expect(status.state).not.toBe('waiting')
  })

  it('gemini: a bullet, a quote and a code line before the choice words stay quiet', () => {
    for (const screen of [
      'Apply this change? is the title in the docs.\n- Allow once\n> ',
      'Apply this change? is the title in the docs.\n"Allow once"\n> ',
      'Apply this change? is the title in the docs.\nconst choice = "Allow once"\n> '
    ]) {
      const status = run('gemini', 'output', { flow: 'idle', screen })
      expect(status.state, `screen: ${JSON.stringify(screen)}`).not.toBe('waiting')
    }
  })

  it('qwen: a finished answer that names the question and the choice in separate sentences stays quiet', () => {
    const status = run('qwen', 'output', {
      flow: 'idle',
      screen: 'Qwen asks "Apply this change?" before edits.\nPick "Yes, allow once" to apply.\n> '
    })
    expect(status.state).not.toBe('waiting')
  })

  it('opencode: a finished answer that names the header and the action in separate sentences stays quiet', () => {
    const status = run('opencode', 'output', {
      flow: 'idle',
      screen: 'The header says "Permission required" in the source.\nThe first action is "Allow once".\n> '
    })
    expect(status.state).not.toBe('waiting')
  })

  it('opencode forms: a finished answer that names the field header and Submit in separate sentences stays quiet', () => {
    const status = run('opencode', 'output', {
      flow: 'idle',
      screen: 'The form shows Field 1 of 2 in its header.\nPress Submit when the answers are in.\n> '
    })
    expect(status.state).not.toBe('waiting')
  })

  it('codex: a documented question above an example row that begins with a number stays quiet', () => {
    const status = run('codex', 'notify', {
      flow: 'idle',
      screen: 'Codex documents "Would you like to run the following command?" for approvals.\n1. Yes\n> '
    })
    expect(status.state).not.toBe('waiting')
  })

  it('gemini: a choice row above the question row does not count', () => {
    const status = run('gemini', 'output', { flow: 'submit', screen: '❯ Allow once\nApply this change?\n> ' })
    expect(status.state).not.toBe('waiting')
  })

  it('opencode: the action row alone reads as waiting when a long diff pushes the header out of the window', () => {
    const status = run('opencode', 'output', { flow: 'submit', screen: OPENCODE_PERMISSION_DIFF })
    expect(status.state).toBe('waiting')
  })

  it('opencode: the action words quoted in a prose row stay quiet even under the header', () => {
    const status = run('opencode', 'output', {
      flow: 'submit',
      screen: '△ Permission required\nThe actions read Allow once, Always allow and Reject in the source.\n> '
    })
    expect(status.state).not.toBe('waiting')
  })

  it('qwen: reads the waiting line when a narrow pane cuts the phrase', () => {
    const status = run('qwen', 'output', { flow: 'submit', screen: QWEN_LOADING_CUT })
    expect(status.state).toBe('waiting')
  })

  it('qwen: a new question with the same words below the answered copy counts as waiting', () => {
    const status = run('qwen', 'output', {
      flow: 'answered',
      question: QWEN_EDIT,
      screen: 'Apply this change?\n❯ Yes, allow once\n✓ Applied\nApply this change?\n❯ Yes, allow once',
      cursorRow: 4
    })
    expect(status.state).toBe('waiting')
  })

  it('aider: two answered copies of one question stay answered, a third one waits', () => {
    const asked = 'Add src/a.ts to the chat? (Y)es/(N)o [Yes]:'
    const s = new StatusTracker('aider', 'output', { now: () => 1_000_000 })
    s.onInput('go\r')
    s.onScreen(asked, 0)
    s.onInput('y\r')
    s.onScreen(`${asked} y\n${asked}`, 1)
    expect(s.get().state).toBe('waiting')
    s.onInput('y\r')
    s.onScreen(`${asked} y\n${asked} y\nAdded src/a.ts to the chat`, 2)
    expect(s.get().state).not.toBe('waiting')
    s.onScreen(`${asked} y\nAdded src/a.ts to the chat`, 1)
    expect(s.get().state).not.toBe('waiting')
    s.onScreen(`${asked} y\nAdded src/a.ts to the chat\n${asked}`, 2)
    expect(s.get().state).toBe('waiting')
  })

  it('gemini: an answer whose bullets name the question and the choice stays quiet', () => {
    const status = run('gemini', 'output', { flow: 'idle', screen: '• Apply this change?\n• Allow once\nThese are the two texts.\n> ' })
    expect(status.state).not.toBe('waiting')
  })

  it('aider: one long row without the default is scanned in linear time', () => {
    // The old pattern scanned this row quadratically (337 ms here against 3 ms now).
    const row = '? (Y)es/(N)o '.repeat(7700)
    expect(row.length).toBeGreaterThanOrEqual(100_000)
    const s = new StatusTracker('aider', 'output', { now: () => 1_000_000 })
    s.onInput('go\r')
    const start = performance.now()
    s.onScreen(row)
    const elapsed = performance.now() - start
    expect(s.get().state).not.toBe('waiting')
    expect(elapsed).toBeLessThan(100)
  })
})

// Second review round. The paired patterns now match the whole row between decoration, so a
// finished answer that quotes the question or the choice words in prose, a list or a table stays
// quiet. The OpenCode wide layout puts its key hints on the action row after a gap, and the
// remembered question for an action row includes the rows above it.
describe('review repairs, second round', () => {
  // The four examples from the review: finished answers where the question and choice words
  // appear in prose rows. Main read these as idle; the first head read them as waiting.
  it('review example 1: "Apply this change?" and "1. Allow once" in prose stay quiet', () => {
    const status = run('gemini', 'output', {
      flow: 'idle',
      screen: 'Apply this change? was the title in the dialog.\n1. Allow once was the correct choice in the example.\nAll done.\n> '
    })
    expect(status.state).not.toBe('waiting')
  })

  it('review example 2: "Permission required" and "1. Allow once" in prose stay quiet', () => {
    const status = run('opencode', 'output', {
      flow: 'idle',
      screen: 'Permission required is the header.\n1. Allow once is the first action.\nAll done.\n> '
    })
    expect(status.state).not.toBe('waiting')
  })

  it('review example 3: Codex question and pointed choice in prose stay quiet', () => {
    const status = run('codex', 'notify', {
      flow: 'idle',
      screen: 'Would you like to run the following command? is documented.\n› 1. Yes means approval in the example.\nAll done.\n> '
    })
    expect(status.state).not.toBe('waiting')
  })

  it('review example 4: "Question 1/2" and a pointed option in prose stay quiet', () => {
    const status = run('codex', 'notify', {
      flow: 'idle',
      screen: 'Question 1/2 means the first of two.\n› 1. Option 1 was the example.\nAll done.\n> '
    })
    expect(status.state).not.toBe('waiting')
  })

  // Ten more prose rows, invented: numbered, pointed and in a table. None may count as waiting.
  it('ten more prose rows that quote the dialog words stay quiet', () => {
    const screens: Array<[AgentKind, SignalSource, string]> = [
      ['gemini', 'output', 'The steps are:\n1. Apply this change? appears first.\n2. Allow once is picked.\n> '],
      ['gemini', 'output', 'See the table below.\n| Question | Choice |\n| Apply this change? | Allow once |\n> '],
      ['gemini', 'output', '❯ Apply this change? is what the dialog asks.\n> '],
      ['qwen', 'output', '1. Are you sure you want to proceed? is the question.\n2. Enter to confirm is the footer.\n> '],
      ['qwen', 'output', '› Yes, allow once was the picked choice.\n> '],
      ['codex', 'notify', 'The dialog asks:\n  Would you like to grant these permissions? is the title.\n> '],
      ['codex', 'notify', '1. Question 1/2 (2 unanswered) is the header text.\n> '],
      ['opencode', 'output', 'The row reads: △ Permission required is shown first.\n> '],
      ['opencode', 'output', 'Allow once  Always allow  Reject are the three actions listed.\n> '],
      ['opencode', 'output', '| Field 1 of 2 · 0/2 completed | is the form header |\n> ']
    ]
    for (const [agent, signals, screen] of screens) {
      const status = run(agent, signals, { flow: 'idle', screen })
      expect(status.state, `screen: ${JSON.stringify(screen)}`).not.toBe('waiting')
    }
  })

  // Review 2: the OpenCode wide layout puts the key hints on the same row as the buttons,
  // after a gap of at least three blanks (permission.tsx, justifyContent="space-between").
  it('opencode: reads the wide action row with its key hints after a gap', () => {
    const status = run('opencode', 'output', {
      flow: 'submit',
      screen: '  Allow once  Always allow  Reject             ⇆ select  enter confirm'
    })
    expect(status.state).toBe('waiting')
  })

  it('opencode: the wide action row with only two choices and hints reads as waiting', () => {
    const status = run('opencode', 'output', {
      flow: 'submit',
      screen: '  Allow once  Reject                   ⇆ select  enter confirm'
    })
    expect(status.state).toBe('waiting')
  })

  it('opencode: action words followed by prose after fewer than three blanks stay quiet', () => {
    const status = run('opencode', 'output', {
      flow: 'idle',
      screen: 'Allow once  Reject is the list of actions.\n> '
    })
    expect(status.state).not.toBe('waiting')
  })

  // Review 3: the remembered question for an action row includes the non-blank rows directly
  // above it, so a permission for another file counts as a new question.
  it('opencode: a permission for another file after an answer counts as a new question', () => {
    const s = new StatusTracker('opencode', 'output', { now: () => 1_000_000 })
    s.onInput('do the task\r')
    s.onScreen('△ Permission required\n  → Edit src/a.ts\nAllow once  Always allow  Reject')
    expect(s.get().state).toBe('waiting')
    s.onInput('\r')
    expect(s.get().state).toBe('working')
    // The next permission is for a different file: the rows above the action row differ.
    s.onScreen('△ Permission required\n  → Edit src/b.ts\nAllow once  Always allow  Reject')
    expect(s.get().state).toBe('waiting')
  })

  it('opencode: the same dialog drawn again in the same place stays answered (known limit)', () => {
    const s = new StatusTracker('opencode', 'output', { now: () => 1_000_000 })
    s.onInput('do the task\r')
    s.onScreen('△ Permission required\n  → Edit src/a.ts\nAllow once  Always allow  Reject')
    expect(s.get().state).toBe('waiting')
    s.onInput('\r')
    expect(s.get().state).toBe('working')
    // The very same dialog drawn again in the same place cannot be told apart from the old one.
    s.onScreen('△ Permission required\n  → Edit src/a.ts\nAllow once  Always allow  Reject')
    expect(s.get().state).not.toBe('waiting')
  })

  // Every real screen that counted before must still count. These are the exact rows from the
  // released sources, with links beside each fixture at the top of this file.
  it('all real dialog screens from the released sources still read as waiting', () => {
    const cases: Array<[AgentKind, SignalSource, string]> = [
      ['codex', 'notify', CODEX_DIALOG],
      ['codex', 'notify', CODEX_DIALOG_CLIPPED],
      ['codex', 'notify', CODEX_PERMISSIONS],
      ['codex', 'notify', CODEX_FORM],
      ['gemini', 'output', GEMINI_SHELL],
      ['gemini', 'output', GEMINI_EDIT],
      ['gemini', 'output', GEMINI_MCP],
      ['opencode', 'output', OPENCODE_PERMISSION],
      ['opencode', 'output', OPENCODE_PERMISSION_SAVE],
      ['opencode', 'output', OPENCODE_PERMISSION_DIFF],
      ['opencode', 'output', OPENCODE_FORM],
      ['qwen', 'output', QWEN_LOADING],
      ['qwen', 'output', QWEN_LOADING_CUT],
      ['qwen', 'output', QWEN_CONFIRM],
      ['qwen', 'output', QWEN_EDIT],
      ['qwen', 'output', QWEN_EXEC],
      ['qwen', 'output', QWEN_SHELL],
      ['aider', 'output', AIDER_CREATE],
      ['aider', 'output', AIDER_SHELL],
      ['aider', 'output', AIDER_URL],
      ['aider', 'output', AIDER_LINT]
    ]
    for (const [agent, signals, screen] of cases) {
      const status = run(agent, signals, { flow: 'submit', screen })
      expect(status.state, `agent ${agent} screen: ${JSON.stringify(screen)}`).toBe('waiting')
    }
  })
})

// Third round, after the comparison run showed the new head still said waiting on finished
// answers. Quoted rows ("> ...") and numbered list items ("1. ...") counted as dialog rows
// because >, digits and dots were decoration; the aider pattern matched anywhere in a row; the
// Qwen waiting line swallowed any trailing prose; and a complete dialog pasted into an answer
// counted even with answer text below it. A real dialog is the last thing on the screen apart
// from its own hints and the agent's input box, so the agent-specific patterns now require that.
describe('review repairs, third round', () => {
  it('aider: the prompt words quoted in a sentence, a list, a quote or a code block stay quiet', () => {
    const screens = [
      'The prompt ends with "Create new file? (Y)es/(N)o [Yes]: " in the source.\n> ',
      '- Create new file? (Y)es/(N)o [Yes]: \n> ',
      '> Create new file? (Y)es/(N)o [Yes]: \n> ',
      '```\nCreate new file? (Y)es/(N)o [Yes]: \n```\n> ',
      '| Prompt | Create new file? (Y)es/(N)o [Yes]: |\n> '
    ]
    for (const screen of screens) {
      const status = run('aider', 'output', { flow: 'idle', screen })
      expect(status.state, `screen: ${JSON.stringify(screen)}`).not.toBe('waiting')
    }
  })

  it('quoted rows and numbered list items are prose, not dialog rows', () => {
    const screens: Array<[AgentKind, SignalSource, string]> = [
      ['gemini', 'output', '> Apply this change?\n> ❯ Allow once\nAll done.\n> '],
      ['gemini', 'output', '1. Apply this change?\n2. Allow once\nAll done.\n> '],
      ['opencode', 'output', '> △ Permission required\n> Allow once  Always allow  Reject\nAll done.\n❯ '],
      ['opencode', 'output', '1. Field 1 of 2 · 0/2 completed\nAll done.\n❯ '],
      ['codex', 'notify', '> Would you like to run the following command?\n> › 1. Yes, proceed (y)\nAll done.\n> '],
      ['qwen', 'output', '> Are you sure you want to proceed?\n> Enter to confirm · Esc to cancel\nAll done.\n> ']
    ]
    for (const [agent, signals, screen] of screens) {
      const status = run(agent, signals, { flow: 'idle', screen })
      expect(status.state, `agent ${agent} screen: ${JSON.stringify(screen)}`).not.toBe('waiting')
    }
  })

  it('a dialog pasted into a code block stays quiet', () => {
    const screens: Array<[AgentKind, SignalSource, string]> = [
      ['opencode', 'output', '```\n△ Permission required\n Allow once  Always allow  Reject\n```\nAll done.\n❯ '],
      ['opencode', 'output', '```\nAllow once  Always allow  Reject\n```\nAll done.\n❯ '],
      ['opencode', 'output', '```\nField 1 of 2 · 0/2 completed\n```\nAll done.\n❯ '],
      ['qwen', 'output', '```\n  ⠏ Waiting for user confirmation...\n```\nAll done.\n> '],
      ['gemini', 'output', '```\nApply this change?\n❯ Allow once\n```\nAll done.\n> ']
    ]
    for (const [agent, signals, screen] of screens) {
      const status = run(agent, signals, { flow: 'idle', screen })
      expect(status.state, `agent ${agent} screen: ${JSON.stringify(screen)}`).not.toBe('waiting')
    }
  })

  it('a complete dialog pasted into an answer with text below it stays quiet', () => {
    const screens: Array<[AgentKind, SignalSource, string]> = [
      [
        'gemini',
        'output',
        'Here is the dialog it shows:\nApply this change?\n❯ Allow once\n  Allow for this session\n  No, suggest changes (esc)\nAll done.\n> '
      ],
      [
        'opencode',
        'output',
        'Here is the dialog:\n△ Permission required\n Allow once  Always allow  Reject\n⇆ select  enter confirm\nAll done.\n❯ '
      ],
      [
        'qwen',
        'output',
        'As documented:\nAre you sure you want to remove this directory from the workspace?\nEnter to confirm · Esc to cancel\nAll done.\n> '
      ],
      [
        'qwen',
        'output',
        'As documented:\n  ⠏ Waiting for user confirmation...\nAll done.\n> '
      ]
    ]
    for (const [agent, signals, screen] of screens) {
      const status = run(agent, signals, { flow: 'idle', screen })
      expect(status.state, `agent ${agent} screen: ${JSON.stringify(screen)}`).not.toBe('waiting')
    }
  })

  it('the OpenCode wide action row followed by prose after a gap stays quiet', () => {
    const status = run('opencode', 'output', {
      flow: 'idle',
      screen: 'Allow once   Always allow   Reject   are the three actions listed.\n❯ '
    })
    expect(status.state).not.toBe('waiting')
  })

  it('qwen: the waiting words inside a prose row stay quiet', () => {
    const status = run('qwen', 'output', { flow: 'idle', screen: 'Waiting for user input is expected here.\n> ' })
    expect(status.state).not.toBe('waiting')
  })

  it('a complete dialog pasted as the last thing before the input prompt still counts (known limit)', () => {
    // Row for row this is indistinguishable from a real dialog screen: the dialog is the last
    // thing on the screen apart from the agent's input box. The comparison run counts how often
    // this happens; no row-based rule can tell these apart.
    const status = run('gemini', 'output', {
      flow: 'idle',
      screen: 'As documented:\nApply this change?\n❯ Allow once\n  Allow for this session\n  No, suggest changes (esc)\n> '
    })
    expect(status.state).toBe('waiting')
  })

  it('a dialog row the terminal wrapped keeps counting: the continuation below is not answer text', () => {
    // The Codex form footer is longer than a 60-column pane, so the terminal wraps it onto a
    // continuation row. That continuation is part of the footer, not text below the dialog.
    const screen =
      '  Question 1/2 (2 unanswered)\n  Choose an option.\n\n  › 1. Option 1  First choice.\n    2. Option 2  Second choice.\n\n  tab to add notes | enter to submit answer | esc to interr\nupt'
    const status = run('codex', 'notify', {
      flow: 'submit',
      screen,
      wrapped: [false, false, false, false, false, false, false, true]
    })
    expect(status.state).toBe('waiting')
    // Without the wrap bit the continuation looks like answer text below the dialog.
    const blind = run('codex', 'notify', { flow: 'submit', screen })
    expect(blind.state).not.toBe('waiting')
  })

  it('the OpenCode wide action row wrapped by a narrow pane keeps counting', () => {
    const status = run('opencode', 'output', {
      flow: 'submit',
      screen: '  Allow once  Always allow  Reject             ⇆ sele\nct  enter confirm',
      wrapped: [false, true]
    })
    expect(status.state).toBe('waiting')
  })
})
