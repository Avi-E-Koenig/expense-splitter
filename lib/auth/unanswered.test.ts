import { describe, expect, it } from 'vitest'
import { isRetryable } from './forms'
import { unansweredStatus } from './unanswered'

describe('unansweredStatus / isRetryable agree', () => {
  it.each([408, 429, 500, 502, 503, 504])('%i: Auth could not answer', (s) => {
    expect(unansweredStatus(s)).toBe(true)
    expect(isRetryable({ name: 'AuthApiError', status: s })).toBe(true)
  })
  it.each([400, 401, 403, 404, 422])('%i: an answer', (s) => {
    expect(unansweredStatus(s)).toBe(false)
    expect(isRetryable({ name: 'AuthApiError', status: s })).toBe(false)
  })
  it('a network failure is retryable', () => {
    expect(isRetryable({ name: 'AuthRetryableFetchError', status: 0 })).toBe(
      true,
    )
  })
})
