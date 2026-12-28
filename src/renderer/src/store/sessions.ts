import type { EventChannels } from '@shared/ipc'
import { create } from 'zustand'
import type { AgentKind, DetectedAgent, SessionInfo, WorkspaceInfo } from '@shared/types'
import { bridge } from '../lib/bridge'
import { useAccounts } from './accounts'
import { useUi } from './ui'
import { disposeTerminal, ensureTerminal, terminalSize, writeToTerminal } from '../terminal/registry'

interface SessionsState {
  sessions: Record<string, SessionInfo>
  order: string[]
  focusedId: string | null
  agents: DetectedAgent[]
  workspace: WorkspaceInfo | null
  error: string | null
  ready: boolean
  /** The "Ask before closing a pane" preference, cached from prefs. */
  confirmClosePane: boolean
  init: () => Promise<void>
  createSession: (agent: AgentKind, cwd?: string) => Promise<SessionInfo | null>
  removeSession: (id: string, opts?: { force?: boolean }) => Promise<void>
  restartSession: (id: string) => Promise<void>
  focus: (id: string | null) => void
  pickWorkspace: () => Promise<void>
  setWorkspace: (root: string) => Promise<void>
  dismissError: () => void
}

let subscribed = false
let pending: EventChannels['session:data'][] | null = []
const earlyUpdates = new Map<string, Partial<SessionInfo>>()
const removed = new Set<string>()

// The grid renders only the maximized pane. Keep it aligned with the target of pane commands.
function revealPane(id: string): void {
  const ui = useUi.getState()
  if (ui.maximizedId && ui.maximizedId !== id) ui.toggleMaximize(id)
}

/** Names of programs that are a shell itself, so a pane with one of them in front is at its prompt. */
const SHELL_NAMES = new Set(['sh', 'bash', 'zsh', 'fish', 'dash', 'ksh', 'csh', 'tcsh', 'pwsh', 'powershell'])

/**
 * Whether closing this pane could stop work, from the state alone.
 * Quiet is never taken for finished. A shell pane needs the foreground process check in
 * `shouldAskBeforeClose`, because quiet does not mean the shell is at its prompt.
 */
export function mayStillWork(session: SessionInfo): boolean {
  const { state } = session.status
  if (state === 'working' || state === 'waiting') return true
  if (session.draft === true || session.saving === true) return true
  return session.agent !== 'shell' && (state === 'starting' || state === 'quiet')
}

/**
 * Decides whether closing this pane needs a question, and what the question says.
 * This is the one place that decides for every way to close a pane.
 *
 * For a shell pane whose state is not surely a prompt (quiet or starting), the foreground
 * process of the terminal says what runs in front. Only the shell itself in front means
 * nothing is lost. Unknown means ask.
 */
export async function shouldAskBeforeClose(
  session: SessionInfo,
  confirmPref: boolean
): Promise<{ ask: boolean; message: string }> {
  const { state } = session.status

  // Text typed but not sent, or a prompt still waiting for its undo point.
  if (session.draft === true || session.saving === true) {
    return { ask: true, message: 'Close this pane? Text you typed has not been sent.' }
  }

  if (state === 'working' || state === 'waiting') {
    return { ask: true, message: 'Close this pane? The agent stops running.' }
  }

  if (state === 'done' || state === 'failed') {
    return { ask: confirmPref, message: 'Close this pane?' }
  }

  if (session.agent === 'shell') {
    if (state === 'idle') {
      // The shell is at its prompt. Only the preference asks.
      return { ask: confirmPref, message: 'Close this pane?' }
    }
    // quiet or starting: the state does not say whether a command is still running.
    // Look at what runs in front of the shell.
    let fg: string | null = null
    try {
      fg = await bridge.invoke('session:foreground', session.id)
    } catch {
      fg = null
    }
    if (fg === null) {
      // Unknown means ask.
      return { ask: true, message: 'Close this pane? Something may still be running.' }
    }
    const fgBase = fg.split('/').pop() ?? fg
    if (SHELL_NAMES.has(fgBase)) {
      // Only the shell itself in front: nothing is lost. Only the preference asks.
      return { ask: confirmPref, message: 'Close this pane?' }
    }
    // A command is running in front of the shell.
    return { ask: true, message: `Close this pane? ${fgBase} is still running.` }
  }

  // Non-shell agent in starting or quiet: never taken for finished.
  if (state === 'starting' || state === 'quiet') {
    return { ask: true, message: 'Close this pane? The agent stops running.' }
  }

  // Non-shell agent at idle: only the preference asks.
  return { ask: confirmPref, message: 'Close this pane?' }
}

