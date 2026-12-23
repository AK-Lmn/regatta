import { afterEach, expect, it } from 'vitest'
import { hasUnsavedEdits, useFiles } from './files'

afterEach(() => useFiles.getState().setFile(null))

it.each(['\r\n', '\n'])('opens %j files with textarea line endings and retains the original text', (ending) => {
  const content = ['one', 'two', ''].join(ending)
  useFiles.getState().setFile({
    path: 'notes.txt', root: '/project', content, size: content.length, binary: false, tooLarge: false
  })
  expect(useFiles.getState().file?.content).toBe(content)
  expect(useFiles.getState().lineEnding).toBe(ending)
  expect(useFiles.getState().draft).toBe('one\ntwo\n')
  expect(hasUnsavedEdits(useFiles.getState())).toBe(false)
  useFiles.getState().setDraft('one\nsecond\n')
  expect(hasUnsavedEdits(useFiles.getState())).toBe(true)
  useFiles.getState().setDraft('one\ntwo\n')
  expect(hasUnsavedEdits(useFiles.getState())).toBe(false)
})
