// StatusTracker: one per session. Pure logic, no Electron, so it is fully unit tested.
//
// Inputs:
//   onOutput  raw pty chunks (only used as an activity signal)
//   onScreen  the text currently visible on the session's screen (from a headless terminal)
//   onInput   what the user typed
//   onHook    events the agent reports itself (Claude Code hooks, Codex notify)
//   onExit    process exit
//   tick      time passing
//
// Silence never counts as finished. A silent agent is "quiet" until something says otherwise.

import type { AgentKind, SessionState, SessionStatus, SignalSource } from '../../shared/types'
import { hasVisibleText } from './ansi'
import {
  KEY_HINT_FOOTER,
  looksLikeAgentPrompt,
  looksLikeShellPrompt,
  matchBusy,
  matchWaitingAt,
  matchWorking,
  type Pattern
} from './patterns'

export interface TrackerOptions {
  now?: () => number
  /** Silence after which a working or starting session becomes quiet. */
  quietAfterMs?: number
  /** How long after the user presses Enter new output still counts as the agent working. */
  submitWindowMs?: number
  /** How long a hook keeps authority over working and idle. */
  hookAuthorityMs?: number
}

const FINAL: SessionState[] = ['done', 'failed']
/** What a program prints this soon after a key can be its echo, or it draws itself again. It can also be work. */
const ECHO_MS = 1000

export class StatusTracker {
  private status: SessionStatus
  private lastOutputAt = 0
  private lastSubmitAt = 0
  private lastHookAt = 0
  /** When the last input without Enter came, or another size. */
  private touchedAt = -Infinity
  /** It is "working", but all it did since then was to answer keys. */
  private echo = false
  /** The screen ended with a prompt and nothing behind it. */
  private bare = false
  /** Text of the question currently shown, and of the last question the user answered. */
  private liveQuestion: string | null = null
  private answeredQuestion: string | null = null
  /** How often the answered question stood on screen when it was answered, less what scrolled away since. */
  private answeredCopies = 0
  private visibleCopies = 0
  private readonly now: () => number
  private readonly quietAfterMs: number
  private readonly submitWindowMs: number
  private readonly hookAuthorityMs: number

  constructor(
    private readonly agent: AgentKind,
    private readonly signals: SignalSource,
    opts: TrackerOptions = {}
  ) {
    this.now = opts.now ?? Date.now
    this.quietAfterMs = opts.quietAfterMs ?? 8000
    this.submitWindowMs = opts.submitWindowMs ?? 30000
    this.hookAuthorityMs = opts.hookAuthorityMs ?? 10 * 60 * 1000
    this.status = { state: 'starting', since: this.now(), reason: 'launched', source: 'process' }
  }

  /** What it does as far as anybody can tell. Whatever protects files or work goes by this. */
  get(): SessionStatus {
    return this.status
  }

  /** The pane only answered keys since it last rested. That is mostly the echo of a prompt being written, but not surely. */
  onlyAnswersKeys(): boolean {
    return this.echo
  }

  /** What the pane says. "Quiet" while it only answers keys: nobody has given it a new prompt, and it may be at work. */
  shown(): SessionStatus {
    return this.echo ? { ...this.status, state: 'quiet', reason: 'answers what you type' } : this.status
  }

  /** The screen, as last read, ends with a prompt and nothing behind it. */
  atBarePrompt(): boolean {
    return this.bare
  }

  /** Raw output arrived. Only counts as activity. */
  onOutput(chunk: string): SessionStatus | null {
    if (this.isFinal() || !hasVisibleText(chunk)) return null
    const t = this.now()
    this.lastOutputAt = t
    if (this.hookAuthority(t)) return null
    const submittedRecently = this.lastSubmitAt > 0 && t - this.lastSubmitAt <= this.submitWindowMs
    const s = this.status.state
    const answers = this.agent !== 'shell' && t >= this.touchedAt && t - this.touchedAt <= ECHO_MS
    if (s === 'working' && this.echo && !answers) {
      this.echo = false
      return this.status
    }
    if (answers && (s === 'quiet' || ((s === 'starting' || s === 'idle') && submittedRecently))) {
      this.set('working', 'printing output', 'output')
      this.echo = true
      return this.status
    }
    if (s === 'quiet') return this.set('working', 'printing output', 'output')
    if ((s === 'starting' || s === 'idle') && submittedRecently && this.agent !== 'shell') {
      return this.set('working', 'printing output', 'output')
    }
    if (s === 'idle' && submittedRecently && this.agent === 'shell') {
      return this.set('working', 'running a command', 'output')
    }
    return null
  }

