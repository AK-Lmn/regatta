import { describe, expect, it } from 'vitest'
import { Terminal as HeadlessTerminal } from '@xterm/headless'
import type { AgentKind, SignalSource } from '../../shared/types'
import { readRows } from './rows'
import { StatusTracker } from './tracker'

// The screens of Codex and Gemini are the rendered snapshots in their own repositories, with other commands
// in some. Those of Qwen Code, OpenCode and Aider are put together from their sources (see dialogs.ts).

const CODEX_COMMAND = `  Would you like to run the following command?

  Reason: need filesystem access

  $ cat /tmp/readme.txt


› 1. Yes, proceed (y)
  2. No, and tell Codex what to do differently (esc)

  Press enter to confirm or esc to cancel`

const CODEX_OTHER_THREAD = `  Would you like to run the following command?

  Thread: Robie [explorer]

  $ echo hi


› 1. Yes, proceed (y)
  2. No, and tell Codex what to do differently (esc)

  Press enter to confirm or esc to cancel or o to open thread`

const CODEX_FORM = `  Question 1/2 (2 unanswered)
  Choose an option.

  › 1. Option 1  First choice.
    2. Option 2  Second choice.
    3. Option 3  Third choice.

  tab to add notes | enter to submit answer | ←/→ to navigate questions | esc to interrupt`

const CODEX_FORM_NARROW = `  Question 1/2 (2 unanswered)
  Choose an option.

    1. Option 1  First choice.
  › 2. Option 2  Second choice.
    3. Option 3  Third choice.

  tab to add notes | enter to submit answer
  ←/→ to navigate questions | esc to interrupt`

const CODEX_FORM_NOTES = `  Question 1/1 (1 unanswered)
  Choose an option.

  › 1. Option 1  First choice.
    2. Option 2  Second choice.

  › Add notes

  tab or esc to clear notes | enter to submit answer`

const CODEX_FORM_TEXT = `  Question 2/2 (2 unanswered)
  Share details.

  › Type your answer (optional)

  enter to submit all | ⌃p / ⌃n change question | esc to interrupt`

const CODEX_FORM_UNANSWERED = `  Submit with unanswered questions?
  2 unanswered questions

  › 1. Proceed  Submit with 2 unanswered questions
    2. Go back  Return to the first unanswered question

  Press enter to confirm or esc to go back`

const GEMINI_EDIT = `╭──────────────────────────────────────────────────────────────────────────────╮
│  No changes detected.                                                        │
╰──────────────────────────────────────────────────────────────────────────────╯
Apply this change?

● 1. Allow once
  2. Allow for this session
  3. Allow for this file in all future sessions ~/.gemini/policies/auto-saved.toml
  4. Modify with external editor
  5. No, suggest changes (esc)`

const GEMINI_SHELL = `Allow execution of [Shell]?

● 1. Allow once
  2. Allow for this session
  3. No, suggest changes (esc)`

// ToolConfirmationQueue.tsx draws its frame around the same rows, with a scroll bar beside it when the edit is long.
const GEMINI_FRAMED = `│ Apply this change?                                                │█
│                                                                   │█
│   1. Allow once                                                   │█
│ ● 2. Allow for this session                                       │█
│   3. Allow for this file in all future sessions ~/.gemini/polici… │█
│   4. Modify with external editor                                  │█
│   5. No, suggest changes (esc)                                    │█
╰───────────────────────────────────────────────────────────────────╯█`

// The end of the scroll bar can be half a cell, also below the frame.
const GEMINI_SCROLLED = `${GEMINI_FRAMED.replace(/█$/u, '▄')}\n${' '.repeat(69)}▀`

const GEMINI_MCP = `Allow execution of MCP tool "grep" from server "docs"?

● 1. Allow once
  2. Allow tool for this session
  3. Allow all server tools for this session
  4. No, suggest changes (esc)`

