// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EMAIL_FLOW_MAX_AGE, openEmailFlow } from '@/lib/auth/email-flow'

const auth = {
  signOut: vi.fn(),
  getClaims: vi.fn(),
  getUser: vi.fn(),
  updateUser: vi.fn(),
  reauthenticate: vi.fn(),
  refreshSession: vi.fn(),
  signUp: vi.fn(),
  resetPasswordForEmail: vi.fn(),
}
vi.mock('@/lib/supabase/server', () => ({
  createActionClient: async () => ({ auth }),
}))
const jar = new Map<string, string>()
const deleted: string[] = []
const sets: { name: string; value: string; options: object }[] = []
vi.mock('next/headers', () => ({
  cookies: async () => ({
    getAll: () => [...jar].map(([name, value]) => ({ name, value })),
    delete: (name: string) => deleted.push(name),
    set: (name: string, value: string, options: object) => {
      sets.push({ name, value, options })
      jar.set(name, value)
    },
  }),
  headers: async () => new Headers({ host: 'localhost:3000' }),
}))
vi.mock('next/navigation', () => ({
  redirect: (url: string) => {
    throw new Error(`REDIRECT ${url}`)
  },
}))

const { requestReset, saveGuest, signOut, signUp, updatePassword } =
  await import('./actions')

const PASSWORD = 'a-new-password-1'
function form(extra: Record<string, string> = {}) {
  const data = new FormData()
  const fields = {
    password: PASSWORD,
    confirm: PASSWORD,
    user: 'user-a',
    session: 'session-a',
    ...extra,
  }
  for (const [k, v] of Object.entries(fields)) data.set(k, v)
  return data
}
const submit = (extra?: Record<string, string>) =>
  updatePassword({ email: '' }, form(extra))

const signedIn = (claims: Record<string, unknown> | null) =>
  auth.getClaims.mockResolvedValue({ data: claims ? { claims } : null })

beforeEach(() => {
  for (const fn of Object.values(auth)) fn.mockReset()
  signedIn({ sub: 'user-a', session_id: 'session-a', is_anonymous: false })
  auth.getUser.mockResolvedValue({
    data: { user: { id: 'user-a' } },
    error: null,
  })
  auth.updateUser.mockResolvedValue({ error: null })
  auth.reauthenticate.mockResolvedValue({ error: null })
  auth.refreshSession.mockResolvedValue({ error: null })
})

describe('signOut', () => {
  beforeEach(() => {
    jar.clear()
    deleted.length = 0
    for (const name of [
      'sb-x-auth-token.0',
      'sb-x-auth-token.1',
      'sb-x-auth-token-code-verifier',
      'theme',
    ])
      jar.set(name, 'v')
  })

  it('when Auth is unreachable, clears every session cookie chunk anyway', async () => {
    auth.signOut.mockResolvedValue({
      error: { name: 'AuthRetryableFetchError', status: 0 },
    })
    await expect(signOut()).rejects.toThrow('REDIRECT /')
    expect(auth.signOut).toHaveBeenCalledWith({ scope: 'local' })
    expect(deleted.sort()).toEqual([
      'sb-x-auth-token-code-verifier',
      'sb-x-auth-token.0',
      'sb-x-auth-token.1',
    ])
  })

  it('when Auth answers, leaves the cookies to supabase-js', async () => {
    auth.signOut.mockResolvedValue({ error: null })
    await expect(signOut()).rejects.toThrow('REDIRECT /')
    expect(deleted).toEqual([])
  })
})

