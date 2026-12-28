// Relay actions on live sessions: resume at reset, or continue now in another agent.

import { execFile } from 'node:child_process'
import { AGENTS } from '../shared/agents'
import type { AgentKind, LimitInfo, SessionInfo } from '../shared/types'
import type { SessionManager } from './sessions'
import { withoutRepoRouting } from './env'
import { buildBrief } from './relay'
import { enterDelay } from './typed-text'

/** How long after the reset time the agent is told to carry on. */
const RESUME_DELAY_MS = 30_000

/** The longest a timer can wait: anything longer fires after one millisecond. */
const MAX_TIMER_MS = 2 ** 31 - 1

/** Git never needs longer than this to describe the work so far. */
const GIT_TIMEOUT_MS = 5_000

/** How long a fresh pane gets to open its input (its own switch to bracketed paste) before the brief is given up on. */
const READY_TIMEOUT_MS = 30_000

export interface RelayDeps {
  sessions: SessionManager
  emitLimit: (id: string, limit: LimitInfo | null) => void
  /** Longest a new pane gets to open its input before the handover brief is given up on (default 30 s). */
  readyCeilingMs?: number
}

type PlanState = 'waiting' | 'typing' | 'done' | 'cancelled'

/** The one automatic continue a session can have planned at a time. */
interface ContinuePlan {
  state: PlanState
  limitText: string
  resetsAt: number
  timer: NodeJS.Timeout | null
  enterTimer: NodeJS.Timeout | null
  /** The timer fired and the automatic continue was accepted. That is the one this limit gets. */
  consumed: boolean
}

/** A carry-over brief on its way into a new pane, until it is delivered or given up on. */
interface HandoverPlan {
  cancelled: boolean
  /** The pane was closed, so there is no one left to tell. */
  closed: boolean
}

function sameLimit(plan: ContinuePlan, limit: LimitInfo): boolean {
  return plan.limitText === limit.text && plan.resetsAt === limit.resetsAt
}

export class RelayService {
  private readonly plans = new Map<string, ContinuePlan>()
  /** Carry-over briefs still on their way into a new pane, by that pane's id. */
  private readonly handovers = new Map<string, HandoverPlan>()

  constructor(private readonly deps: RelayDeps) {
    // Typing in the pane cancels a resume the user was waiting for, and a brief still on its way.
    this.deps.sessions.onUserInput = (id) => {
      this.cancelPlan(id)
      // Keys typed while the agent waits for an answer (a trust question, a sign-in) answer that
      // question; they must not cancel the brief, which goes out once the question is answered.
      // onUserInput runs before the input reaches the agent, so the status still says "waiting" here.
      if (this.deps.sessions.get(id)?.status.state === 'waiting') return
      this.cancelHandover(id)
    }
    this.deps.sessions.onSessionRemoved = (id) => {
      this.cancelPlan(id)
      this.plans.delete(id)
      this.cancelHandover(id, true)
    }
  }

  /** Waits for the reset, then types "continue" into the pane and presses Enter. */
  resumeLater(sessionId: string): void {
    const info = this.deps.sessions.get(sessionId)
    const limit = info?.limit
    if (!info || !limit || limit.resetsAt === null) {
      throw new Error('This agent did not say when its limit resets, so there is no time to wait for')
    }
    const existing = this.plans.get(sessionId)
    if (existing && sameLimit(existing, limit)) {
      // A limit that already had its automatic continue never gets a second one.
      if (existing.consumed) return
      if (existing.state === 'waiting') {
        if (!limit.resumeScheduled) this.setLimit(sessionId, { ...limit, resumeScheduled: true })
        return
      }
    }
    if (existing && (existing.state === 'waiting' || existing.state === 'typing')) this.cancelPlan(sessionId)
    const plan: ContinuePlan = {
      state: 'waiting',
      limitText: limit.text,
      resetsAt: limit.resetsAt,
      timer: null,
      enterTimer: null,
      consumed: false
    }
    this.plans.set(sessionId, plan)
    this.setLimit(sessionId, { ...limit, resumeScheduled: true })
    this.arm(sessionId, plan, limit.resetsAt + RESUME_DELAY_MS)
  }

  /** Waits until `at`. A time more than about 24 days away is waited for in steps. */
  private arm(sessionId: string, plan: ContinuePlan, at: number): void {
    this.clearTimer(plan)
    const wait = Math.max(0, at - Date.now())
    const timer = setTimeout(() => {
      if (plan.timer === timer) plan.timer = null
      if (plan.state !== 'waiting') return
      if (Date.now() < at) this.arm(sessionId, plan, at)
      else this.resume(sessionId, plan)
    }, Math.min(wait, MAX_TIMER_MS))
    plan.timer = timer
  }

