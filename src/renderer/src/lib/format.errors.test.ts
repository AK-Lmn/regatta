import { describe, expect, it } from 'vitest'
import { cleanError } from './format'

describe('cleanError', () => {
  it('leaves only the sentence that the engine wrote', () => {
    const wrapped = (rest: string): Error => new Error(`Error invoking remote method 'heats:start': ${rest}`)
    expect(cleanError(wrapped('Error: Pick at least two agents.'))).toBe('Pick at least two agents.')
    expect(cleanError(wrapped('MergeRefused: The lane has open changes.'))).toBe('The lane has open changes.')
    expect(cleanError(wrapped('Error: fatal: not a git repository'))).toBe('fatal: not a git repository')
  })

  it('leaves an error of the window itself as it is', () => {
    expect(cleanError(new Error('Note: the microphone is busy'))).toBe('Note: the microphone is busy')
    expect(cleanError('plain words')).toBe('plain words')
  })
})
