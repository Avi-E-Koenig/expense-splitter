// @vitest-environment node
import { createHash, createHmac } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import {
  EMAIL_FLOW_MAX_AGE,
  fixedVerifierOf,
  openEmailFlow,
  sealEmailFlow,
} from './email-flow'

const FIXED = 'sb-127-auth-token-code-verifier'
const VERIFIER = 'base64-ZW1haWwtdmVyaWZpZXI'
// A throwaway test value, not a real secret.
const SECRET = 'test-auth-flow-secret-0123456789abcdef'
const NOW = Date.UTC(2026, 11, 17, 12)
const jar = (value = VERIFIER, name = FIXED) => [
  { name, value },
  { name: 'sb-127-auth-token', value: 'session' },
]
const seal = (value = VERIFIER, name = FIXED, secret = SECRET, now = NOW) =>
  sealEmailFlow({ name, value }, secret, now)

describe('fixedVerifierOf', () => {
  it('finds the one fixed verifier, not a flow slot or the index', () => {
    expect(
      fixedVerifierOf([
        ...jar(),
        { name: 'sb-127-auth-token-flow-abcdefgh-code-verifier', value: 'x' },
        { name: 'sb-127-auth-token-flows-code-verifier', value: 'y' },
      ]),
    ).toEqual({ name: FIXED, value: VERIFIER })
  })

  it.each([
    ['none', []],
    ['an empty one', jar('')],
    ['a chunk', jar(VERIFIER, `${FIXED}.0`)],
    [
      'two storage keys',
      [...jar(), ...jar('other', 'sb-x-auth-token-code-verifier')],
    ],
  ])('refuses %s', (_n, cookies) => {
    expect(fixedVerifierOf(cookies)).toBeNull()
  })
})

describe('the email flow record', () => {
  it('opens against the verifier it was sealed over', () => {
    expect(openEmailFlow(seal(), jar(), SECRET, NOW)).toBe(true)
  })

  it('opens until it expires, not after', () => {
    const last = NOW + EMAIL_FLOW_MAX_AGE * 1000
    expect(openEmailFlow(seal(), jar(), SECRET, last)).toBe(true)
    expect(openEmailFlow(seal(), jar(), SECRET, last + 1000)).toBe(false)
  })

  // #133: a Google verifier (or any other) put into the fixed cookie.
  it('never opens over a substituted verifier', () => {
    expect(openEmailFlow(seal(), jar('base64-Z29vZ2xl'), SECRET, NOW)).toBe(
      false,
    )
  })

  it('never opens for another cookie name', () => {
    const other = 'sb-x-auth-token-code-verifier'
    expect(openEmailFlow(seal(), jar(VERIFIER, other), SECRET, NOW)).toBe(false)
  })

  it('never opens without the secret, or under another one', () => {
    expect(openEmailFlow(seal(), jar(), null, NOW)).toBe(false)
    expect(
      openEmailFlow(
        seal(VERIFIER, FIXED, 'another-secret-0123456789abcdefghij'),
        jar(),
        SECRET,
        NOW,
      ),
    ).toBe(false)
  })

  it('never opens without a single fixed verifier', () => {
    expect(openEmailFlow(seal(), [], SECRET, NOW)).toBe(false)
    expect(
      openEmailFlow(seal(), jar(VERIFIER, `${FIXED}.0`), SECRET, NOW),
    ).toBe(false)
  })

  it('refuses an edited, extended or malformed record', () => {
    const { exp, mac } = JSON.parse(seal())
    // A later expiry with its own valid MAC is still too far out.
    const far = exp + 60
    const farMac = createHmac('sha256', SECRET)
      .update(
        JSON.stringify([
          'es-email-flow/v1',
          FIXED,
          far,
          createHash('sha256').update(VERIFIER).digest('hex'),
        ]),
      )
      .digest('hex')
    for (const raw of [
      undefined,
      '',
      'not json',
      '[]',
      'null',
      JSON.stringify({ exp: exp + 1, mac }),
      JSON.stringify({ exp: far, mac: farMac }),
      JSON.stringify({ exp, mac: mac.toUpperCase() }),
      JSON.stringify({ exp: String(exp), mac }),
      JSON.stringify({ exp, mac, extra: 1 }),
      JSON.stringify({ exp, mac: 'a'.repeat(300) }),
    ])
      expect(openEmailFlow(raw, jar(), SECRET, NOW)).toBe(false)
  })
})