describe('updatePassword', () => {
  it('sets the password for the account the page showed', async () => {
    expect(await submit()).toEqual({ email: '', done: true })
    expect(auth.updateUser).toHaveBeenCalledWith({ password: PASSWORD })
    expect(auth.refreshSession).not.toHaveBeenCalled()
  })

  it('a converted guest (#18, D6): clears password_pending in the same write, then refreshes the JWT', async () => {
    signedIn({
      sub: 'user-a',
      session_id: 'session-a',
      is_anonymous: false,
      user_metadata: { password_pending: true },
    })
    expect(await submit()).toEqual({ email: '', done: true })
    expect(auth.updateUser).toHaveBeenCalledWith({
      password: PASSWORD,
      data: { password_pending: null },
    })
    // The proxy reads the flag from the JWT: without a refresh it would
    // keep sending them back here until the token expired.
    expect(auth.refreshSession).toHaveBeenCalledOnce()
  })

  it('a converted guest: a failed refresh after saving still counts as done', async () => {
    signedIn({
      sub: 'user-a',
      session_id: 'session-a',
      is_anonymous: false,
      user_metadata: { password_pending: true },
    })
    auth.refreshSession.mockResolvedValue({
      error: { name: 'AuthRetryableFetchError', status: 0 },
    })
    expect(await submit()).toEqual({ email: '', done: true })
  })

  it.each([
    ['another account', { user: 'user-b' }],
    ['another session of the same account', { session: 'session-b' }],
    ['no binding at all (a direct call)', { user: '', session: '' }],
  ])('refuses when the page showed %s', async (_, extra) => {
    // On the code step too: the form ends (and clears), no code field.
    const state = await submit({ ...extra, step: 'reauth', code: '123456' })
    expect(state).toMatchObject({
      ended: true,
      message: expect.stringMatching(/changed since this page opened/),
    })
    expect(state.reauth).toBeUndefined()
    expect(auth.updateUser).not.toHaveBeenCalled()
  })

  it('an outage reading the claims keeps the code step; nothing changes', async () => {
    auth.getClaims.mockResolvedValueOnce({
      data: null,
      error: { name: 'AuthRetryableFetchError', status: 0 },
    })
    const state = await submit({ step: 'reauth', code: '123456' })
    expect(state.reauth).toBe(true)
    expect(state.ended).toBeUndefined()
    expect(state.message).toBeTruthy()
    expect(auth.getUser).not.toHaveBeenCalled()
    expect(auth.updateUser).not.toHaveBeenCalled()
  })

  it('a 408 reading the claims keeps the code step', async () => {
    auth.getClaims.mockResolvedValueOnce({
      data: null,
      error: { name: 'AuthApiError', status: 408 },
    })
    const state = await submit({ step: 'reauth', code: '123456' })
    expect(state.reauth).toBe(true)
    expect(state.ended).toBeUndefined()
  })

  it('an invalid token reading the claims ends the form', async () => {
    auth.getClaims.mockResolvedValueOnce({
      data: null,
      error: { name: 'AuthInvalidJwtError', status: 400 },
    })
    const state = await submit({ step: 'reauth', code: '123456' })
    expect(state.ended).toBe(true)
    expect(auth.updateUser).not.toHaveBeenCalled()
  })

  it('refuses a guest, and nobody', async () => {
    signedIn({ sub: 'user-a', session_id: 'session-a', is_anonymous: true })
    expect((await submit()).message).toMatch(/Sign in with your account/)
    signedIn(null)
    expect((await submit()).message).toMatch(/Sign in with your account/)
    expect(auth.updateUser).not.toHaveBeenCalled()
  })

  it.each([
    ['a network failure', { name: 'AuthRetryableFetchError', status: 0 }],
    ['a server fault', { name: 'AuthApiError', status: 502 }],
    [
      'a rate limit',
      { name: 'AuthApiError', status: 429, code: 'over_request_rate_limit' },
    ],
    ['a request timeout', { name: 'AuthApiError', status: 408 }],
  ])(
    'on the code step, %s checking the session keeps the step',
    async (_, error) => {
      auth.getUser.mockResolvedValueOnce({ data: { user: null }, error })
      const state = await submit({ step: 'reauth', code: '123456' })
      expect(state.reauth).toBe(true)
      expect(state.ended).toBeUndefined()
      expect(state.message).toBeTruthy()
      expect(auth.updateUser).not.toHaveBeenCalled()
    },
  )

  it.each([
    ['no session', { name: 'AuthSessionMissingError', status: 400 }],
    [
      'an expired session',
      { name: 'AuthApiError', status: 403, code: 'session_expired' },
    ],
    [
      'a revoked session',
      { name: 'AuthApiError', status: 403, code: 'session_not_found' },
    ],
    ['a bad token', { name: 'AuthApiError', status: 401, code: 'bad_jwt' }],
  ])('%s ends the form, code step or not', async (_, error) => {
    auth.getUser.mockResolvedValueOnce({ data: { user: null }, error })
    const state = await submit({ step: 'reauth', code: '123456' })
    expect(state.ended).toBe(true)
    expect(state.reauth).toBeUndefined()
  })

  it('another user answering (a replaced session) ends the form', async () => {
    auth.getUser.mockResolvedValueOnce({
      data: { user: { id: 'user-b' } },
      error: null,
    })
    expect(await submit({ step: 'reauth', code: '123456' })).toMatchObject({
      ended: true,
    })
  })

  it('refuses when Auth no longer knows the user', async () => {
    auth.getUser.mockResolvedValue({
      data: { user: null },
      error: { name: 'AuthSessionMissingError', status: 400 },
    })
    expect((await submit()).message).toMatch(/session has ended/)
    expect(auth.updateUser).not.toHaveBeenCalled()
  })

  it('an old session: emails a code, then sends it as the nonce', async () => {
    auth.updateUser.mockResolvedValueOnce({
      error: { code: 'reauthentication_needed', status: 400 },
    })
    const first = await submit()
    expect(first).toMatchObject({
      reauth: true,
      codeSent: true,
      message: /6-digit code/,
    })
    expect(auth.reauthenticate).toHaveBeenCalledTimes(1)

    expect(await submit({ step: 'reauth', code: ' 123456 ' })).toEqual({
      email: '',
      done: true,
    })
    expect(auth.updateUser).toHaveBeenLastCalledWith({
      password: PASSWORD,
      nonce: '123456',
    })
  })

  it('a wrong code stays on the code step with a field error', async () => {
    auth.updateUser.mockResolvedValue({
      error: { code: 'reauthentication_not_valid', status: 400 },
    })
    const state = await submit({ step: 'reauth', code: '000000' })
    expect(state).toMatchObject({ reauth: true, fields: { code: /wrong/ } })
    expect(auth.reauthenticate).not.toHaveBeenCalled()
  })

  it.each([
    ['a password too short', { password: 'short', confirm: 'short' }],
    ['passwords that differ', { confirm: 'different-1' }],
    ['no code', { code: '' }],
  ])('on the code step, %s keeps the code field', async (_, extra) => {
    const state = await submit({ step: 'reauth', code: '123456', ...extra })
    expect(state.reauth).toBe(true)
    expect(state.fields).toBeDefined()
    expect(auth.updateUser).not.toHaveBeenCalled()
  })

  it('on the code step, a weak password or a network error keeps the code field', async () => {
    auth.updateUser.mockResolvedValueOnce({
      error: { code: 'weak_password', status: 422 },
    })
    expect(await submit({ step: 'reauth', code: '123456' })).toMatchObject({
      reauth: true,
      fields: { password: expect.any(String) },
    })
    auth.updateUser.mockRejectedValueOnce(new TypeError('fetch failed'))
    expect(await submit({ step: 'reauth', code: '123456' })).toMatchObject({
      reauth: true,
      message: expect.any(String),
    })
  })

  describe('Send a new code (intent=resend)', () => {
    const resend = (extra: Record<string, string> = {}) =>
      submit({
        intent: 'resend',
        step: 'reauth',
        password: '',
        confirm: '',
        ...extra,
      })

    it('emails a new code for the account shown, passwords not needed', async () => {
      expect(await resend()).toMatchObject({
        reauth: true,
        codeSent: true,
        message: expect.stringMatching(/new code/),
      })
      expect(auth.reauthenticate).toHaveBeenCalledTimes(1)
      expect(auth.updateUser).not.toHaveBeenCalled()
    })

    it('too soon: Auth rate-limits, the code step stays', async () => {
      auth.reauthenticate.mockResolvedValueOnce({
        error: { code: 'over_email_send_rate_limit', status: 429 },
      })
      const state = await resend()
      expect(state).toMatchObject({ reauth: true, message: /Wait a minute/ })
      expect(state.codeSent).toBeUndefined()
    })

    it('another account signed in: no email, the form ends', async () => {
      expect(await resend({ user: 'user-b' })).toMatchObject({ ended: true })
      expect(auth.reauthenticate).not.toHaveBeenCalled()
    })
  })

  it('checks the passwords before anything else', async () => {
    expect((await submit({ confirm: 'different-1' })).fields?.password).toMatch(
      /match/,
    )
    expect(auth.getClaims).not.toHaveBeenCalled()
  })
})