  /**
   * The text now visible on screen, one entry per row, the row the cursor is on (-1 if unknown),
   * and per row whether the terminal wrapped it onto the row above (a continuation row).
   * Called after output settles.
   */
  onScreen(screen: string, cursorRow = -1, wrapped: boolean[] = []): SessionStatus | null {
    if (this.isFinal()) return null
    const filled = screen
      .split('\n')
      .map((text, row) => ({ text, row, wrapped: wrapped[row] === true }))
      .filter((r) => r.text.trim().length > 0)
    const recent = filled.slice(-8)
    const texts = recent.map((r) => r.text)
    const recentWrapped = recent.map((r) => r.wrapped)
    const bottom = texts.join('\n')
    const lastLine = filled[filled.length - 1]?.text ?? ''
    this.bare = looksLikeShellPrompt(this.agent, lastLine) || looksLikeAgentPrompt(this.agent, lastLine)

    // An answered question that left the screen no longer suppresses a new one with the same words.
    // A question can span several rows (an OpenCode action row with the rows above it), so the
    // first row of the remembered text is what a visible copy starts with.
    if (this.answeredQuestion !== null) {
      const firstLine = this.answeredQuestion.split('\n')[0]!
      if (!recent.some((r) => r.text.trim().startsWith(firstLine))) {
        this.answeredQuestion = null
      }
    }
    // Every copy that was there when the user answered is answered. One more copy below them is a new question.
    const copies = (question: string | null): number => {
      if (question === null) return 0
      const firstLine = question.split('\n')[0]!
      return filled.filter((r) => r.text.trim().startsWith(firstLine)).length
    }
    this.answeredCopies = Math.min(this.answeredCopies, copies(this.answeredQuestion))
    const asksAgain = copies(this.answeredQuestion) > this.answeredCopies

    // The lowest question on screen is live if the cursor sits on it, or if nobody answered it
    // and the agent has not started working again below it.
    let hint: { text: string; row: number; pattern: Pattern; below: string } | null = null
    let sawQuestion = false
    for (let k = recent.length - 1; k >= 0; k--) {
      const line = recent[k]!
      const pattern = matchWaitingAt(texts, k, this.agent, recentWrapped)
      if (!pattern) continue
      const below = texts.slice(k + 1).join('\n')
      // A key hint footer such as "press enter to confirm or esc to cancel" belongs to the
      // dialog above it. Look for the question itself first and fall back to the hint.
      if (pattern.hint && KEY_HINT_FOOTER.test(line.text)) {
        hint ??= { text: line.text, row: line.row, pattern, below }
        continue
      }
      sawQuestion = true
      // For an action row the row alone does not say what the permission is for, so the identity
      // includes the non-blank rows directly above it in the visible part. The very same dialog
      // drawn again in the same place cannot be told apart from the old one.
      let identity = line.text.trim()
      if (pattern.actionRow) {
        const above: string[] = []
        for (let j = k - 1; j >= 0; j--) {
          const t = texts[j]!.trim()
          if (t === '') break
          above.unshift(t)
        }
        identity = [...above, identity].join('\n')
      }
      if (this.questionIsLive(identity, line.row, pattern, below, cursorRow, asksAgain)) {
        this.liveQuestion = identity
        this.visibleCopies = copies(this.liveQuestion)
        return this.set('waiting', pattern.label, 'output')
      }
      break
    }
    if (!sawQuestion && hint && this.questionIsLive(hint.text, hint.row, hint.pattern, hint.below, cursorRow, asksAgain)) {
      this.liveQuestion = hint.text.trim()
      this.visibleCopies = copies(this.liveQuestion)
      return this.set('waiting', hint.pattern.label, 'output')
    }

    if (this.status.state === 'waiting' && this.status.source === 'output') {
      // The question left the screen or was answered.
      return this.set('working', 'answered', 'output')
    }

    const t = this.now()
    const authority = this.hookAuthority(t)
    if (!authority) {
      const working = matchWorking(bottom)
      if (working) return this.set('working', working.label, 'output')
    }

    if (looksLikeShellPrompt(this.agent, lastLine)) return this.set('idle', 'shell prompt', 'output')
    if (!authority && looksLikeAgentPrompt(this.agent, lastLine)) {
      return this.set('idle', this.status.state === 'starting' ? 'at its prompt' : 'back at its prompt', 'output')
    }
    return null
  }

  /** The user typed into the pane, or it got another size (no data). Enter counts as a submit. */
  onInput(data: string, submit = /[\r\n]/.test(data)): SessionStatus | null {
    if (this.isFinal()) return null
    if (!submit) {
      this.touchedAt = this.now()
      return null
    }
    this.touchedAt = -Infinity
    this.lastSubmitAt = this.now()
    const s = this.status.state
    if (s === 'waiting') {
      this.answeredQuestion = this.liveQuestion
      this.answeredCopies = this.visibleCopies
      return this.set('working', 'answered', 'input')
    }
    if (this.agent === 'shell') return null
    if (s === 'idle' || s === 'quiet' || s === 'starting' || this.echo) return this.set('working', 'prompt sent', 'input')
    return null
  }

