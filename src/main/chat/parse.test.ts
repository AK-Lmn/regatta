import { describe, expect, it } from 'vitest'
import { parseClaudeLine, parseCodexLine, parseFakeLine } from './parse'

describe('claude stream-json', () => {
  it('keeps the session id from the init event', () => {
    const line = JSON.stringify({ type: 'system', subtype: 'init', session_id: 'sess-7', tools: ['Read', 'Edit'] })
    expect(parseClaudeLine(line)).toEqual([{ kind: 'session', id: 'sess-7' }])
  })

  it('reads assistant text as a message', () => {
    const line = JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'Hello there' }] } })
    expect(parseClaudeLine(line)).toEqual([{ kind: 'message', text: 'Hello there' }])
  })

  it('reads a partial text event as a piece of the same message', () => {
    const line = JSON.stringify({
      type: 'stream_event',
      event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'Hel' } }
    })
    expect(parseClaudeLine(line)).toEqual([{ kind: 'text', delta: 'Hel' }])
  })

  it('keeps the spaces and line breaks of a partial text event', () => {
    for (const piece of [' there', '\n\n', '- one\n']) {
      const line = JSON.stringify({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: piece } } })
      expect(parseClaudeLine(line)).toEqual([{ kind: 'text', delta: piece }])
    }
  })

  it('keeps the block index of a partial text event', () => {
    const line = JSON.stringify({
      type: 'stream_event',
      event: { type: 'content_block_delta', index: 3, delta: { type: 'text_delta', text: 'After.' } }
    })
    expect(parseClaudeLine(line)).toEqual([{ kind: 'text', delta: 'After.', block: 3 }])
  })

  it('keeps the places of text blocks in a whole message', () => {
    const line = JSON.stringify({
      type: 'assistant',
      message: {
        content: [
          { type: 'text', text: 'Before.' },
          { type: 'server_tool_use', id: 'srvtoolu_1', name: 'web_search', input: { query: 'x' } },
          { type: 'web_search_tool_result', tool_use_id: 'srvtoolu_1', content: [] },
          { type: 'text', text: 'After.' }
        ]
      }
    })
    expect(parseClaudeLine(line)).toEqual([
      { kind: 'message', text: 'Before.', block: 0 },
      { kind: 'message', text: 'After.', block: 3 }
    ])
  })

  it('turns a tool use into a short note', () => {
    const line = JSON.stringify({
      type: 'assistant',
      message: { content: [{ type: 'tool_use', name: 'Read', input: { file_path: 'src/app.ts' } }] }
    })
    expect(parseClaudeLine(line)).toEqual([{ kind: 'tool', text: 'Read src/app.ts' }])
  })

  it('names the command when the tool takes one', () => {
    const line = JSON.stringify({
      type: 'assistant',
      message: { content: [{ type: 'tool_use', name: 'Bash', input: { command: 'npm test' } }] }
    })
    expect(parseClaudeLine(line)).toEqual([{ kind: 'tool', text: 'Bash npm test' }])
  })

  it('treats the plan exit tool as a write request with its plan text', () => {
    const line = JSON.stringify({
      type: 'assistant',
      message: { content: [{ type: 'tool_use', name: 'ExitPlanMode', input: { plan: 'Add a test for the parser.' } }] }
    })
    expect(parseClaudeLine(line)).toEqual([{ kind: 'write-request', summary: 'Add a test for the parser.' }])
  })

  it('adds the usage from the result event', () => {
    const line = JSON.stringify({
      type: 'result',
      subtype: 'success',
      usage: { input_tokens: 100, output_tokens: 20, cache_read_input_tokens: 5, cache_creation_input_tokens: 1 }
    })
    expect(parseClaudeLine(line)).toEqual([{ kind: 'tokens', tokens: 126 }])
  })

  it('ignores anything it does not understand', () => {
    expect(parseClaudeLine('not json at all')).toEqual([])
    expect(parseClaudeLine('')).toEqual([])
    expect(parseClaudeLine(JSON.stringify({ type: 'tick', elapsed: 3 }))).toEqual([])
    expect(parseClaudeLine(JSON.stringify({ type: 'system', subtype: 'other' }))).toEqual([])
    expect(parseClaudeLine(JSON.stringify({ type: 'result', usage: { input_tokens: 0, output_tokens: 0 } }))).toEqual([])
  })
})

