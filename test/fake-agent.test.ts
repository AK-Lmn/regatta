import { spawn } from '@lydell/node-pty'
import { fileURLToPath } from 'node:url'
import { expect, it, vi } from 'vitest'

const agent = fileURLToPath(new URL('../scripts/fake-agent.mjs', import.meta.url))

it('the Test Agent redraws its current prompt when the pane changes size', async () => {
  const pty = spawn(process.execPath, [agent], { cols: 80, rows: 24 })
  let output = ''
  pty.onData((data) => { output += data })
  const shown = (text: string) => vi.waitFor(() => expect(output).toContain(text), { timeout: 5000 })
  try {
    // Bracketed paste comes on only once readline is listening. Count only output after each resize.
    await shown('\x1b[?2004h')
    output = ''
    pty.resize(90, 24)
    await shown('> ')

    pty.write('ask\r')
    await shown('Overwrite package.json? (y/n) ')
    output = ''
    pty.resize(80, 24)
    await shown('Overwrite package.json? (y/n) ')
  } finally {
    pty.kill()
  }
}, 25_000)