  /** Stops a scheduled resume, or drops the card when nothing was scheduled. */
  cancel(sessionId: string): void {
    const limit = this.deps.sessions.get(sessionId)?.limit
    const wasScheduled = limit?.resumeScheduled === true
    this.endPlan(sessionId)
    if (wasScheduled && limit) this.setLimit(sessionId, { ...limit, resumeScheduled: false })
    else if (limit) this.deps.sessions.dismissLimit(sessionId)
  }

  /** Ends the session's plan, if it has not finished, and stops both of its timers. */
  private endPlan(sessionId: string): void {
    const plan = this.plans.get(sessionId)
    if (!plan || plan.state === 'done' || plan.state === 'cancelled') return
    plan.state = 'cancelled'
    this.clearTimer(plan)
    if (plan.enterTimer) {
      clearTimeout(plan.enterTimer)
      plan.enterTimer = null
    }
  }

  /**
   * Ends the session's plan, if it has not finished. The card itself stays when it is still there:
   * typing, a failed handoff or a cancelled wait is not a reason to hide the limit.
   */
  private cancelPlan(sessionId: string): void {
    this.endPlan(sessionId)
    const limit = this.deps.sessions.get(sessionId)?.limit
    if (limit?.resumeScheduled) this.setLimit(sessionId, { ...limit, resumeScheduled: false })
  }

  /**
   * Opens a new pane with another agent in the same folder, sends it a brief built from
   * records, and forgets the old pane's limit.
   */
  async continueIn(sessionId: string, agent: AgentKind): Promise<SessionInfo> {
    if (agent === 'shell') throw new Error('Pick an agent, not the Terminal')
    const from = this.deps.sessions.get(sessionId)
    if (!from) throw new Error(`No session ${sessionId}`)
    // The handoff has started: nothing the old plan had waiting may write into this pane after now.
    this.cancelPlan(sessionId)
    const [gitStatus, diffStat] = await Promise.all([this.git(['status', '--short'], from.cwd), this.git(['diff', '--stat'], from.cwd)])
    const brief = buildBrief({
      agentName: AGENTS[from.agent].name,
      lastPrompt: this.deps.sessions.lastPrompt(sessionId),
      gitStatus,
      diffStat,
      screenTail: this.deps.sessions.screenText(sessionId)
    })
    const { cols, rows } = this.deps.sessions.size(sessionId)
    const created = await this.deps.sessions.create({ agent, cols, rows, cwd: from.cwd })
    // The brief goes out once the new agent has opened its input. The old pane keeps its card until then.
    void this.deliverBrief(sessionId, created.id, AGENTS[agent].name, brief)
    return created
  }

  /**
   * The reset time came: tell the agent to carry on. Not when the card no longer says it is scheduled:
   * the message left the screen, or the work went to another agent.
   */
  private resume(sessionId: string, plan: ContinuePlan): void {
    const limit = this.deps.sessions.get(sessionId)?.limit
    if (!limit?.resumeScheduled || !sameLimit(plan, limit)) {
      this.cancelPlan(sessionId)
      return
    }
    plan.state = 'typing'
    plan.consumed = true
    this.writePlanned(sessionId, plan, 'continue')
    // The automatic answer was made, so the card is done even when the person stops the delayed Enter.
    this.deps.sessions.dismissLimit(sessionId)
    const enterTimer = setTimeout(() => {
      if (plan.enterTimer === enterTimer) plan.enterTimer = null
      if (plan.state !== 'typing') return
      this.writePlanned(sessionId, plan, '\r', true)
    }, enterDelay('continue'))
    plan.enterTimer = enterTimer
  }

  /** Writes one piece of the plan, never after the plan was cancelled or replaced. */
  private writePlanned(sessionId: string, plan: ContinuePlan, text: string, enter = false): void {
    this.deps.sessions.write(sessionId, text, false, {
      cancelled: () => this.plans.get(sessionId) !== plan || plan.state === 'cancelled',
      delivered: enter
        ? () => {
            if (this.plans.get(sessionId) === plan && plan.state === 'typing') plan.state = 'done'
          }
        : undefined
    })
  }

