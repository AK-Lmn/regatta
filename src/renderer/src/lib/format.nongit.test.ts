import { expect, it } from 'vitest'
import { NON_GIT_WARNING, nonGitWarning } from './format'

it('shows the warning when the folder is not a git repository', () => {
  expect(nonGitWarning(false)).toBe(NON_GIT_WARNING)
  expect(nonGitWarning(false)).toContain('Not a git repository')
})

it('shows nothing for a git repository', () => {
  expect(nonGitWarning(true)).toBeNull()
})

it('shows nothing while the first read is still on its way', () => {
  expect(nonGitWarning(null)).toBeNull()
})

it('names what does not work without git', () => {
  expect(NON_GIT_WARNING).toContain('Heats')
  expect(NON_GIT_WARNING).toContain('night watch')
  expect(NON_GIT_WARNING).toContain('Git panel')
})