const QWEN_EDIT = `Apply this change?

› 1. Yes, allow once
  2. Yes, allow always
  3. Modify with external editor
  4. No, suggest changes (esc)`

const QWEN_LINE = `${QWEN_EDIT}

  ⠏ Waiting for user confirmation...`

const QWEN_LINE_CUT = '  1. Yes, allow once\n  ⠏ Waiting for user confirma…'

const OPENCODE_WIDE = `△ Permission required
  → Edit src/a.ts

   Allow once   Always allow   Reject                    ctrl+f fullscreen  ⇆ select  enter confirm`

const OPENCODE_NARROW = `△ Permission required
  → Edit src/a.ts

   Allow once   Always allow   Reject
  ⇆ select  enter confirm`

const OPENCODE_ALWAYS = `△ Always allow

   Confirm   Cancel        ⇆ select  enter confirm`

const OPENCODE_REASON = `△ Reject permission
  Tell OpenCode what to do differently

  enter confirm  esc cancel`

const OPENCODE_REASON_TYPED = `  ┃  Reject permission
  ┃  Tell OpenCode what to do differently
  ┃  not yet                                      enter confirm  esc cancel`

const OPENCODE_FORM = `  Format the output
  Field 1 of 2 · 0/2 completed
  Choose a format
  1. JSON
  2. Text
  ⇆ tab  ↑↓ select  enter confirm  esc dismiss`

const OPENCODE_FORM_SINGLE = `  What is the name?
  enter submit  esc dismiss`

const AIDER_CREATE = 'src/new_feature.py\nCreate new file? (Y)es/(N)o [Yes]: '
const AIDER_SHELL = "npm test\nRun shell command? (Y)es/(N)o/(S)kip all/(D)on't ask again [Yes]: "
const AIDER_URL = "https://example.com\nAdd URL to the chat? (Y)es/(N)o/(A)ll/(S)kip all/(D)on't ask again [Yes]: "
const AIDER_OUTPUT = 'Add 1.2k tokens of command output to the chat? (Y)es/(N)o [Yes]: '
const AIDER_NEWS = "Would you like to see what's new in this version? (Y)es/(N)o [Yes]: "
const AIDER_TYPING = 'Attempt to fix lint errors? (Y)es/(N)o [Yes]: n'

// First screens, before the first prompt. The Codex rows are the rendered snapshots of 0.180.0 in
// codex-rs/tui/src/onboarding/snapshots (tag rust-v0.180.0), without their frontmatter. The Gemini and
// Qwen rows are put together from their sources at v0.74.1 and v0.32.0 (AuthDialog.tsx,
// FolderTrustDialog.tsx, ThemeDialog.tsx) in the select style their own ThemeDialog snapshots show.

const CODEX_TRUST = `  Folder access
  C:\\Example\\Project

  Trust this folder? Codex can read, edit, and run files here,
  subject to your permission settings. Folder settings can run code
  automatically, even without a model request. Continue only if you
  trust these files. Your trust decision will be saved.

› 1. Trust and continue
  2. Quit

  enter continue and create sandbox · esc quit`

const CODEX_TRUST_NARROW = `  Folder access
  workspace/…/repository
  Trust this folder? Codex can read,
  edit, and run files here, subject to
  your permission settings. Folder
  settings can run code automatically,
  even without a model request.
  Continue only if you trust these
  files. Your trust decision will be
  saved.
› 1. Trust and continue
  2. Quit
  enter continue · esc quit`

const CODEX_TRUST_BACK = `  Folder access
  /workspace/project

  Config, hooks, and exec policies from untrusted folders stay
  disabled. Trusted project folders can still contribute settings.
  Skills still load, and tools follow your permission settings.
  Opening will not change saved trust.

› 1. Open restricted
  2. Back to Agent Command Center

  enter continue · esc back`

const CODEX_SIGN_IN = `  Sign in with ChatGPT to use Codex as part of your paid plan
  or connect an API key for usage-based billing

> 1. Sign in with ChatGPT
  2. Sign in with Device Code
  3. Sign in another way
  Press enter to continue`

