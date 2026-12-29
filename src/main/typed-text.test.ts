import { describe, expect, it } from 'vitest'
import { editsLine, heldGap, isTerminalReport, typedText, type HeldKey } from './typed-text'

/** Reads the writes, `gap` milliseconds apart. */
function read(writes: string[], gap = 0): string {
  const held: HeldKey = { text: '', at: 0 }
  return writes.map((write, i) => typedText(held, write, 1000 + i * gap)).join('')
}

describe('typedText', () => {
  const input = 'a\x1b[Db\x1bOAc\x1b[1;5Dd\x1b[200~[Done] \u{1f600}\x1b[201~e\x1b[3~f\x1bOPg\x1b[<0;10;20Mh\r'
  const text = 'abcd[Done] \u{1f600}efgh\r'

  it('reads the same text wherever the input is split', () => {
    expect(read([input])).toBe(text)
    expect(read(input.split(''))).toBe(text)
    for (let i = 0; i <= input.length; i++) {
      for (let j = i; j <= input.length; j++) {
        expect(read([input.slice(0, i), input.slice(i, j), input.slice(j)])).toBe(text)
      }
    }
  })

  it.each([
    '\x1b[M!! ',
    '\x1b]4;1;rgb:ff/00/00\x07',
    '\x1b]4;1;rgb:ff/00/00\x1b\\',
    '\x1bP1$r0m\x1b\\'
  ])('filters a terminal report across any split', (report) => {
    for (let i = 0; i <= report.length; i++) {
      expect(read([report.slice(0, i), report.slice(i) + 'typed\r'])).toBe('typed\r')
    }
    expect(read([...report, 'typed\r'])).toBe('typed\r')
  })

  it('keeps pasted breaks distinct from submit keys across every split', () => {
    const paste = '\x1b[200~one\r\ntwo\rthree\nfour\x1b[201~'
    for (let i = 1; i < paste.length; i++) {
      const writes = [paste.slice(0, i), paste.slice(i)]
      expect(read([...writes, '\r'])).toBe('one\ntwo\nthree\nfour\r')
    }
    expect(read([paste, '\n'])).toBe('one\ntwo\nthree\nfour\r')
    expect(read(['\x1b[200~unfinished', ' and\rmore'], 2000)).toBe('unfinished and\rmore')
  })

  it('always takes a line break that comes alone for the Enter key', () => {
    expect(read(['\x1b[200~lost end mark', '\r'])).toBe('lost end mark\r')
    expect(read(['\x1b[200~lost', 't', 'y', 'p', 'e', 'd', '\r'], 200)).toBe('losttyped\r')
    expect(read(['\x1b[200~cut\x1b[20', '1~', '\r'], 60)).toMatch(/\r$/)
  })

  it('keeps a paste together when its chunks arrive on a slow machine', () => {
    // Two writes 100 ms apart: the paste idle timeout must cover the gap.
    expect(read(['\x1b[200~one', '\rtwo\x1b[201~'], 100)).toBe('one\ntwo')
    // The end marker arrives in a later chunk within the key split window.
    expect(read(['\x1b[200~one\rtwo\x1b[20', '1~'], 10)).toBe('one\ntwo')
    // Paste content split across three slow chunks, then Enter.
    expect(read(['\x1b[200~one\r', 'two\x1b[201~', '\r'], 100)).toBe('one\ntwo\r')
  })

  it('treats a paste that ends with a line break as draft, not submit', () => {
    expect(read(['\x1b[200~one\rtwo\r\x1b[201~', '\r'])).toBe('one\ntwo\n\r')
    expect(read(['\x1b[200~one\n\x1b[201~', '\r'])).toBe('one\n\r')
  })

  it('reads a line feed outside a paste as a submit key', () => {
    // Without bracketed paste mode the terminal sends plain text; LF acts as Enter.
    expect(read(['one\ntwo\r'])).toBe('one\rtwo\r')
    expect(read(['one\rtwo\n'])).toBe('one\rtwo\r')
  })

  it('keeps text that only looks like the start of a key', () => {
    expect(read(['\x1bO', 'a\r'])).toBe('Oa\r')
    expect(read(['\x1b', 'O', 'p', 'e', 'n\r'])).toBe('Open\r')
    expect(read(['\x1b[', '\r'])).toBe('[\r')
    expect(read(['\x1b', 'Look'])).toBe('Look')
  })

  it('keeps what is typed after the Escape key', () => {
    expect(read(['\x1b', 'O', 'P', 'E', 'N\r'], 100)).toBe('OPEN\r')
    expect(read(['\x1b', '[Done] next\r'], 100)).toBe('[Done] next\r')
    expect(read(['\x1bO', 'A'], 100)).toBe('OA')
  })

  it('holds back only a short start, and stays fast on hostile input', () => {
    const held: HeldKey = { text: '', at: 0 }
    for (let i = 0; i < 200; i++) typedText(held, i === 0 ? '\x1b[' : '0', 0)
    expect(held.text.length).toBeLessThan(50)
    const start = performance.now()
    read(['\x1b['.repeat(200_000), '\x1b[0000'.repeat(100_000)])
    expect(performance.now() - start).toBeLessThan(2000)
  })
})

