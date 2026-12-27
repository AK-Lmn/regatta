import { expect, it, vi } from 'vitest'
import { oneAtATime } from './agents'

it('gives a call that comes while the task runs the same answer, and runs again after that', async () => {
  let done = (_: string): void => undefined
  const task = vi.fn(() => new Promise<string>((resolve) => (done = resolve)))
  const search = oneAtATime(task)
  const both = [search(), search()]
  expect(task).toHaveBeenCalledOnce()
  done('one')
  expect(await Promise.all(both)).toEqual(['one', 'one'])
  const next = search()
  expect(task).toHaveBeenCalledTimes(2)
  done('two')
  expect(await next).toBe('two')
})

it('runs again after a task that failed', async () => {
  const task = vi.fn().mockRejectedValueOnce(new Error('no')).mockResolvedValue('yes')
  const search = oneAtATime(task)
  await expect(search()).rejects.toThrow('no')
  expect(await search()).toBe('yes')
})
