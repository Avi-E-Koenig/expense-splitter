// @vitest-environment node
import { describe, expect, it } from 'vitest'
import {
  GENERIC_ERROR,
  INVALID_CREDENTIALS,
  RESET_SENT,
  checkEmail,
  checkNewPassword,
  guestSaveOutcome,
  resetOutcome,
  signInOutcome,
  signUpOutcome,
  updatePasswordOutcome,
} from './forms'

const err = (code?: string, extra: Record<string, unknown> = {}) => ({
  name: 'AuthApiError',
  message: 'Supabase text that must never be shown',
  status: 400,
  code,
  ...extra,
})

describe('checkEmail', () => {
  it.each(['a@b.co', '  first.last+tag@example.test  '])('accepts %j', (v) =>
    expect(checkEmail(v)).toEqual({ email: v.trim() }),
  )
  it.each(['', 'nope', 'a@b', 'a b@c.de', `${'x'.repeat(250)}@b.co`])(
    'rejects %j',
    (v) => expect(checkEmail(v)).toHaveProperty('error'),
  )
})

describe('checkNewPassword', () => {
  it('needs 8 characters, counted as code points', () => {
    expect(checkNewPassword('1234567')).toMatch(/at least 8/)
    expect(checkNewPassword('12345678')).toBeNull()
    // 4 emoji are 8 UTF-16 units but 4 characters.
    expect(checkNewPassword('😀'.repeat(4))).toMatch(/at least 8/)
    expect(checkNewPassword('😀'.repeat(8))).toBeNull()
  })
  it('stops at 72 bytes (bcrypt ignores the rest)', () => {
    expect(checkNewPassword('a'.repeat(72))).toBeNull()
    expect(checkNewPassword('a'.repeat(73))).toMatch(/at most 72 bytes/)
    // 4 bytes each in UTF-8: 19 of them are 76 bytes.
    expect(checkNewPassword('😀'.repeat(19))).toMatch(/too long/)
  })
})

describe('signUpOutcome: no account enumeration', () => {
  it.each([undefined, 'user_already_exists', 'email_exists'])(
    '%s → the same "check your email"',
    (code) => {
      expect(signUpOutcome(code ? err(code) : null)).toEqual({ sent: true })
    },
  )
  it('a per-address resend limit also reads as sent', () => {
    // Local Auth answers a repeat sign-up of an unconfirmed address with
    // this: a different answer would reveal that the address signed up.
    expect(
      signUpOutcome(err('over_email_send_rate_limit', { status: 429 })),
    ).toEqual({ sent: true })
  })
  it('maps the errors a visitor can act on', () => {
    expect(signUpOutcome(err('weak_password'))).toMatchObject({
      fields: { password: expect.stringMatching(/stronger/) },
    })
    expect(signUpOutcome(err('validation_failed'))).toMatchObject({
      fields: { email: expect.any(String) },
    })
    expect(signUpOutcome(err('captcha_failed'))).toMatchObject({
      message: expect.stringMatching(/human check/),
    })
    expect(signUpOutcome(err('over_request_rate_limit'))).toMatchObject({
      message: expect.stringMatching(/Too many attempts/),
    })
  })
  it('never shows Supabase text for anything else', () => {
    expect(signUpOutcome(err('unexpected_failure'))).toEqual({
      message: GENERIC_ERROR,
    })
    expect(
      signUpOutcome(err(undefined, { name: 'AuthRetryableFetchError' })),
    ).toEqual({ message: GENERIC_ERROR })
  })
})

describe('signInOutcome', () => {
  it('one message for a wrong password and an unknown email', () => {
    expect(signInOutcome(err('invalid_credentials'))).toEqual({
      message: INVALID_CREDENTIALS,
    })
  })
  it('an unconfirmed address (only after the right password)', () => {
    expect(signInOutcome(err('email_not_confirmed'))).toMatchObject({
      message: expect.stringMatching(/Confirm your email/),
    })
  })
  it('success', () => expect(signInOutcome(null)).toEqual({ ok: true }))
  it('anything else is generic', () =>
    expect(signInOutcome(err('weird'))).toEqual({ message: GENERIC_ERROR }))
})

describe('resetOutcome: always "if an account exists"', () => {
  it.each([undefined, 'user_not_found', 'over_email_send_rate_limit'])(
    '%s → sent',
    (code) =>
      expect(resetOutcome(code ? err(code) : null)).toEqual({ sent: true }),
  )
  it('the sent copy names no account', () => {
    expect(RESET_SENT).toMatch(/If an account exists/)
  })
  it('a CAPTCHA failure or an outage is not "sent"', () => {
    expect(resetOutcome(err('captcha_failed'))).toHaveProperty('message')
    expect(
      resetOutcome(err(undefined, { name: 'AuthRetryableFetchError' })),
    ).toEqual({ message: GENERIC_ERROR })
    expect(resetOutcome(err('unexpected_failure', { status: 500 }))).toEqual({
      message: GENERIC_ERROR,
    })
  })
})

describe('updatePasswordOutcome', () => {
  it('maps the password errors to the field', () => {
    expect(updatePasswordOutcome(err('same_password'))).toMatchObject({
      fields: { password: expect.stringMatching(/different/) },
    })
    expect(updatePasswordOutcome(err('weak_password'))).toMatchObject({
      fields: { password: expect.stringMatching(/stronger/) },
    })
  })
  it('a wrong reauthentication code goes to the code field', () => {
    expect(
      updatePasswordOutcome(err('reauthentication_not_valid')),
    ).toMatchObject({ fields: { code: expect.stringMatching(/code/) } })
  })

  it('a lost session asks for a new link', () => {
    expect(
      updatePasswordOutcome(
        err(undefined, { name: 'AuthSessionMissingError', status: 400 }),
      ),
    ).toMatchObject({ message: expect.stringMatching(/new reset link/) })
  })
  it('success', () => expect(updatePasswordOutcome(null)).toEqual({ ok: true }))
})

describe('guestSaveOutcome: a guest asks to save their demo (#18)', () => {
  it('no error: the link is on its way', () => {
    expect(guestSaveOutcome(null)).toEqual({ sent: true })
  })
  it.each(['email_exists', 'user_already_exists'])(
    '%s: refused, never merged (D1), with a way to the other account',
    (code) => {
      const out = guestSaveOutcome({ code, status: 422 })
      expect(out).toEqual({
        fields: {
          email: expect.stringMatching(/already has an account.*Sign in/),
        },
      })
    },
  )
  it('a second request within a minute waits', () => {
    expect(
      guestSaveOutcome({ code: 'over_email_send_rate_limit', status: 429 }),
    ).toEqual({ message: expect.stringMatching(/Wait a minute/) })
  })
  it.each(['validation_failed', 'email_address_invalid'])(
    '%s: an email field error',
    (code) => {
      expect(guestSaveOutcome({ code, status: 400 })).toEqual({
        fields: { email: expect.stringMatching(/name@example\.com/) },
      })
    },
  )
  it('a session that is gone says so', () => {
    expect(guestSaveOutcome({ name: 'AuthSessionMissingError' })).toEqual({
      message: expect.stringMatching(/guest session has ended/),
    })
  })
  it('an outage is generic', () => {
    expect(
      guestSaveOutcome({ name: 'AuthRetryableFetchError', status: 0 }),
    ).toEqual({ message: GENERIC_ERROR })
  })
})
