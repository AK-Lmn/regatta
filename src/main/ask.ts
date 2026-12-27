// Asks a program something and takes no for an answer when it does not reply in time.

import { spawn } from 'node:child_process'

const MAX_CHARS = 4 * 1024 * 1024

export interface Answer {
  stdout: string
  /** The exit code. Null when the program did not start, was too late or was not waited for. */
  code: number | null
}

/**
 * Runs `file` until it ends, or until `enough` says that its output is complete. After `timeout` it is killed together with
 * everything it started and still waits for. SIGTERM would not do: an interactive shell ignores it. What a program that did
 * answer leaves running is left alone.
 */
export function ask(
  file: string,
  args: string[],
  opts: { env: NodeJS.ProcessEnv; timeout: number; enough?: (stdout: string) => boolean }
): Promise<Answer> {
  return new Promise((resolve) => {
    let stdout = ''
    // A process group of its own on macOS and Linux, and no input, so a question gets an empty answer instead of waiting.
    const child = spawn(file, args, { env: opts.env, detached: process.platform !== 'win32', stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true })
    const settle = (code: number | null): void => resolve({ stdout, code })
    const kill = (): void => {
      try {
        if (child.pid && process.platform !== 'win32') process.kill(-child.pid, 'SIGKILL')
        else child.kill('SIGKILL')
      } catch {
        // It ended just now.
      }
      child.stdout.destroy()
      settle(null)
    }
    const late = setTimeout(kill, opts.timeout)
    // Not there when this process can open no more files. Then only the error comes.
    child.stdout?.setEncoding('utf8').on('data', (chunk: string) => {
      stdout += chunk
      if (opts.enough?.(stdout)) settle(null)
      else if (stdout.length > MAX_CHARS) kill()
    })
    child.once('error', () => {
      clearTimeout(late)
      settle(null)
    })
    child.once('exit', () => {
      clearTimeout(late)
      // A job that was left behind can hold the output open for as long as it runs.
      setTimeout(() => child.stdout.destroy(), 1000).unref()
    })
    child.once('close', settle)
  })
}
