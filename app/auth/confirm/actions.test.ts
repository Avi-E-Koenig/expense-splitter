// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest'

const verifyOtp = vi.fn()
const getClaims = vi.fn()
const setSession = vi.fn()
// The detached client: verifies without writing cookies.
const detachedVerify = vi.fn()
const revoke = vi.fn()
vi.mock('@/lib/supabase/server', () => ({
  createActionClient: async () => ({
    auth: { verifyOtp, getClaims, setSession },
  }),
  createDetachedClient: () => ({
    auth: { verifyOtp: detachedVerify, admin: { signOut: revoke } },
  }),
}))
// redirect() throws in Next; the thrown URL is what the test reads.
vi.mock('next/navigation', () => ({
  redirect: (url: string) => {
    throw new Error(`REDIRECT ${url}`)
  },
}))

const groupsHome = vi.fn()
vi.mock('@/lib/auth/last-group', () => ({ groupsHome: () => groupsHome() }))

const { confirmEmailLink } = await import('./actions')

const HASH = 'pkce_' + 'a1'.repeat(28)

function form(fields: [string, string][]) {
  const data = new FormData()
  for (const [k, v] of fields) data.append(k, v)
  return data
}
const valid = (seen = 'none'): [string, string][] => [
  ['token_hash', HASH],
  ['type', 'signup'],
  ['next', '/groups/x'],
  ['seen', seen],
]
const redirectOf = async (data: FormData) =>
  (await confirmEmailLink(data).catch((e: Error) => e.message)) as string

const signedInAs = (sub: string | null) =>
  getClaims.mockResolvedValue({
    data: sub ? { claims: { sub } } : null,
    error: null,
  })

beforeEach(() => {
  verifyOtp.mockReset().mockResolvedValue({ error: null })
  setSession.mockReset().mockResolvedValue({ error: null })
  detachedVerify.mockReset()
  revoke.mockReset().mockResolvedValue({ error: null })
  signedInAs(null)
})

