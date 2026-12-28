// Starts of the app with the same app data ask for its lock one after another.

import { closeSync, constants, mkdirSync, openSync } from 'node:fs'
import { join } from 'node:path'

/** How long a start waits for its turn before it asks anyway. */
const WAIT_MS = 10_000
/** From <fcntl.h> of macOS: the open file is locked until it is closed or its program ends. Node has no name for it. */
const O_EXLOCK = 0x20

/** Opens the file with its lock, or returns null when no lock can be had, for example in a folder that is read only. */
function openLocked(dataDir: string, waitMs: number): number | null {
  // Not Date.now(): the clock of the computer can be set back while this waits.
  const until = performance.now() + waitMs
  for (;;) {
    try {
      mkdirSync(dataDir, { recursive: true, mode: 0o700 })
      return openSync(join(dataDir, 'regatta-start.lock'), constants.O_RDONLY | constants.O_CREAT | constants.O_NONBLOCK | O_EXLOCK, 0o600)
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EAGAIN' || performance.now() >= until) return null
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10)
    }
  }
}

/**
 * Runs `ask` while no other start with this app data runs its own. Electron makes its lock in several steps: of two starts
 * within those few milliseconds, one can take the lock of the other for one that a crash left behind and delete it, and then
 * both are told that they have it. Looking again afterwards does not help. The copy that ends would delete the lock of the
 * one that stays, and the next start would open beside it.
 *
 * The file stays where it is, only its lock counts. macOS ends that with the program, so a crash leaves nothing behind.
 */
export function inTurn<T>(dataDir: string, ask: () => T, waitMs = WAIT_MS): T {
  const file = process.platform === 'darwin' ? openLocked(dataDir, waitMs) : null
  try {
    return ask()
  } finally {
    if (file !== null) closeSync(file)
  }
}