describe('saveGuest (#18): a guest asks to save their demo', () => {
  const guestForm = (extra: Record<string, string> = {}) => {
    const data = new FormData()
    for (const [k, v] of Object.entries({
      email: ' new@example.com ',
      user: 'guest-a',
      ...extra,
    }))
      data.set(k, v)
    return data
  }
  const asGuest = (user: Record<string, unknown> | null, error = null) =>
    auth.getUser.mockResolvedValue({ data: { user }, error })

  beforeEach(() => asGuest({ id: 'guest-a', is_anonymous: true }))

  it('asks Auth for the email change, marking the password as pending in the same write', async () => {
    expect(await saveGuest({ email: '' }, guestForm())).toEqual({
      email: 'new@example.com',
      sent: true,
    })
    expect(auth.updateUser).toHaveBeenCalledWith(
      { email: 'new@example.com', data: { password_pending: true } },
      { emailRedirectTo: 'http://localhost:3000/auth/callback' },
    )
  })

  it('checks the email first', async () => {
    const state = await saveGuest({ email: '' }, guestForm({ email: 'nope' }))
    expect(state.fields?.email).toMatch(/name@example\.com/)
    expect(auth.getUser).not.toHaveBeenCalled()
  })

  it('asks Auth, not the cookie, who is signed in', async () => {
    await saveGuest({ email: '' }, guestForm())
    expect(auth.getUser).toHaveBeenCalled()
    expect(auth.getClaims).not.toHaveBeenCalled()
  })

  it.each([
    [
      'an account',
      { id: 'guest-a', is_anonymous: false },
      /already signed in to an account/,
    ],
    [
      'another guest',
      { id: 'guest-b', is_anonymous: true },
      /changed since this page opened/,
    ],
  ])('refuses when %s is signed in by now', async (_, user, message) => {
    asGuest(user)
    const state = await saveGuest({ email: '' }, guestForm())
    expect(state).toMatchObject({
      ended: true,
      message: expect.stringMatching(message),
    })
    expect(auth.updateUser).not.toHaveBeenCalled()
  })

  it('a session that is gone says so; nothing is asked', async () => {
    auth.getUser.mockResolvedValue({
      data: { user: null },
      error: { name: 'AuthSessionMissingError' },
    })
    const state = await saveGuest({ email: '' }, guestForm())
    expect(state.message).toMatch(/guest session has ended/)
    expect(auth.updateUser).not.toHaveBeenCalled()
  })

  it('an address with an account is refused (D1)', async () => {
    auth.updateUser.mockResolvedValue({
      error: { code: 'email_exists', status: 422 },
    })
    const state = await saveGuest({ email: '' }, guestForm())
    expect(state.fields?.email).toMatch(/already has an account/)
  })

  it('a thrown error is the generic message', async () => {
    auth.updateUser.mockRejectedValue(new Error('boom'))
    const state = await saveGuest({ email: '' }, guestForm())
    expect(state.message).toMatch(/went wrong on our side/)
  })
})