  /**
   * An agent reported an event. `event` is a Claude Code hook name, or "notify" for Codex.
   * `payload` is the JSON the agent sent.
   */
  onHook(event: string, payload: unknown): SessionStatus | null {
    if (this.isFinal()) return null
    this.lastHookAt = this.now()
    const p = typeof payload === 'object' && payload !== null ? (payload as Record<string, unknown>) : {}
    const message = String(p['message'] ?? '')
    const type = String(p['type'] ?? '')
    switch (event) {
      case 'SessionStart':
        return this.set('idle', 'ready for a prompt', 'hook')
      case 'UserPromptSubmit':
      case 'PreToolUse':
      case 'PostToolUse':
      case 'SubagentStop':
      case 'PreCompact':
        return this.set('working', 'working', 'hook')
      case 'Notification': {
        switch (p['notification_type']) {
          case 'idle_prompt':
            return this.set('idle', 'ready for a prompt', 'hook')
          case 'permission_prompt':
          case 'elicitation_dialog':
          case 'elicitation_url_dialog':
          case 'agent_needs_input':
          case 'quota_auto_resume_stale':
          case 'quota_auto_resume_disabled':
            return this.set('waiting', message || 'needs you', 'hook')
          case 'auth_success':
          case 'auth_storage_failure':
          case 'agent_completed':
          case 'elicitation_complete':
          case 'elicitation_response':
          case 'quota_auto_resume_fired':
          case 'plugin_notification':
            return null
          default:
            // Older hooks and new notification types still need a message-based fallback.
            if (/waiting for your input/i.test(message)) return this.set('idle', 'ready for a prompt', 'hook')
            return this.set('waiting', message || 'needs you', 'hook')
        }
      }
      case 'Stop':
        return this.set('idle', 'turn finished', 'hook')
      case 'SessionEnd':
        return this.set('idle', 'session ended', 'hook')
      case 'notify':
        if (/approval|permission/i.test(type)) return this.set('waiting', 'needs approval', 'hook')
        return this.set('idle', 'turn finished', 'hook')
      default:
        return null
    }
  }

  onExit(code: number | null): SessionStatus {
    if (code === 0) this.set('done', 'exited with code 0', 'process')
    else this.set('failed', code === null ? 'process was stopped' : `exited with code ${code}`, 'process')
    return this.status
  }

  /**
   * The agent hit its usage limit, so it is waiting for the reset, not for an answer.
   * `text` is empty, or a reset label such as "resets 6:30 PM" formatted by the caller.
   */
  onLimit(text: string): SessionStatus | null {
    if (this.isFinal()) return null
    const label = text.trim()
    const reason = label ? `hit its usage limit (${label})` : 'hit its usage limit'
    return this.set('waiting', reason, 'output')
  }

  /** Call about once a second for transitions that come from time passing. */
  tick(): SessionStatus | null {
    if (this.isFinal()) return null
    const t = this.now()
    const s = this.status.state
    if (s !== 'working' && s !== 'starting') return null
    if (this.status.source === 'hook' && this.hookAuthority(t)) return null
    const silentFor = t - Math.max(this.lastOutputAt, this.status.since)
    if (silentFor >= this.quietAfterMs) {
      return this.set('quiet', `no output for ${Math.round(silentFor / 1000)} s`, 'timer')
    }
    return null
  }

  /** Agents with hooks are trusted over screen guesses once they have spoken. */
  private hookAuthority(t: number): boolean {
    return this.signals !== 'output' && this.lastHookAt > 0 && t - this.lastHookAt < this.hookAuthorityMs && this.signals === 'hooks'
  }

  /**
   * A question on screen is live when the cursor sits on it, or when nobody answered it and the
   * agent has not started working again below it. A key hint footer below a question is part of
   * the dialog, so only real work below counts as starting again.
   */
  private questionIsLive(
    text: string,
    row: number,
    pattern: Pattern,
    below: string,
    cursorRow: number,
    asksAgain: boolean
  ): boolean {
    const onCursor = row === cursorRow
    const resumed = (pattern.with || pattern.withActionRow ? matchBusy(below) : matchWorking(below)) !== null
    // An action row is identified by its whole context (the rows above it too), so the answered
    // check compares the full identity; other questions compare the row text by prefix.
    const answered =
      this.answeredQuestion !== null &&
      !asksAgain &&
      (pattern.actionRow ? text === this.answeredQuestion : text.startsWith(this.answeredQuestion))
    return onCursor || (!resumed && !answered)
  }

  private isFinal(): boolean {
    return FINAL.includes(this.status.state)
  }

  private set(state: SessionState, reason: string, source: SessionStatus['source']): SessionStatus | null {
    this.echo = false
    if (this.status.state === state && this.status.reason === reason) return null
    const since = this.status.state === state ? this.status.since : this.now()
    this.status = { state, since, reason, source }
    return this.status
  }
}
