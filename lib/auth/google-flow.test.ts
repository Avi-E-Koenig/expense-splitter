// @vitest-environment node
import { createHmac } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import {
  GOOGLE_FLOW_MAX_AGE,
  type GoogleFlow,
  googleErrorOutcome,
  googleMessage,
  googleOutcomeOf,
  isGoogleStartUrl,
  legacyVerifierName,
  openGoogleFlow,
  sealGoogleFlow,
} from './google-flow'

const GUEST = '5b0b6b9e-8f1c-4a57-9d3e-2f4a1c0e7b11'
const FLOW = '0123456789abcdef0123456789abcdef'
const VERIFIER = 'base64-dmVyaWZpZXItb25l'
// A throwaway test value, not a real secret.
const SECRET = 'test-auth-flow-secret-0123456789abcdef'
const NOW = Date.UTC(2026, 11, 16, 12)
const jar = (flow = FLOW, value = VERIFIER) => [
  { name: `sb-127-auth-token-flow-${flow}-code-verifier`, value },
  { name: 'sb-127-auth-token', value: 'session' },
]
const SIGN_IN: GoogleFlow = {
  mode: 'sign-in',
  next: '/groups/x?tab=1',
  flow: FLOW,
}
const LINK: GoogleFlow = { mode: 'link', guest: GUEST, next: '/', flow: FLOW }
const seal = (flow: GoogleFlow, verifier = VERIFIER, secret = SECRET) =>
  sealGoogleFlow(flow, verifier, secret, NOW)
const open = (
  raw: string | undefined,
  cookies = jar(),
  secret: string | null = SECRET,
) => openGoogleFlow(raw, cookies, secret, NOW)
/** A sealed record with some fields edited after sealing. */
const tampered = (flow: GoogleFlow, edit: Record<string, unknown>) =>
  JSON.stringify({ ...JSON.parse(seal(flow)), ...edit })

describe('sealGoogleFlow / openGoogleFlow', () => {
  it('round-trips a sign-in and a link under the server secret', () => {
    for (const flow of [SIGN_IN, LINK]) expect(open(seal(flow))).toEqual(flow)
  })

  it('refuses a record signed with another secret, or with none', () => {
    expect(
      open(seal(LINK, VERIFIER, 'another-secret-0123456789abcdef!!')),
    ).toBeNull()
    expect(open(seal(LINK), jar(), null)).toBeNull()
    expect(open(seal(LINK), jar(), '')).toBeNull()
  })

  it('refuses a substituted verifier, even with a MAC recomputed in the browser', () => {
    // Both cookies are readable and writable in the browser: an attacker
    // swaps in their own verifier and recomputes a MAC with what they
    // hold (the old scheme keyed it by the verifier). Without the server
    // secret, neither opens.
    const theirs = 'base64-YXR0YWNrZXI'
    expect(open(seal(LINK), jar(FLOW, theirs))).toBeNull()
    const record = JSON.parse(seal(LINK))
    const forged = createHmac('sha256', theirs)
      .update(
        JSON.stringify([
          'es-google-flow/v1',
          'sign-in',
          '',
          '/',
          FLOW,
          record.exp,
        ]),
      )
      .digest('hex')
    expect(
      open(
        JSON.stringify({
          mode: 'sign-in',
          next: '/',
          flow: FLOW,
          exp: record.exp,
          mac: forged,
        }),
        jar(FLOW, theirs),
      ),
    ).toBeNull()
  })

  it('refuses a record edited in the browser', () => {
    // A link turned into a sign-in would skip the guest checks.
    expect(
      open(tampered(LINK, { mode: 'sign-in', guest: undefined })),
    ).toBeNull()
    expect(
      open(tampered(LINK, { guest: '0f0e0d0c-0b0a-4908-8706-050403020100' })),
    ).toBeNull()
    expect(open(tampered(SIGN_IN, { next: '/elsewhere' }))).toBeNull()
    expect(open(tampered(SIGN_IN, { mac: '0'.repeat(64) }))).toBeNull()
  })

  it('expires, and refuses an expiry pushed out', () => {
    const sealed = seal(LINK)
    const later = (s: number) =>
      openGoogleFlow(sealed, jar(), SECRET, NOW + s * 1000)
    expect(later(GOOGLE_FLOW_MAX_AGE)).toEqual(LINK)
    expect(later(GOOGLE_FLOW_MAX_AGE + 1)).toBeNull()
    const exp = JSON.parse(sealed).exp
    expect(open(tampered(LINK, { exp: exp + 3600 }))).toBeNull()
    expect(open(tampered(LINK, { exp: String(exp) }))).toBeNull()
  })

  it('is bound to the PKCE flow: another flow’s or a missing verifier fails', () => {
    const sealed = seal(LINK)
    expect(open(sealed, jar('ffffffffffffffffffffffffffffffff'))).toBeNull()
    expect(open(sealed, [])).toBeNull()
    expect(open(sealed, jar(FLOW, ''))).toBeNull()
    const other = 'ffffffffffffffffffffffffffffffff'
    expect(open(tampered(LINK, { flow: other }), jar(other))).toBeNull()
  })

  it('makes next safe again, after normalization', () => {
    for (const next of ['//evil.example', 'https://evil.example', '/a/..//e'])
      expect(open(seal({ ...SIGN_IN, next }))).toEqual({
        ...SIGN_IN,
        next: '/',
      })
  })

  it.each([
    ['absent', undefined],
    ['empty', ''],
    ['not JSON', 'link'],
    ['an array', '[]'],
    ['null', 'null'],
    ['an unknown mode', tampered(SIGN_IN, { mode: 'merge' })],
    ['no next', tampered(SIGN_IN, { next: undefined })],
    ['no mac', tampered(SIGN_IN, { mac: undefined })],
    ['no expiry', tampered(SIGN_IN, { exp: undefined })],
    ['extra keys', tampered(SIGN_IN, { extra: 1 })],
    ['a bad flow id', tampered(SIGN_IN, { flow: '../x' })],
    ['a guest that is not a user id', tampered(LINK, { guest: 'me' })],
    ['an uppercase guest id', tampered(LINK, { guest: GUEST.toUpperCase() })],
    ['too long', seal({ ...SIGN_IN, next: `/${'a'.repeat(3000)}` })],
  ])('refuses %s', (_name, raw) => {
    expect(open(raw)).toBeNull()
  })
})

it('legacyVerifierName is the fixed key of the slot’s storage key', () => {
  expect(
    legacyVerifierName(`sb-127-auth-token-flow-${FLOW}-code-verifier`, FLOW),
  ).toBe('sb-127-auth-token-code-verifier')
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

  it('unfinished never says nothing changed: the save may have worked', () => {
    for (const guest of [true, false]) {
      expect(googleMessage('unfinished', guest)).toMatch(/may have worked/)
      expect(googleMessage('unfinished', guest)).not.toMatch(/Nothing changed/)
    }
    expect(googleOutcomeOf('unfinished')).toBe('unfinished')
  })

  it('a sign-in that didn’t finish changed nothing', () => {
    expect(googleMessage('failed', false)).toMatch(/Nothing changed/)
  })
})