const CODEX_SIGN_IN_OTHER = `  Sign in another way

> 1. Use an OpenAI API key
  2. Use Amazon Bedrock
  3. Use Google Cloud Vertex AI
  4. Use a custom provider or gateway
  Press enter to continue
  Press esc to go back`

const CODEX_API_KEY = `> Use your own OpenAI API key for usage-based billing

  Paste or type your API key below.

╭API key───────────────────────────────────────────────────────────────────────╮
│Paste or type your API key                                                    │
╰──────────────────────────────────────────────────────────────────────────────╯
  Press enter to save
  Press esc to go back`

const CODEX_GOV_CLOUD = `Using Codex with AWS GovCloud

You are using Codex with AWS GovCloud. Please ensure you or your
administrator have read the application configuration and security
guidance before proceeding.

> Acknowledge

  Press enter to continue`

const CODEX_WELCOME = `  Welcome to Codex, OpenAI's command-line coding agent`

/** A round frame of 80 columns, as Gemini CLI and Qwen Code draw their dialogs; '' is a blank row inside it. */
function roundFrame(rows: string[]): string {
  const width = 78
  const body = rows.map((r) => (r === '' ? `│${' '.repeat(width)}│` : `│ ${r.padEnd(width - 1)}│`))
  return [`╭${'─'.repeat(width)}╮`, ...body, `╰${'─'.repeat(width)}╯`].join('\n')
}

const GEMINI_AUTH = roundFrame([
  '',
  '? Get started',
  '',
  '  How would you like to authenticate for this project?',
  '',
  '● 1. Sign in with Google',
  '  2. Use Gemini API Key',
  '  3. Vertex AI',
  '',
  '  (Use Enter to select)',
  '',
  '  Terms of Services and Privacy Notice for Gemini CLI',
  '',
  '  https://geminicli.com/docs/resources/tos-privacy/',
  ''
])

const GEMINI_TRUST = roundFrame([
  'Do you trust the files in this folder?',
  '',
  'Trusting a folder allows Gemini CLI to load its local configurations,',
  'including custom commands, hooks, MCP servers, agent skills, and settings.',
  '',
  '● 1. Trust folder (project)',
  "  2. Trust parent folder (workspace)",
  "  3. Don't trust",
  ''
])

const GEMINI_THEME = roundFrame([
  '',
  '> Select Theme                               Preview',
  '▲                                            ┌─────────────────────────────────────────────────┐',
  '   1. ANSI Dark                              │                                                 │',
  '   2. Atom One Dark                          │ 1 # function                                    │',
  '●  4. Default Dark (Matches terminal)        │ 3     a, b = 0, 1                               │',
  '   5. Dracula Dark                           │ 4     for _ in range(n):                        │',
  '▼                                            └─────────────────────────────────────────────────┘',
  '',
  '(Use Enter to select, Tab to configure scope, Esc to close)',
  ''
])

const QWEN_THEME = roundFrame([
  '',
  '> Select Theme                               Preview',
  '▲                                            ┌─────────────────────────────────────────────────┐',
  '›  1. Auto Auto                              │                                                 │',
  '   2. Qwen Light Light                       │ 1 # function                                    │',
  '   3. Qwen Dark Dark                         │ 2 def fibonacci(n):                             │',
  '▼                                            └─────────────────────────────────────────────────┘',
  '',
  '(Use Enter to select, Tab to configure scope)',
  ''
])

const QWEN_AUTH = roundFrame([
  'Connect a Provider',
  '',
  '● 1. QwenCloud',
  '  2. Alibaba ModelStudio',
  '  3. Third-party Providers',
  '  4. Custom Provider',
  '',
  'Enter to select, ↑↓ to navigate, Esc to go back'
])

const SIGNALS: Partial<Record<AgentKind, SignalSource>> = { codex: 'notify' }

