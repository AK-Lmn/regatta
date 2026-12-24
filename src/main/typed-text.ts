// What a person typed, without the arrow keys, function keys and paste marks between the letters.

/** The start of a key sequence whose end has not arrived yet, and when it came. */
export interface HeldKey {
  text: string
  at: number
}

/** A whole sequence: ESC [ numbers letter (arrows, Delete, paste marks) or ESC O letter (arrows, Home, End, F1 to F4). */
const KEY = /\x1b(?:\[[0-?]{0,32}[ -/]{0,8}[@-~]|O[A-DFHMP-S])/y
/** The start of one at the end of the data. */
const KEY_START = /\x1b(?:\[[0-?]{0,32}[ -/]{0,8}|O)?$/y

/** The parts of one key press arrive together. Whatever comes later was typed after the Escape key. */
const SPLIT_MS = 50

/** Removes key sequences from terminal input, also when one is split over several writes. */
export function typedText(held: HeldKey, data: string, now: number): string {
  let out = ''
  let input = data
  if (held.text && now - held.at <= SPLIT_MS) input = held.text + data
  else out = held.text.slice(1)
  held.text = ''

  let i = 0
  while (i < input.length) {
    if (input[i] !== '\x1b') {
      out += input[i++]
      continue
    }
    KEY.lastIndex = KEY_START.lastIndex = i
    const key = KEY.exec(input)
    if (key) {
      i += key[0].length
      continue
    }
    if (KEY_START.test(input)) {
      held.text = input.slice(i)
      held.at = now
      break
    }
    i++ // The Escape key itself. The text after it counts.
  }
  return out
}
