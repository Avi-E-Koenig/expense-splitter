// @vitest-environment node
import { savePreferencesAction } from './actions'

const supabase = vi.hoisted(() => ({
  auth: { getClaims: vi.fn() },
  rpc: vi.fn(),
}))
vi.mock('@/lib/supabase/server', () => ({
  createActionClient: async () => supabase,
}))
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))

const args = {
  p_default_currency: null,
  p_number_format: null,
  p_theme: 'dark' as const,
}
const row = {
  default_currency: null,
  number_format: 'auto',
  theme: 'dark',
  updated_at: '2026-12-16T00:00:00Z',
}

beforeEach(() => {
  supabase.auth.getClaims.mockReset()
  supabase.rpc.mockReset()
})

describe('savePreferencesAction', () => {
  it("saves as the page's account", async () => {
    supabase.auth.getClaims.mockResolvedValue({
      data: { claims: { sub: 'u1' } },
      error: null,
    })
    supabase.rpc.mockResolvedValue({ data: row, error: null, status: 200 })
    expect(await savePreferencesAction('u1', args)).toMatchObject({
      status: 'saved',
    })
    expect(supabase.rpc).toHaveBeenCalledWith('set_preferences', args)
  })

  it('refuses when the session is now another account, without writing', async () => {
    supabase.auth.getClaims.mockResolvedValue({
      data: { claims: { sub: 'u2' } },
      error: null,
    })
    expect(await savePreferencesAction('u1', args)).toMatchObject({
      status: 'rejected',
      code: 'SESSION_CHANGED',
    })
    expect(supabase.rpc).not.toHaveBeenCalled()
  })

  it('signed out: refused; bad arguments: refused before any call', async () => {
    supabase.auth.getClaims.mockResolvedValue({ data: null, error: null })
    expect(await savePreferencesAction('u1', args)).toMatchObject({
      code: 'NOT_AUTHENTICATED',
    })
    expect(
      await savePreferencesAction(1 as unknown as string, args),
    ).toMatchObject({ code: 'BAD_REQUEST' })
    expect(supabase.rpc).not.toHaveBeenCalled()
  })

  it("a bad value is refused with its field's code, before any call", async () => {
    const bad = { ...args, p_theme: 'neon' } as unknown as typeof args
    expect(await savePreferencesAction('u1', bad)).toMatchObject({
      status: 'rejected',
      code: 'THEME_INVALID',
    })
    expect(supabase.rpc).not.toHaveBeenCalled()
    expect(supabase.auth.getClaims).not.toHaveBeenCalled()
  })

  it('a throw is unknown, never an exception', async () => {
    supabase.auth.getClaims.mockRejectedValue(new Error('down'))
    expect(await savePreferencesAction('u1', args)).toEqual({
      status: 'unknown',
    })
  })
})