function tracker(agent: AgentKind): StatusTracker {
  return new StatusTracker(agent, SIGNALS[agent] ?? 'output', { now: () => 1_000_000 })
}

/** What a screen is read as while the agent has a prompt to work on. */
function read(agent: AgentKind, screen: string): string {
  const s = tracker(agent)
  s.onInput('do the task\r')
  s.onScreen(screen)
  return s.get().state
}

describe('open dialogs', () => {
  const open: Array<[AgentKind, string, string]> = [
    ['codex', 'a command', CODEX_COMMAND],
    ['codex', 'a command of another thread', CODEX_OTHER_THREAD],
    ['codex', 'a question form', CODEX_FORM],
    ['codex', 'a question form in a narrow pane', CODEX_FORM_NARROW],
    ['codex', 'a question form with notes', CODEX_FORM_NOTES],
    ['codex', 'a question to write an answer to', CODEX_FORM_TEXT],
    ['codex', 'the question about open questions', CODEX_FORM_UNANSWERED],
    ['gemini', 'an edit', GEMINI_EDIT],
    ['gemini', 'a command', GEMINI_SHELL],
    ['gemini', 'a long edit in a frame with a scroll bar', GEMINI_FRAMED],
    ['gemini', 'a long edit, scrolled', GEMINI_SCROLLED],
    ['gemini', 'an MCP tool', GEMINI_MCP],
    ['qwen', 'an edit', QWEN_EDIT],
    ['qwen', 'the waiting line', QWEN_LINE],
    ['qwen', 'the waiting line in a narrow pane', QWEN_LINE_CUT],
    ['opencode', 'a permission', OPENCODE_WIDE],
    ['opencode', 'a permission in a narrow pane', OPENCODE_NARROW],
    ['opencode', 'the second question of always allow', OPENCODE_ALWAYS],
    ['opencode', 'the reason for a rejection', OPENCODE_REASON],
    ['opencode', 'the reason being typed', OPENCODE_REASON_TYPED],
    ['opencode', 'a form', OPENCODE_FORM],
    ['opencode', 'a form with one field', OPENCODE_FORM_SINGLE],
    ['aider', 'a new file', AIDER_CREATE],
    ['aider', 'a command', AIDER_SHELL],
    ['aider', 'a web page', AIDER_URL],
    ['aider', 'the output of a command', AIDER_OUTPUT],
    ['aider', 'the news', AIDER_NEWS],
    ['aider', 'an answer being typed', AIDER_TYPING]
  ]
  it.each(open)('%s waits: %s', (agent, _name, screen) => {
    expect(read(agent, screen)).toBe('waiting')
  })

  it.each(open)('%s does not wait when an answer shows: %s', (agent, _name, screen) => {
    // patterns.ts has always read these words as a question, wherever they stand.
    if (/press enter to confirm/i.test(screen)) return
    for (const end of ['\n> ', '\nAll done.\n> ']) expect(read(agent, screen + end)).not.toBe('waiting')
  })
})

