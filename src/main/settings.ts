// Small JSON settings file in the app's user data folder.

import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import type { Prefs, WorkspaceInfo } from '../shared/types'
import { writeFileAtomic } from './atomic'

interface StoredSettings {
  workspaceRoot: string | null
  recent: string[]
  prefs: Prefs
}

export const DEFAULT_PREFS: Prefs = { notifications: true, quietAfterSec: 8, confirmClosePane: false, theme: 'harbor', accent: null, labs: { video: false, board: false, anywhere: false }, welcomeSeen: false }

export class SettingsStore {
  private data: StoredSettings = { workspaceRoot: null, recent: [], prefs: { ...DEFAULT_PREFS } }
  private readonly file: string
  /** The folder the window shows as its project. It stays that also when the folder is not there any more. */
  private opened: string | null = null

  /** `cameBack` is called when the last project could not be opened, and is the project again since its folder is there. */
  constructor(
    userDataDir: string,
    private readonly cameBack: () => void = () => undefined
  ) {
    this.file = join(userDataDir, 'regatta-settings.json')
    try {
      if (existsSync(this.file)) {
        const stored = JSON.parse(readFileSync(this.file, 'utf8')) as Partial<StoredSettings>
        this.data = { ...this.data, ...stored, prefs: { ...DEFAULT_PREFS, ...stored.prefs } }
      }
    } catch {
      // A broken settings file falls back to defaults.
    }
  }

  private save(next: StoredSettings): void {
    mkdirSync(dirname(this.file), { recursive: true })
    writeFileAtomic(this.file, JSON.stringify(next, null, 2))
    this.data = next
  }

  workspace(fallbackRoot: string): WorkspaceInfo {
    const last = this.data.workspaceRoot
    const before = this.opened
    if (last && before !== last && existsSync(last)) this.opened = last
    const root = (this.opened ??= fallbackRoot)
    if (before && before !== root) this.cameBack()
    return { root, name: basename(root) || root, recent: this.data.recent.filter((r) => r !== root) }
  }

  /**
   * The project folder to work in. Throws when it was moved, or its disk is not connected: nothing may start or change
   * files in another folder than the one the window shows. `unattended` work was meant for the project that was open last,
   * so it does not run in the folder that stands in for it either.
   */
  root(fallbackRoot: string, unattended = false): string {
    const { root } = this.workspace(fallbackRoot)
    const last = this.data.workspaceRoot
    if (unattended && last && last !== root) throw new Error(`The project ${last} is not open: its folder was not there when Regatta started. Connect its disk or put it back, then this can run.`)
    if (!existsSync(root)) throw new Error(`The project folder ${root} is not there. Connect its disk or put it back, or open the project where it is now.`)
    return root
  }

  prefs(): Prefs {
    return this.data.prefs
  }

  setPrefs(patch: Partial<Prefs>): Prefs {
    this.save({ ...this.data, prefs: { ...this.data.prefs, ...patch } })
    return this.data.prefs
  }

  setWorkspace(root: string): void {
    const recent = [root, ...this.data.recent.filter((r) => r !== root)].slice(0, 8)
    this.save({ ...this.data, workspaceRoot: root, recent })
    this.opened = null
  }
}