describe('codex json', () => {
  it('keeps the session id from the session event', () => {
    const line = JSON.stringify({ id: '0', msg: { type: 'session_configured', session_id: '0199abc' } })
    expect(parseCodexLine(line)).toEqual([{ kind: 'session', id: '0199abc' }])
  })

  it('keeps a thread id when there is no session id', () => {
    expect(parseCodexLine(JSON.stringify({ type: 'thread.started', thread_id: 'th_1' }))).toEqual([
      { kind: 'session', id: 'th_1' }
    ])
  })

  it('reads the agent message', () => {
    const line = JSON.stringify({ id: '1', msg: { type: 'agent_message', message: 'I read the file.' } })
    expect(parseCodexLine(line)).toEqual([{ kind: 'message', text: 'I read the file.' }])
  })

  it('shows a top-level codex error as an error, not the agent message', () => {
    const line = JSON.stringify({ type: 'error', message: 'stream disconnected' })
    expect(parseCodexLine(line)).toEqual([{ kind: 'error', text: 'stream disconnected' }])
  })

  it('reads the error of a failed turn, also when the line has no text', () => {
    const failed = JSON.stringify({ type: 'turn.failed', error: { message: 'stream disconnected' } })
    expect(parseCodexLine(failed)).toEqual([{ kind: 'error', text: 'stream disconnected' }])
    const inside = JSON.stringify({ type: 'error', msg: { message: 'stream disconnected' } })
    expect(parseCodexLine(inside)).toEqual([{ kind: 'error', text: 'stream disconnected' }])
    expect(parseCodexLine(JSON.stringify({ type: 'turn.failed' }))).toEqual([{ kind: 'error', text: 'Codex reported an error.' }])
  })

  it('reads a finished item as a message', () => {
    const line = JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: 'All done.' } })
    expect(parseCodexLine(line)).toEqual([{ kind: 'message', text: 'All done.' }])
  })

  it('reads a token count in the older shape', () => {
    const line = JSON.stringify({ id: '2', msg: { type: 'token_count', total_token_usage: 42 } })
    expect(parseCodexLine(line)).toEqual([{ kind: 'tokens', tokens: 42 }])
  })

  it('reads a token count in the newer shape', () => {
    const line = JSON.stringify({
      type: 'token_count',
      info: { total_token_usage: { input_tokens: 30, output_tokens: 12, total_tokens: 42 } }
    })
    expect(parseCodexLine(line)).toEqual([{ kind: 'tokens', tokens: 42 }])
  })

  it('sums usage that has no total', () => {
    const line = JSON.stringify({ type: 'turn.completed', usage: { input_tokens: 30, output_tokens: 12 } })
    expect(parseCodexLine(line)).toEqual([{ kind: 'tokens', tokens: 42 }])
  })

  it('turns a refused write into a write request', () => {
    const line = JSON.stringify({
      type: 'item.completed',
      item: { type: 'error', message: 'apply_patch was rejected: writes are not allowed in a read-only sandbox' }
    })
    expect(parseCodexLine(line)).toEqual([
      { kind: 'write-request', summary: 'apply_patch was rejected: writes are not allowed in a read-only sandbox' }
    ])
  })

  it('names the file a patch touches', () => {
    const line = JSON.stringify({ msg: { type: 'patch_apply_begin', changes: [{ path: 'src/app.ts', kind: 'update' }] } })
    expect(parseCodexLine(line)).toEqual([{ kind: 'tool', text: 'Edit src/app.ts' }])
  })

  it('ignores events it does not understand', () => {
    expect(parseCodexLine('')).toEqual([])
    expect(parseCodexLine('Error: something')).toEqual([])
    expect(parseCodexLine(JSON.stringify({ type: 'turn.started' }))).toEqual([])
    expect(parseCodexLine(JSON.stringify({ msg: { type: 'token_count', total_token_usage: 0 } }))).toEqual([])
    expect(parseCodexLine(JSON.stringify({ msg: { type: 'exec_command_output_delta', delta: 'building' } }))).toEqual([])
  })
})

describe('codex commands and write requests', () => {
  const command = (item: Record<string, unknown>): string[] =>
    parseCodexLine(JSON.stringify({ type: 'item.completed', item: { type: 'command_execution', ...item } })).map((e) => e.kind)

  it('does not take what a command printed or searched for as a refused write', () => {
    const printed = 'Mount it read-only when nobody has to write a file.'
    expect(command({ command: 'cat docs/mount.md', aggregated_output: printed, exit_code: 0 })).toEqual([])
    expect(command({ command: 'rg "read-only" docs/file.md', aggregated_output: '', exit_code: null })).toEqual([])
    expect(command({ command: 'rg "read-only" docs/file.md', aggregated_output: '', exit_code: 1 })).toEqual([])
  })

  it('still asks after a command that the sandbox refused', () => {
    expect(command({ command: 'touch a.txt', aggregated_output: 'touch: a.txt: Read-only file system', exit_code: 1 })).toEqual(['write-request'])
    for (const output of [
      'touch: s1.txt: Operation not permitted',
      'zsh:1: operation not permitted: t.txt',
      'mkdir: cannot create directory x: Operation not permitted'
    ]) {
      expect(command({ command: 'touch s1.txt', aggregated_output: output, exit_code: 1 })).toEqual(['write-request'])
    }
  })

  it('does not ask when a successful command prints the same sandbox words', () => {
    for (const output of ['touch: s1.txt: Operation not permitted', 'touch: a.txt: Read-only file system']) {
      expect(command({ command: 'cat notes.txt', aggregated_output: output, exit_code: 0 })).toEqual([])
    }
  })
})

describe('test agent lines', () => {
  it('keeps the session id', () => {
    expect(parseFakeLine('SESSION: 2f8c-1234')).toEqual([{ kind: 'session', id: '2f8c-1234' }])
  })

  it('reads the reply as a message', () => {
    expect(parseFakeLine('Echo: hello')).toEqual([{ kind: 'message', text: 'Echo: hello' }])
    expect(parseFakeLine('and one more line')).toEqual([{ kind: 'message', text: 'and one more line' }])
  })

  it('reads a write request', () => {
    expect(parseFakeLine('NEEDS WRITE: I would add a line to README.md')).toEqual([
      { kind: 'write-request', summary: 'I would add a line to README.md' }
    ])
  })

  it('reads an edit as a tool note', () => {
    expect(parseFakeLine('Edited README.md')).toEqual([{ kind: 'tool', text: 'Edit README.md' }])
  })

  it('reads the token count', () => {
    expect(parseFakeLine('tokens: 42')).toEqual([{ kind: 'tokens', tokens: 42 }])
  })

  it('ignores blank lines', () => {
    expect(parseFakeLine('')).toEqual([])
    expect(parseFakeLine('   ')).toEqual([])
  })
})
