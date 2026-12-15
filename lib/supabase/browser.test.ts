// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { createClient } from './browser'

describe('browser client', () => {
  it('refuses to run on the server', () => {
    expect(() => createClient()).toThrow(/browser-only/)
  })
})