describe('answers about dialogs', () => {
  const closed: Array<[AgentKind, string]> = [
    // The three screens of the last review.
    ['gemini', 'The prompt ended this way:\nApply this change?\n❯ Allow once\nYes, I applied it and verified the result.\n> '],
    ['opencode', 'The form showed this exact status row:\nField 1 of 2 · 0/2 completed\nThen I chose JSON and submitted it.\nAll done.\n> '],
    ['codex', 'The prompt ended this way:\nWould you like to run the following command?\n› 1. Yes, proceed (y)\n2. Run the tests first\n3. Review the diff second\n> '],
    // Still being written, so there is no input box below yet.
    ['gemini', 'The steps:\n1. Allow once\n2. No, suggest changes (esc)'],
    ['gemini', '● 1. Allow once\n  2. Then run the tests\n  3. No changes are needed'],
    ['gemini', '● 1. Allow once\n  3. No, suggest changes (esc)'],
    ['gemini', '● 1. Allow once\n  2. No, suggest changes (esc)\n     That was the last choice.'],
    ['qwen', 'It says ⠏ Waiting for user confirmation... while it waits.'],
    ['qwen', '  ⠏ Waiting for user comments'],
    ['opencode', 'Allow once  Always allow  Reject are the three actions.'],
    ['opencode', 'Press enter confirm or esc dismiss in the form.'],
    ['codex', 'Use tab to add notes | enter to submit answer'],
    ['aider', '- Create new file? (Y)es/(N)o [Yes]: '],
    ['aider', 'Aider prints "Create new file? (Y)es/(N)o [Yes]: " and reads a line.'],
    // An answer that still comes in, without an input box below it.
    ['aider', 'The prompt to write is Create new file? (Y)es/(N)o [Yes]:'],
    ['aider', 'Shall I go on? (Y)es/(N)o [Yes]:'],
    // Another agent's dialog, for example in the output of a test.
    ['gemini', AIDER_CREATE],
    ['aider', GEMINI_SHELL]
  ]
  it.each(closed)('%s does not wait: %j', (agent, screen) => {
    expect(read(agent, screen)).not.toBe('waiting')
  })
})

describe('one dialog after another', () => {
  it.each([
    ['codex', CODEX_COMMAND, CODEX_COMMAND.replace('readme', 'other')],
    ['codex', CODEX_FORM, CODEX_FORM_TEXT],
    ['gemini', GEMINI_SHELL, GEMINI_MCP],
    ['opencode', OPENCODE_WIDE, OPENCODE_WIDE.replace('a.ts', 'b.ts')],
    ['opencode', OPENCODE_WIDE, OPENCODE_ALWAYS],
    ['aider', AIDER_CREATE, `${AIDER_CREATE}y\nsrc/b.py\nCreate new file? (Y)es/(N)o [Yes]: `]
  ] as Array<[AgentKind, string, string]>)('%s: an answered one is over, the next one waits (%#)', (agent, first, second) => {
    const s = tracker(agent)
    s.onInput('do the task\r')
    s.onScreen(first)
    expect(s.get().state).toBe('waiting')
    s.onInput('\r')
    expect(s.get().state).toBe('working')
    s.onScreen(first)
    expect(s.get().state).toBe('working')
    s.onScreen(second)
    expect(s.get().state).toBe('waiting')
  })

  it.each([
    ['codex', CODEX_COMMAND],
    ['gemini', GEMINI_SHELL],
    ['opencode', OPENCODE_NARROW],
    ['aider', AIDER_CREATE]
  ] as Array<[AgentKind, string]>)('%s: the very same one waits again once the first is gone', (agent, screen) => {
    const s = tracker(agent)
    s.onInput('do the task\r')
    s.onScreen(screen)
    s.onInput('\r')
    s.onScreen('Reading a file')
    expect(s.get().state).toBe('working')
    s.onScreen(screen)
    expect(s.get().state).toBe('waiting')
  })

  it('moving the pointer does not make an answered dialog a new one', () => {
    const s = tracker('gemini')
    s.onScreen(GEMINI_SHELL)
    s.onInput('\r')
    s.onScreen(GEMINI_SHELL.replace('● 1', '  1').replace('  3', '● 3'))
    expect(s.get().state).toBe('working')
  })
})

