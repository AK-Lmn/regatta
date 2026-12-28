import { describe, expect, it, vi } from 'vitest'

const fsMock = vi.hoisted(() => {
  const folders = new Map<string, string>([
    ['/workspace/project', '/workspace/Project'],
    ['/workspace/project/src', '/workspace/Project/Src'],
    ['/workspace/project/other', '/workspace/Project/Other']
  ])
  const missing = (): never => {
    throw Object.assign(new Error('missing'), { code: 'ENOENT' })
  }
  const realpathSync = Object.assign(
    (path: string): string => {
      if (!folders.has(path.toLowerCase())) missing()
      return path
    },
    {
      native: (path: string): string => {
        const actual = folders.get(path.toLowerCase())
        return actual ?? missing()
      }
    }
  )
  return { realpathSync }
})

vi.mock('node:fs', () => ({ realpathSync: fsMock.realpathSync }))

import { canonical, related } from './paths'

describe('native path canonicalization', () => {
  it('uses the on-disk casing for existing folders and keeps a missing tail', () => {
    expect(canonical('/workspace/project/src')).toBe('/workspace/Project/Src')
    expect(canonical('/workspace/project/src/missing')).toBe('/workspace/Project/Src/missing')
    expect(related('/workspace/Project', '/workspace/project/src')).toBe(true)
    expect(related('/workspace/project/src', '/workspace/project/other')).toBe(false)
  })
})
