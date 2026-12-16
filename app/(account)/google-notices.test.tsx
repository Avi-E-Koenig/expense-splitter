import { render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// The rendered /sign-in and /sign-up bodies after a Google round trip that
// came back with ?google=<outcome> (#18 part B): the notice says what
// happened and takes focus on arrival.
let googleLive = true
vi.mock('@/lib/features', async (original) => ({
  ...(await original<typeof import('@/lib/features')>()),
  get GOOGLE_SIGN_IN_LIVE() {
    return googleLive
  },
}))
let claims: Record<string, unknown> | null = null
vi.mock('@/lib/auth/session', () => ({ currentClaims: async () => claims }))
vi.mock('@/lib/auth/last-group', () => ({ lastGroupPath: async () => '/' }))
vi.mock('next/server', () => ({ connection: async () => {} }))
vi.mock('next/navigation', () => ({
  redirect: (url: string) => {
    throw new Error(`REDIRECT ${url}`)
  },
}))
vi.mock('@/app/(account)/google-actions', () => ({
  continueWithGoogle: vi.fn(),
  saveGuestWithGoogle: vi.fn(),
}))
// The email forms are tested on their own (Turnstile, actions).
vi.mock('@/components/auth/sign-in-form', () => ({ SignInForm: () => null }))
vi.mock('@/components/auth/sign-up-form', () => ({ SignUpForm: () => null }))
vi.mock('@/components/auth/save-guest-form', () => ({
  SaveGuestForm: () => null,
}))

const { SignInContent } = await import('./sign-in/sign-in-content')
const { SignUpContent } = await import('./sign-up/sign-up-content')

const GUEST = { sub: 'guest-1', is_anonymous: true }
const query = (google: string) =>
  ({ searchParams: Promise.resolve({ google }) }) as never

beforeEach(() => {
  googleLive = true
  claims = null
  // Where Google can run (googleSignInAvailable): Vercel production with
  // the secret. A throwaway test value, not a real secret.
  vi.stubEnv('VERCEL', '1')
  vi.stubEnv('VERCEL_ENV', 'production')
  vi.stubEnv('AUTH_FLOW_SECRET', 'test-auth-flow-secret-0123456789abcdef')
})
afterEach(() => {
  googleLive = true
  vi.unstubAllEnvs()
})

describe('a guest back on /sign-up', () => {
  it.each([
    ['failed', /Saving with Google didn’t finish\. Nothing changed/],
    ['taken', /That Google account already has an account here/],
    ['email', /email already has an account here.*never merged/],
  ])('?google=%s: the notice says so and has focus', async (outcome, text) => {
    claims = GUEST
    render(await SignUpContent(query(outcome)))
    const notice = screen.getByText(text)
    expect(notice).toHaveAttribute('tabindex', '-1')
    expect(notice).toHaveFocus()
    expect(
      screen.getByRole('button', { name: 'Save with Google' }),
    ).toBeInTheDocument()
  })
})

describe('signed out', () => {
  it('a cancelled sign-in on /sign-in: the notice has focus', async () => {
    render(await SignInContent(query('failed')))
    const notice = screen.getByText(/Google sign-in didn’t finish/)
    expect(notice).toHaveFocus()
  })

  it.each(['taken', 'email'])(
    '?google=%s on /sign-up: a notice with focus, never naming the account',
    async (outcome) => {
      render(await SignUpContent(query(outcome)))
      const notice = screen.getByText(/Google sign-in didn’t finish/)
      expect(notice).toHaveFocus()
      expect(notice).not.toHaveTextContent(/already has an account/)
    },
  )
})

// Round 2, item 4: the link's exchange passed (Auth converted the account)
// but the session couldn't be confirmed: never "nothing changed".
describe('?google=unfinished on /sign-in', () => {
  it.each([
    ['still holding the guest session', GUEST],
    ['signed out', null],
  ])('%s: says the save may have worked, with focus', async (_n, who) => {
    claims = who
    render(await SignInContent(query('unfinished')))
    const notice = screen.getByText(/may have worked/)
    expect(notice).toHaveTextContent(/Sign in with Google/)
    expect(notice).not.toHaveTextContent(/Nothing changed/)
    expect(notice).toHaveFocus()
    expect(
      screen.getByRole('button', { name: 'Continue with Google' }),
    ).toBeInTheDocument()
  })
})

// Review round 3: a preview can't hold AUTH_FLOW_SECRET, so with the flag
// on it still shows no Google button and no Google notice.
it('with the flag on in a preview, no notice and no button', async () => {
  vi.stubEnv('VERCEL_ENV', 'preview')
  vi.stubEnv('AUTH_FLOW_SECRET', '')
  claims = GUEST
  const { unmount } = render(await SignUpContent(query('failed')))
  expect(screen.queryByRole('button', { name: /google/i })).toBeNull()
  expect(screen.queryByText(/Saving with Google/)).toBeNull()
  unmount()
  claims = null
  render(await SignInContent(query('unfinished')))
  expect(screen.queryByRole('button', { name: /google/i })).toBeNull()
  expect(screen.queryByText(/may have worked/)).toBeNull()
})

it('with the flag off, no notice and no button', async () => {
  googleLive = false
  claims = GUEST
  render(await SignUpContent(query('taken')))
  expect(screen.queryByText(/already has an account here/)).toBeNull()
  expect(screen.queryByRole('button', { name: /google/i })).toBeNull()
})

it('an unknown outcome shows nothing and takes no focus', async () => {
  render(await SignInContent(query('ok')))
  expect(screen.queryByText(/Google sign-in/)).toBeNull()
  expect(document.body).toHaveFocus()
})
