// Copies of a project's node_modules for one heat, made ahead of the worktrees that need them. A large one takes many
// seconds, and a heat needs one for the baseline, one for each lane and one for each lane's checks.

import { makeModulesCopy, modulesStagingFolder, placeModulesCopy, removeStaging, sweepStaging } from './git-ops'
import type { ModulesCopy, ProvidedModules } from './git-ops'

type Made = ModulesCopy | string | null

export class ModulesSupply {
  private readonly base: string
  private readonly closing = new AbortController()
  private readonly stopped: AbortSignal
  /** Copies nobody has taken yet, in the order they are finished. */
  private readonly ahead: Promise<Made>[] = []
  private last: Promise<unknown> = Promise.resolve()
  /** Copies being removed. */
  private readonly removing: Promise<void>[] = []

  constructor(
    private readonly projectRoot: string,
    worktreesDir: string,
    cancelled: AbortSignal
  ) {
    this.stopped = AbortSignal.any([cancelled, this.closing.signal])
    this.base = modulesStagingFolder(worktreesDir)
    sweepStaging(this.base)
  }

  /** Says that this many more copies will be needed soon. They are made one after the other, so the first is there early. */
  expect(count: number): void {
    for (let i = 0; i < count; i++) this.ahead.push(this.make())
  }

  /** Gives the worktree the next copy: a finished one, the one in the making, or a new one. */
  async provide(worktree: string): Promise<ProvidedModules> {
    const made = await (this.ahead.shift() ?? this.make())
    if (this.stopped.aborted) {
      if (made !== null && typeof made !== 'string') this.removing.push(removeStaging(made.staging))
      await Promise.all(this.removing)
      throw new Error('Cancelled')
    }
    return made === null || typeof made === 'string' ? { clone: null, note: made } : placeModulesCopy(made, worktree)
  }

  /** Stops the copy in the making and removes every copy nobody took. */
  async close(): Promise<void> {
    await this.discardAhead()
    await Promise.all(this.removing)
  }

  /** As `close`, but resolves once the removal is under way, in processes that outlive the app. */
  async quit(): Promise<void> {
    await this.discardAhead()
  }

  private async discardAhead(): Promise<void> {
    this.closing.abort()
    // Also the one a worktree is waiting for: its cp has to end before anything is removed.
    await this.last
    for (const made of await Promise.all(this.ahead.splice(0))) {
      if (made !== null && typeof made !== 'string') this.removing.push(removeStaging(made.staging))
    }
  }

  private make(): Promise<Made> {
    const made = this.last.then(() => (this.stopped.aborted ? null : makeModulesCopy(this.projectRoot, this.base, this.stopped, this.removing)))
    this.last = made
    return made
  }
}