// #133: every email PKCE flow start records the fixed verifier supabase-js
// wrote, so the callback's generic ?code= exchange can tell it from one
// put there by anyone else.
describe('the email flow record (#133)', () => {
  // A throwaway test value, not a real secret.
  const SECRET = 'test-auth-flow-secret-0123456789abcdef'
  const FIXED = 'sb-x-auth-token-code-verifier'
  const VERIFIER = 'base64-ZW1haWw'
  // What supabase-js does when an email flow starts: the verifier goes
  // into the fixed key (and its own slot) before Auth is asked.
  const writesVerifier = (result: unknown) => async () => {
    jar.set(FIXED, VERIFIER)
    jar.set('sb-x-auth-token-flow-f1-code-verifier', VERIFIER)
    return result
  }
  const fields = (extra: Record<string, string>) => {
    const data = new FormData()
    for (const [k, v] of Object.entries(extra)) data.set(k, v)
    return data
  }
  const record = () => sets.find((c) => c.name === 'es-email-flow')

  beforeEach(async () => {
    jar.clear()
    sets.length = 0
    vi.stubEnv('AUTH_FLOW_SECRET', SECRET)
    const ok = writesVerifier({ data: {}, error: null })
    auth.signUp.mockImplementation(ok)
    auth.resetPasswordForEmail.mockImplementation(ok)
    auth.updateUser.mockImplementation(ok)
    auth.getUser.mockResolvedValue({
      data: { user: { id: 'guest-a', is_anonymous: true } },
      error: null,
    })
  })
  afterEach(() => vi.unstubAllEnvs())

  const starts = {
    'sign-up': () =>
      signUp(
        { email: '' },
        fields({
          email: 'new@example.com',
          password: 'a-new-password-1',
          captcha_token: 't',
        }),
      ),
    'a reset request': () =>
      requestReset(
        { email: '' },
        fields({ email: 'new@example.com', captcha_token: 't' }),
      ),
    'a guest’s email save': () =>
      saveGuest(
        { email: '' },
        fields({ email: 'new@example.com', user: 'guest-a' }),
      ),
  }

  it.each(Object.entries(starts))(
    '%s seals a record over the fixed verifier, httpOnly and scoped to the callback',
    async (_n, start) => {
      expect(await start()).toMatchObject({ sent: true })
      const set = record()
      expect(set?.options).toMatchObject({
        httpOnly: true,
        sameSite: 'lax',
        path: '/auth/callback',
        maxAge: EMAIL_FLOW_MAX_AGE,
      })
      const cookies = [...jar].map(([name, value]) => ({ name, value }))
      expect(openEmailFlow(set?.value, cookies, SECRET)).toBe(true)
      // Over this verifier only.
      const swapped = cookies.map((c) =>
        c.name === FIXED ? { ...c, value: 'base64-Z29vZ2xl' } : c,
      )
      expect(openEmailFlow(set?.value, swapped, SECRET)).toBe(false)
    },
  )

  it.each(Object.entries(starts))(
    '%s refused by Auth: no record',
    async (_n, start) => {
      // Even with a verifier still in the jar: an error never seals.
      const refused = writesVerifier({
        data: {},
        error: {
          name: 'AuthApiError',
          status: 500,
          code: 'unexpected_failure',
        },
      })
      auth.signUp.mockImplementation(refused)
      auth.resetPasswordForEmail.mockImplementation(refused)
      auth.updateUser.mockImplementation(refused)
      await start()
      expect(record()).toBeUndefined()
    },
  )

  it('without AUTH_FLOW_SECRET: sent, but no record', async () => {
    vi.stubEnv('AUTH_FLOW_SECRET', '')
    expect(await starts['a reset request']()).toMatchObject({ sent: true })
    expect(record()).toBeUndefined()
  })
})
