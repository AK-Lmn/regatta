// Reading the visible rows of a hidden terminal screen. For agents that print plain lines
// (aider), a logical line that the terminal wrapped onto several physical rows is joined back
// into one row, so a question that wraps in a narrow pane is still searched as one row. Agents
// that draw their own lines keep their rows as they are: the isWrapped bit can survive an
// in-place repaint, and joining then corrupts the screen.

/** The part of a terminal buffer the reader needs. */
export interface RowBuffer {
  viewportY: number
  baseY: number
  cursorY: number
  getLine(y: number): { isWrapped: boolean; translateToString(trimRight: boolean): string } | undefined
}

/** The visible rows as one string, the cursor's row in it (-1 when off screen), and per row whether the terminal wrapped it onto the row above. */
export function readRows(buf: RowBuffer, rowCount: number, joinWrapped = false): { text: string; cursorRow: number; wrapped: boolean[] } {
  const lines: string[] = []
  const wrapped: boolean[] = []
  let cursorRow = -1
  const cursorY = buf.baseY + buf.cursorY
  for (let y = buf.viewportY; y < buf.viewportY + rowCount; y++) {
    const line = buf.getLine(y)
    // Keep the blank at the edge of a row that goes on below, or two words grow together.
    const goesOn = joinWrapped && y + 1 < buf.viewportY + rowCount && buf.getLine(y + 1)?.isWrapped === true
    const text = line?.translateToString(!goesOn) ?? ''
    // A wrapped row continues the row above it; the first visible row cannot be joined.
    if (joinWrapped && line?.isWrapped && lines.length > 0) lines[lines.length - 1] = lines[lines.length - 1]! + text
    else {
      lines.push(text)
      // A joined logical row is complete; a physical row keeps the terminal's wrap bit, which
      // says this row continues the row above it.
      wrapped.push(joinWrapped ? false : line?.isWrapped === true)
    }
    if (y === cursorY) cursorRow = lines.length - 1
  }
  return { text: lines.join('\n'), cursorRow, wrapped }
}