describe('first screens, before the first prompt', () => {
  const first: Array<[AgentKind, string, string, string]> = [
    ['codex', 'the folder trust screen', CODEX_TRUST, 'asked to trust this folder'],
    ['codex', 'the folder trust screen in a narrow pane', CODEX_TRUST_NARROW, 'asked to trust this folder'],
    ['codex', 'the restricted folder screen', CODEX_TRUST_BACK, 'asked to trust this folder'],
    ['codex', 'the sign-in menu', CODEX_SIGN_IN, 'asked to sign in'],
    ['codex', 'the sign-in menu another way', CODEX_SIGN_IN_OTHER, 'asked to sign in'],
    ['codex', 'the API key entry', CODEX_API_KEY, 'asked for a text answer'],
    ['codex', 'the GovCloud warning', CODEX_GOV_CLOUD, 'asked a question'],
    ['gemini', 'the authentication dialog', GEMINI_AUTH, 'asked to sign in'],
    ['gemini', 'the folder trust dialog', GEMINI_TRUST, 'asked to trust this folder'],
    ['gemini', 'the theme dialog', GEMINI_THEME, 'asked to choose a theme'],
    ['qwen', 'the theme dialog', QWEN_THEME, 'asked to choose a theme'],
    ['qwen', 'the provider dialog', QWEN_AUTH, 'asked to sign in']
  ]
  it.each(first)('%s waits on %s: %s', (agent, _name, screen, reason) => {
    const s = tracker(agent)
    s.onScreen(screen)
    expect(s.get().state).toBe('waiting')
    expect(s.get().reason).toBe(reason)
  })

  it.each(first)('%s does not wait on its own rules when an input box stands below: %s', (agent, _name, screen) => {
    const s = tracker(agent)
    s.onInput('do the task\r')
    s.onScreen(`${screen}\n> `)
    if (/press enter to (?:continue|confirm)/i.test(screen)) {
      // patterns.ts has always read these words as a question, wherever they stand; that is older
      // behavior, not one of the first-screen rules, which are anchored on the lowest row.
      expect(s.get().reason).toBe('press Enter to continue')
    } else {
      expect(s.get().state).not.toBe('waiting')
    }
  })

  it('codex does not wait on its welcome screen', () => {
    expect(read('codex', CODEX_WELCOME)).not.toBe('waiting')
  })

  it('gemini does not wait on a framed answer with a pointed list and no dialog marker', () => {
    const screen = roundFrame(['Here is what I found:', '', '● 1. First result', '  2. Second result', ''])
    expect(read('gemini', screen)).not.toBe('waiting')
  })
})

describe('rows of a narrow pane', () => {
  async function terminal(cols: number, ...writes: string[]): Promise<HeadlessTerminal> {
    const term = new HeadlessTerminal({ cols, rows: 10, allowProposedApi: true })
    for (const text of writes) await new Promise<void>((done) => term.write(text, done))
    return term
  }

  it('aider: puts a broken question together, with the cursor on it', async () => {
    const term = await terminal(40, AIDER_SHELL.replaceAll('\n', '\r\n'))
    const { rows, cursorRow } = readRows(term.buffer.active, term.rows, true)
    expect(rows[1]!.trimEnd()).toBe("Run shell command? (Y)es/(N)o/(S)kip all/(D)on't ask again [Yes]:")
    expect(cursorRow).toBe(1)
    expect(read('aider', rows.join('\n'))).toBe('waiting')
  })

  it('aider: keeps the blank at the edge', async () => {
    const line = `${'x'.repeat(39)} next word`
    const term = await terminal(40, line)
    expect(readRows(term.buffer.active, term.rows, true).rows[0]!.trimEnd()).toBe(line)
  })

  it('the others: a mark left from an earlier drawing joins nothing', async () => {
    // 26 letters break at 20 columns. Then both rows are written over, and the mark on the second one stays.
    const term = await terminal(20, 'abcdefghijklmnopqrstuvwxyz', '\x1b[1;1Hthe answer          \x1b[2;1H>     ')
    expect(term.buffer.active.getLine(1)?.isWrapped).toBe(true)
    const { rows, cursorRow } = readRows(term.buffer.active, term.rows, false)
    expect(rows.slice(0, 2).map((row) => row.trimEnd())).toEqual(['the answer', '>'])
    expect(cursorRow).toBe(1)
    expect(read('gemini', rows.join('\n'))).toBe('idle')
  })
})