export const useSessions = create<SessionsState>((set, get) => ({
  sessions: {},
  order: [],
  focusedId: null,
  agents: [],
  workspace: null,
  error: null,
  ready: false,
  confirmClosePane: false,

  init: async () => {
    if (!subscribed) {
      subscribed = true
      void useAccounts.getState().load()
      // Cache the close confirmation preference and track changes.
      void bridge
        .invoke('prefs:get')
        .then((prefs) => set({ confirmClosePane: prefs.confirmClosePane }))
        .catch(() => undefined)
      bridge.on('prefs:changed', (prefs) => set({ confirmClosePane: prefs.confirmClosePane }))
      // Hold live output until every pane has its history, including panes created during reload.
      bridge.on('session:data', (batch) => {
        if (pending) pending.push(batch)
        else writeToTerminal(batch.id, batch)
      })
      bridge.on('session:created', (info) => {
        ensureTerminal(info.id)
        revealPane(info.id)
        set((s) => ({
          sessions: { ...s.sessions, [info.id]: info },
          order: s.order.includes(info.id) ? s.order : [...s.order, info.id],
          focusedId: info.id
        }))
      })
      const update = ({ id, ...patch }: EventChannels['session:status' | 'session:draft' | 'session:saving' | 'session:exit' | 'session:limit']): void => {
        const { sessions } = get()
        const info = sessions[id]
        if (info) set({ sessions: { ...sessions, [id]: { ...info, ...patch } } })
        else if (pending && !removed.has(id)) earlyUpdates.set(id, { ...earlyUpdates.get(id), ...patch })
      }
      bridge.on('session:status', update)
      bridge.on('session:draft', update)
      bridge.on('session:saving', update)
      bridge.on('session:exit', update)
      bridge.on('session:limit', update)
      bridge.on('session:removed', ({ id }) => {
        // Held output would bring the terminal of a closed pane back.
        pending = pending?.filter((batch) => batch.id !== id) ?? null
        removed.add(id)
        disposeTerminal(id)
        if (useUi.getState().maximizedId === id) useUi.setState({ maximizedId: null })
        set((s) => {
          const sessions = { ...s.sessions }
          delete sessions[id]
          const order = s.order.filter((o) => o !== id)
          return { sessions, order, focusedId: s.focusedId === id ? (order[order.length - 1] ?? null) : s.focusedId }
        })
      })
      bridge.on('workspace:changed', (workspace) => set({ workspace }))
      // A clicked notification asks us to show that pane.
      bridge.on('session:focus', ({ id }) => {
        if (removed.has(id)) return
        useUi.getState().setMode('code')
        get().focus(id)
      })
    }
    try {
      const [agents, workspace, existing] = await Promise.all([
        bridge.invoke('agents:list'),
        bridge.invoke('workspace:get'),
        bridge.invoke('session:list')
      ])
      // Panes can come and go while the list is on its way, and what the events say is newer.
      set((s) => {
        const listed = existing.filter((info) => !removed.has(info.id))
        const order = [...new Set([...listed.map((info) => info.id), ...s.order])]
        return {
          agents,
          workspace,
          sessions: { ...Object.fromEntries(listed.map((info) => [info.id, { ...info, ...earlyUpdates.get(info.id) }])), ...s.sessions },
          order,
          focusedId: s.focusedId ?? order[order.length - 1] ?? null
        }
      })
      // After a window reload, replay what each live session already printed.
      for (const { id } of existing) {
        const snapshot = await bridge.invoke('session:snapshot', id)
        if (!removed.has(id)) writeToTerminal(id, snapshot)
      }
      set({ ready: true })
    } finally {
      // Also when a request failed, or no pane would show output again.
      const held = pending ?? []
      pending = null
      earlyUpdates.clear()
      for (const batch of held) writeToTerminal(batch.id, batch)
    }
  },

  createSession: async (agent, cwd) => {
    const { cols, rows } = terminalSize(get().focusedId ?? '')
    try {
      return await bridge.invoke('session:create', { agent, cols, rows, cwd })
    } catch (err) {
      set({ error: err instanceof Error ? err.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(err) })
      return null
    }
  },

  removeSession: async (id, opts) => {
    const session = get().sessions[id]
    if (session && !opts?.force) {
      const { ask, message } = await shouldAskBeforeClose(session, get().confirmClosePane)
      if (ask) {
        const confirmed = await new Promise<boolean>((resolve) => {
          useUi.getState().setCloseConfirm({
            sessionId: id,
            message,
            confirmLabel: 'Close pane',
            resolve
          })
        })
        if (!confirmed) return
      }
    }
    await bridge.invoke('session:remove', id)
  },

  restartSession: async (id) => {
    disposeTerminal(id)
    await bridge.invoke('session:restart', id)
  },

  focus: (id) => {
    if (id) revealPane(id)
    set({ focusedId: id })
  },

  pickWorkspace: async () => {
    const ws = await bridge.invoke('workspace:pick')
    if (ws) set({ workspace: ws })
  },

  setWorkspace: async (root) => {
    set({ workspace: await bridge.invoke('workspace:set', root) })
  },

  dismissError: () => set({ error: null })
}))
