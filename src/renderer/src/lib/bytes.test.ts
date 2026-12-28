import { describe, expect, it } from 'vitest'
import { formatBytes } from './bytes'

describe('formatBytes', () => {
  it('formats bytes and kilobytes without decimals', () => {
    expect(formatBytes(0)).toBe('0 B')
    expect(formatBytes(512)).toBe('512 B')
    expect(formatBytes(512 * 1024)).toBe('512 KB')
  })

  it('formats megabytes and gigabytes with one decimal', () => {
    expect(formatBytes(1.2 * 1024 * 1024)).toBe('1.2 MB')
    expect(formatBytes(3.4 * 1024 * 1024 * 1024)).toBe('3.4 GB')
  })

  it.each([
    [1_048_063, '1023 KB'],
    [1_048_064, '1.0 MB'],
    [1_048_065, '1.0 MB'],
    [1_048_576, '1.0 MB'],
    [1_073_689_395, '1023.9 MB'],
    [1_073_689_396, '1.0 GB'],
    [1_073_689_397, '1.0 GB'],
    [1_073_741_824, '1.0 GB'],
    [1023.96 * 1024 ** 3, '1.0 TB'],
    [1023.96 * 1024 ** 6, '1024.0 EB']
  ])('formats %i bytes as %s near unit boundaries', (bytes, expected) => {
    expect(formatBytes(bytes)).toBe(expected)
  })
})