describe('confirmEmailLink', () => {
  it('a link with no next ("/") lands on the account\'s home (#130)', async () => {
    // An action's redirect skips the proxy, so "/" would show the landing.
    groupsHome.mockResolvedValue('/groups/new')
    const fields = valid().map(([k, v]): [string, string] =>
      k === 'next' ? [k, '/'] : [k, v],
    )
    expect(await redirectOf(form(fields))).toBe('REDIRECT /groups/new')
  })

  it('verifies the token and goes to next', async () => {
    expect(await redirectOf(form(valid()))).toBe('REDIRECT /groups/x')
    expect(verifyOtp).toHaveBeenCalledWith({
      token_hash: HASH,
      type: 'signup',
    })
  })

  it('a reset always lands on /update-password', async () => {
    const fields = valid().map(([k, v]): [string, string] =>
      k === 'type' ? [k, 'recovery'] : [k, v],
    )
    expect(await redirectOf(form(fields))).toBe('REDIRECT /update-password')
  })

  it.each(['token_hash', 'type', 'next', 'seen'])(
    'a repeated %s is rejected before anything is verified',
    async (name) => {
      const fields = valid()
      fields.push([name, fields.find(([k]) => k === name)![1]])
      expect(await redirectOf(form(fields))).toBe(
        'REDIRECT /sign-in?error=link',
      )
      expect(verifyOtp).not.toHaveBeenCalled()
    },
  )

  it('a missing "seen" is rejected', async () => {
    const fields = valid().filter(([k]) => k !== 'seen')
    expect(await redirectOf(form(fields))).toBe('REDIRECT /sign-in?error=link')
    expect(verifyOtp).not.toHaveBeenCalled()
  })

  it.each([
    ['none', 'user-a'],
    ['user-a', 'user-b'],
    ['user-a', null],
  ])(
    'the account changed since the page rendered (%s → %s): back to confirm',
    async (seen, now) => {
      signedInAs(now)
      const to = await redirectOf(form(valid(seen)))
      expect(to).toMatch(/^REDIRECT \/auth\/confirm\?/)
      const query = new URL(to.slice('REDIRECT '.length), 'https://x')
        .searchParams
      expect(Object.fromEntries(query)).toEqual({
        token_hash: HASH,
        type: 'signup',
        next: '/groups/x',
        changed: '1',
      })
      expect(verifyOtp).not.toHaveBeenCalled()
    },
  )

  it('the same account as at render: verified', async () => {
    signedInAs('user-a')
    expect(await redirectOf(form(valid('user-a')))).toBe('REDIRECT /groups/x')
  })

  it('a failed verification goes to /sign-in?error=link', async () => {
    verifyOtp.mockResolvedValue({ error: { code: 'otp_expired' } })
    expect(await redirectOf(form(valid()))).toBe('REDIRECT /sign-in?error=link')
  })

  it.each([
    ['an empty repeat', ['token_hash', '']],
    ['a file', ['token_hash', new Blob(['x'])]],
    ['an empty repeated seen', ['seen', '']],
  ])(
    '%s of a field is rejected before anything is verified',
    async (_, [name, value]) => {
      const data = form(valid())
      data.append(name as string, value as string | Blob)
      expect(await redirectOf(data)).toBe('REDIRECT /sign-in?error=link')
      expect(verifyOtp).not.toHaveBeenCalled()
    },
  )

  it.each([
    ['a network failure', { name: 'AuthRetryableFetchError', status: 0 }],
    ['an Auth server fault', { name: 'AuthApiError', status: 503 }],
  ])(
    '%s reading the session: back to the page to try again; nothing is verified',
    async (_, error) => {
      // A guest's cookies are there, but Auth can't say whose: "seen" was
      // "none" because the page couldn't tell either.
      getClaims.mockResolvedValue({ data: null, error })
      for (const type of ['signup', 'email_change']) {
        const fields = valid().map(([k, v]): [string, string] =>
          k === 'type' ? [k, type] : [k, v],
        )
        const to = await redirectOf(form(fields))
        expect(to).toMatch(/^REDIRECT \/auth\/confirm\?/)
        expect(
          new URL(to.slice(9), 'https://x').searchParams.get('unchecked'),
        ).toBe('1')
      }
      expect(verifyOtp).not.toHaveBeenCalled()
      expect(detachedVerify).not.toHaveBeenCalled()
      expect(setSession).not.toHaveBeenCalled()
    },
  )

  it('an invalid session (not an outage) reads as nobody, as before', async () => {
    getClaims.mockResolvedValue({
      data: null,
      error: { name: 'AuthInvalidJwtError', status: 400 },
    })
    expect(await redirectOf(form(valid()))).toBe('REDIRECT /groups/x')
  })

  describe('a guest saving their demo (#18): an email_change link', () => {
    const change = (): [string, string][] =>
      valid('guest-a').map(([k, v]): [string, string] =>
        k === 'type' ? [k, 'email_change'] : [k, v],
      )
    const session = { access_token: 'at-new', refresh_token: 'rt-new' }
    const verifiedAs = (user: Record<string, unknown> | null, error = null) =>
      detachedVerify.mockResolvedValue({
        data: { user, session: user ? session : null },
        error,
      })
    beforeEach(() =>
      getClaims.mockResolvedValue({
        data: { claims: { sub: 'guest-a', is_anonymous: true } },
        error: null,
      }),
    )

    it('verifies on a detached client, then commits the same user’s session', async () => {
      verifiedAs({ id: 'guest-a', is_anonymous: false })
      expect(await redirectOf(form(change()))).toBe(
        'REDIRECT /update-password?welcome=1',
      )
      expect(detachedVerify).toHaveBeenCalledWith({
        token_hash: HASH,
        type: 'email_change',
      })
      // Never on the cookie-writing client: only the checked session is.
      expect(verifyOtp).not.toHaveBeenCalled()
      expect(setSession).toHaveBeenCalledWith(session)
    })

    it.each([
      ['another user', { id: 'user-b', is_anonymous: false }],
      ['the same user, still anonymous', { id: 'guest-a', is_anonymous: true }],
      ['the same user, with no anonymous flag', { id: 'guest-a' }],
    ])(
      '%s: that session is revoked and never written; the guest keeps theirs',
      async (_, user) => {
        verifiedAs(user)
        expect(await redirectOf(form(change()))).toBe(
          'REDIRECT /sign-in?error=link',
        )
        expect(setSession).not.toHaveBeenCalled()
        expect(revoke).toHaveBeenCalledWith('at-new', 'local')
      },
    )

    it.each([
      ['a network failure', { name: 'AuthRetryableFetchError', status: 0 }],
      ['an expired link', { code: 'otp_expired', status: 403 }],
    ])(
      '%s verifying: nothing is saved here; the guest keeps their session',
      async (_, error) => {
        detachedVerify.mockResolvedValue({
          data: { user: null, session: null },
          error,
        })
        expect(await redirectOf(form(change()))).toBe(
          'REDIRECT /sign-in?error=link',
        )
        expect(setSession).not.toHaveBeenCalled()
      },
    )

    it('verified but the session can’t be written (Auth unreachable): not reported as saved', async () => {
      verifiedAs({ id: 'guest-a', is_anonymous: false })
      setSession.mockResolvedValue({
        error: { name: 'AuthRetryableFetchError', status: 0 },
      })
      expect(await redirectOf(form(change()))).toBe(
        'REDIRECT /sign-in?error=unfinished',
      )
    })

    it('an account changing its email is not a conversion', async () => {
      getClaims.mockResolvedValue({
        data: { claims: { sub: 'user-a', is_anonymous: false } },
        error: null,
      })
      const fields = change().map(([k, v]): [string, string] =>
        k === 'seen' ? [k, 'user-a'] : [k, v],
      )
      expect(await redirectOf(form(fields))).toBe('REDIRECT /groups/x')
      expect(verifyOtp).toHaveBeenCalled()
      expect(detachedVerify).not.toHaveBeenCalled()
    })
  })
})
