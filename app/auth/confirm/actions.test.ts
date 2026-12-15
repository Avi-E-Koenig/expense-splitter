// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest'

const verifyOtp = vi.fn()
const getClaims = vi.fn()
vi.mock('@/lib/supabase/server', () => ({
  createActionClient: async () => ({ auth: { verifyOtp, getClaims } }),
}))
// redirect() throws in Next; the thrown URL is what the test reads.
vi.mock('next/navigation', () => ({
  redirect: (url: string) => {
    throw new Error(`REDIRECT ${url}`)
  },
}))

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
  signedInAs(null)
})

describe('confirmEmailLink', () => {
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
})
