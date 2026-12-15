import { describe, expect, it } from 'vitest'
import { isUuid } from './uuid'

describe('isUuid', () => {
  it('accepts a canonical lowercase UUID', () => {
    expect(isUuid('0b6c812a-1d2e-4f3a-9b8c-7d6e5f4a3b2c')).toBe(true)
  })

  it.each([
    ['uppercase', '0B6C812A-1D2E-4F3A-9B8C-7D6E5F4A3B2C'],
    ['braces', '{0b6c812a-1d2e-4f3a-9b8c-7d6e5f4a3b2c}'],
    ['no dashes', '0b6c812a1d2e4f3a9b8c7d6e5f4a3b2c'],
    ['trailing text', '0b6c812a-1d2e-4f3a-9b8c-7d6e5f4a3b2c/x'],
    ['a newline after it', '0b6c812a-1d2e-4f3a-9b8c-7d6e5f4a3b2c\n'],
    ['empty', ''],
    ['a number', 42],
    ['null', null],
    ['an object', { toString: () => '0b6c812a-1d2e-4f3a-9b8c-7d6e5f4a3b2c' }],
  ])('rejects %s', (_, value) => {
    expect(isUuid(value)).toBe(false)
  })
})
