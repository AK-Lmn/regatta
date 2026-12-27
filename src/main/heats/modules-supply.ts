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
      if (made !== null && typeof made !== 'string') await removeStaging(made.staging)
      throw new Error('Cancelled')
    }
    return made === null || typeof made === 'string' ? { clone: null, note: made } : placeModulesCopy(made, worktree)
  }

  /** Stops the copy in the making and removes every copy nobody took. */
  async close(): Promise<void> {
    await Promise.all(await this.removals())
  }

  /** As `close`, but resolves once the removal is under way, in processes that outlive the app. */
  async quit(): Promise<void> {
    await this.removals()
  }

  private async removals(): Promise<Promise<void>[]> {
    this.closing.abort()
    const left = await Promise.all(this.ahead.splice(0))
    return left.flatMap((made) => (made !== null && typeof made !== 'string' ? [removeStaging(made.staging)] : []))
  }

  private make(): Promise<Made> {
    const made = this.last.then(() => (this.stopped.aborted ? null : makeModulesCopy(this.projectRoot, this.base, this.stopped)))
    this.last = made
    return made
  }
}