  /**
   * Sends the carry-over brief as ONE paste, once the new agent has switched bracketed paste on
   * and is not waiting for an answer. That switch is the agent's own sign that its input is ready,
   * not a guess; a pane whose status is "waiting" shows a question (a trust question, a sign-in),
   * and pasting the brief there would answer it. An agent that never switches it on gets nothing
   * typed: a raw multi-line brief would reach it as loose lines, each with its own Enter, and work
   * would start on half a brief. Instead the user is told in the pane
   * and keeps the brief there. Enter is pressed only after the text has gone out, also when the
   * text waited in the input queue. The old pane's card is dropped only once the brief arrived.
   */
  private async deliverBrief(fromId: string, id: string, agentName: string, brief: string): Promise<void> {
    const plan: HandoverPlan = { cancelled: false, closed: false }
    this.handovers.set(id, plan)
    const status = await this.waitForInput(id, plan)
    if (status !== 'ready') {
      this.handovers.delete(id)
      const seconds = Math.round((this.deps.readyCeilingMs ?? READY_TIMEOUT_MS) / 1000)
      if (status === 'timeout') {
        this.deps.sessions.notify(id, {
          text: `${agentName} did not get ready for input within ${seconds} seconds, so the handover brief was not sent. Nothing was typed into this pane.`,
          brief
        })
      } else if (status === 'cancelled') {
        this.deps.sessions.notify(id, {
          text: 'You typed in this pane before the handover brief was sent, so the brief was not typed.',
          brief
        })
      }
      // 'closed': the pane is gone, so there is no one to tell. The old pane keeps its card.
      return
    }
    this.deps.sessions.paste(id, brief, false, {
      cancelled: () => plan.cancelled,
      delivered: () => {
        // The text has gone out; only now is Enter pressed, even when the text waited in the queue.
        this.deps.sessions.dismissLimit(fromId)
        setTimeout(() => {
          if (plan.cancelled) return
          this.deps.sessions.write(id, '\r', false, {
            cancelled: () => plan.cancelled,
            delivered: () => this.handovers.delete(id)
          })
        }, enterDelay(brief))
      }
    })
  }

  /**
   * Waits for the agent's own switch to bracketed paste on a screen that is not a question, or for
   * the pane to close, the user to type, or the ceiling. Ready means three things: the agent has
   * shown its first screen (no longer "starting", where nobody knows what is on it yet), that
   * screen is not a question ("waiting": pasting the brief there would answer it), and bracketed
   * paste is on. Time the pane spends "waiting" does not count towards the ceiling: the brief goes
   * out after the question is answered, whenever that is.
   */
  private waitForInput(id: string, plan: HandoverPlan): Promise<'ready' | 'closed' | 'cancelled' | 'timeout'> {
    const ceiling = this.deps.readyCeilingMs ?? READY_TIMEOUT_MS
    return new Promise((done) => {
      // Only time the pane is not waiting counts towards the ceiling.
      let counted = 0
      let last = Date.now()
      const check = (): void => {
        const now = Date.now()
        const info = this.deps.sessions.get(id)
        const state = info?.status.state
        const waiting = state === 'waiting'
        if (!waiting) counted += now - last
        last = now
        if (plan.closed) { done('closed'); return }
        if (plan.cancelled) { done('cancelled'); return }
        if (!info || !state) { done('closed'); return }
        if (this.deps.sessions.pasteReady(id) && state !== 'waiting' && state !== 'starting') { done('ready'); return }
        if (counted >= ceiling) { done('timeout'); return }
        setTimeout(check, 100)
      }
      check()
    })
  }

  /** Stops a brief that is still on its way into a pane, so nothing is typed into it later. */
  private cancelHandover(id: string, closed = false): void {
    const plan = this.handovers.get(id)
    if (!plan) return
    plan.cancelled = true
    if (closed) plan.closed = true
    this.handovers.delete(id)
  }

  /** Runs git in the session's folder. Empty on failure: a brief is never worth an error. */
  private git(args: string[], cwd: string): Promise<string> {
    return new Promise((done) => {
      execFile('git', args, { cwd, env: withoutRepoRouting({ ...process.env }), timeout: GIT_TIMEOUT_MS, maxBuffer: 4 * 1024 * 1024 }, (err, stdout) => {
        done(err ? '' : String(stdout).trimEnd())
      })
    })
  }

  private clearTimer(plan: ContinuePlan): void {
    if (!plan.timer) return
    clearTimeout(plan.timer)
    plan.timer = null
  }

  private setLimit(sessionId: string, limit: LimitInfo | null): void {
    const info = this.deps.sessions.get(sessionId)
    if (!info) return
    info.limit = limit
    this.deps.emitLimit(sessionId, limit)
  }
}
