// @vitest-environment node
import { describe, expect, it } from 'vitest'
import {
  encodeGoogleFlow,
  googleErrorOutcome,
  googleMessage,
  googleOutcomeOf,
  isGoogleStartUrl,
  parseGoogleFlow,
} from './google-flow'

const GUEST = '5b0b6b9e-8f1c-4a57-9d3e-2f4a1c0e7b11'

describe('parseGoogleFlow', () => {
  it('round-trips a sign-in and a link', () => {
    for (const flow of [
      { mode: 'sign-in', next: '/groups/x?tab=1' } as const,
      { mode: 'link', guest: GUEST, next: '/' } as const,
    ])
      expect(parseGoogleFlow(encodeGoogleFlow(flow))).toEqual(flow)
  })

  it('makes next safe again, after normalization', () => {
    for (const next of ['//evil.example', 'https://evil.example', '/a/..//e'])
      expect(
        parseGoogleFlow(JSON.stringify({ mode: 'sign-in', next })),
      ).toEqual({ mode: 'sign-in', next: '/' })
  })

  it.each([
    ['absent', undefined],
    ['empty', ''],
    ['not JSON', 'link'],
    ['an array', '[]'],
    ['null', 'null'],
    ['an unknown mode', JSON.stringify({ mode: 'merge', next: '/' })],
    ['no next', JSON.stringify({ mode: 'sign-in' })],
    [
      'extra keys',
      JSON.stringify({ mode: 'sign-in', next: '/', guest: GUEST }),
    ],
    ['a link without a guest', JSON.stringify({ mode: 'link', next: '/' })],
    [
      'a guest that is not a user id',
      JSON.stringify({ mode: 'link', guest: 'me', next: '/' }),
    ],
    [
      'an uppercase guest id',
      JSON.stringify({ mode: 'link', guest: GUEST.toUpperCase(), next: '/' }),
    ],
    [
      'too long',
      JSON.stringify({ mode: 'sign-in', next: `/${'a'.repeat(3000)}` }),
    ],
  ])('rejects %s', (_name, raw) => {
    expect(parseGoogleFlow(raw)).toBeNull()
  })
})

describe('googleErrorOutcome', () => {
  const outcome = (query: string) =>
    googleErrorOutcome(new URLSearchParams(query))

  it('reads the error codes Auth sends for a refused link', () => {
    expect(
      outcome(
        'error=invalid_request&error_code=identity_already_exists&error_description=x',
      ),
    ).toBe('taken')
    expect(outcome('error=invalid_request&error_code=email_exists')).toBe(
      'email',
    )
  })

  it('treats a cancel, an unknown or a repeated code as failed', () => {
    expect(outcome('error=access_denied&error_description=denied')).toBe(
      'failed',
    )
    expect(outcome('error=server_error&error_code=unexpected_failure')).toBe(
      'failed',
    )
    expect(
      outcome('error_code=identity_already_exists&error_code=email_exists'),
    ).toBe('failed')
  })
})

it('googleOutcomeOf accepts only known outcomes', () => {
  expect(googleOutcomeOf('taken')).toBe('taken')
  expect(googleOutcomeOf('failed')).toBe('failed')
  expect(googleOutcomeOf('ok')).toBeNull()
  expect(googleOutcomeOf(['taken'])).toBeNull()
  expect(googleOutcomeOf(undefined)).toBeNull()
})

describe('isGoogleStartUrl', () => {
  const SUPABASE = 'http://127.0.0.1:54321'
  it('a sign-in goes only to our project’s /authorize', () => {
    expect(
      isGoogleStartUrl(
        `${SUPABASE}/auth/v1/authorize?provider=google`,
        'sign-in',
        SUPABASE,
      ),
    ).toBe(true)
    for (const url of [
      'https://evil.example/auth/v1/authorize',
      `${SUPABASE}/auth/v1/token`,
      'https://accounts.google.com/o/oauth2/v2/auth',
      null,
      'not a url',
    ])
      expect(isGoogleStartUrl(url, 'sign-in', SUPABASE)).toBe(false)
  })

  it('a link goes only to Google over https', () => {
    expect(
      isGoogleStartUrl(
        'https://accounts.google.com/o/oauth2/v2/auth?client_id=x',
        'link',
        SUPABASE,
      ),
    ).toBe(true)
    for (const url of [
      'http://accounts.google.com/o/oauth2/v2/auth',
      'https://accounts.google.com.evil.example/',
      `${SUPABASE}/auth/v1/authorize`,
    ])
      expect(isGoogleStartUrl(url, 'link', SUPABASE)).toBe(false)
  })
})

describe('googleMessage', () => {
  it('tells a guest plainly that the account exists, and that nothing changed', () => {
    expect(googleMessage('taken', true)).toMatch(/already has an account/)
    expect(googleMessage('email', true)).toMatch(/never merged/)
    for (const outcome of ['taken', 'email', 'failed'] as const)
      expect(googleMessage(outcome, true)).toMatch(
        /Nothing changed: you’re still a guest/,
      )
  })

  it('a sign-in that didn’t finish changed nothing', () => {
    expect(googleMessage('failed', false)).toMatch(/Nothing changed/)
  })
})