describe('isTerminalReport', () => {
  it('knows what a terminal sends without a key press', () => {
    const reports = [
      '\x1b[I', '\x1b[O', '\x1b[<0;10;20M', '\x1b[<35;1;1m', '\x1b[M !!', '\x1b[32;10;20M', '\x1b[24;80R', '\x1b[?1;2c',
      '\x1b[>0;276;0c', '\x1b[0n', '\x1b[?2026;2$y', '\x1b[8;40;120t', '\x1b]11;rgb:1a1a/1a1a/1a1a\x07', '\x1bP>|xterm.js\x1b\\'
    ]
    for (const report of reports) expect(isTerminalReport(report), JSON.stringify(report)).toBe(true)
    expect(isTerminalReport(reports.join(''))).toBe(true)
  })

  it('counts everything a person can type', () => {
    for (const typed of ['a', '\r', '\x03', '\x1b', '\x1b[A', '\x1bOA', '\x1b[1;5D', '\x1b[3~', '\x1b[Z', '\x1b[200~x\x1b[201~', '\x1b[Ix', 'x\x1b[I', '']) {
      expect(isTerminalReport(typed), JSON.stringify(typed)).toBe(false)
    }
  })

  it('stays fast on a long write', () => {
    const start = performance.now()
    for (const part of ['\x1b[M', '\x1b[<0;1;1M', '\x1b[1;1;1', '\x1bP', '\x1b]1;rgb:']) {
      expect(typeof isTerminalReport(part.repeat(1_000_000 / part.length))).toBe('boolean')
      expect(typeof isTerminalReport(part.repeat(4000 / part.length) + 'x')).toBe('boolean')
    }
    // Eight times the old bound: a backtracking blowup takes minutes, a busy machine needs the room,
    // and the bound stays under the default test timeout so this assertion is what fails.
    expect(performance.now() - start).toBeLessThan(4000)
  })
})

describe('editsLine', () => {
  it.each(['\x15', '\x17', '\x01', '\t', '\x1b[D', '\x1b[3~', '\x1b\x7f', 'abc\x0b'])('knows that %j can change the line unseen', (data) => {
    expect(editsLine(data)).toBe(true)
  })

  it.each(['abc', '\r', '\n', '\x7f', '\b', '\x1b[200~one\r\ttwo\x1b[201~', 'é 日本'])('knows that %j is followed', (data) => {
    expect(editsLine(data)).toBe(false)
  })
})

describe('heldGap', () => {
  it.each([
    ['Escape and a letter', '\x1b', 'a', 80],
    ['Escape and a report of the terminal', '\x1b', '\x1b[I', 80],
    ['Escape and a move of the mouse', '\x1b', '\x1b[<35;10;10M', 80],
    ['a letter and a move of the mouse', 'a', '\x1b[<35;10;10M', 0],
    ['two letters', 'a', 'b', 10],
    ['a text and Enter', 'text', '\r', 80]
  ])('keeps %s apart', (_, before, next, gap) => {
    expect(heldGap(before, next, 1000)).toBe(gap)
    expect(heldGap(before, next, 5)).toBe(Math.min(gap, 5))
  })
})
