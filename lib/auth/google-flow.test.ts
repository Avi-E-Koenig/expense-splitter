// @vitest-environment node
import {
  type GoogleFlow,
  googleErrorOutcome,
  googleMessage,
  googleOutcomeOf,
  isGoogleStartUrl,
  openGoogleFlow,
  sealGoogleFlow,
} from './google-flow'

const GUEST = '5b0b6b9e-8f1c-4a57-9d3e-2f4a1c0e7b11'
const FLOW = '0123456789abcdef0123456789abcdef'
const VERIFIER = 'base64-dmVyaWZpZXItb25l'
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
/** A sealed record with some fields edited after sealing. */
const tampered = (flow: GoogleFlow, edit: Record<string, unknown>) =>
  JSON.stringify({ ...JSON.parse(sealGoogleFlow(flow, VERIFIER)), ...edit })

describe('sealGoogleFlow / openGoogleFlow', () => {
  it('round-trips a sign-in and a link under the flow’s verifier', () => {
    for (const flow of [SIGN_IN, LINK])
      expect(openGoogleFlow(sealGoogleFlow(flow, VERIFIER), jar())).toEqual(
        flow,
      )
  })

  it('refuses a record edited in the browser', () => {
    // A link turned into a sign-in would skip the guest checks.
    expect(
      openGoogleFlow(
        tampered(LINK, { mode: 'sign-in', guest: undefined }),
        jar(),
      ),
    ).toBeNull()
    expect(
      openGoogleFlow(
        tampered(LINK, { guest: '0f0e0d0c-0b0a-4908-8706-050403020100' }),
        jar(),
      ),
    ).toBeNull()
    expect(
      openGoogleFlow(tampered(SIGN_IN, { next: '/elsewhere' }), jar()),
    ).toBeNull()
    expect(
      openGoogleFlow(tampered(SIGN_IN, { mac: '0'.repeat(64) }), jar()),
    ).toBeNull()
  })

  it('is bound to the PKCE flow: another flow’s or a missing verifier fails', () => {
    const sealed = sealGoogleFlow(LINK, VERIFIER)
    expect(openGoogleFlow(sealed, jar(FLOW, 'base64-b3RoZXI'))).toBeNull()
    expect(
      openGoogleFlow(sealed, jar('ffffffffffffffffffffffffffffffff')),
    ).toBeNull()
    expect(openGoogleFlow(sealed, [])).toBeNull()
    expect(openGoogleFlow(sealed, jar(FLOW, ''))).toBeNull()
    // Re-pointing the record at another flow breaks the MAC too.
    const other = 'ffffffffffffffffffffffffffffffff'
    expect(
      openGoogleFlow(tampered(LINK, { flow: other }), jar(other)),
    ).toBeNull()
  })

  it('makes next safe again, after normalization', () => {
    for (const next of ['//evil.example', 'https://evil.example', '/a/..//e'])
      expect(
        openGoogleFlow(sealGoogleFlow({ ...SIGN_IN, next }, VERIFIER), jar()),
      ).toEqual({ ...SIGN_IN, next: '/' })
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
    ['extra keys', tampered(SIGN_IN, { extra: 1 })],
    ['a bad flow id', tampered(SIGN_IN, { flow: '../x' })],
    ['a guest that is not a user id', tampered(LINK, { guest: 'me' })],
    ['an uppercase guest id', tampered(LINK, { guest: GUEST.toUpperCase() })],
    [
      'too long',
      sealGoogleFlow({ ...SIGN_IN, next: `/${'a'.repeat(3000)}` }, VERIFIER),
    ],
  ])('refuses %s', (_name, raw) => {
    expect(openGoogleFlow(raw, jar())).toBeNull()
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
