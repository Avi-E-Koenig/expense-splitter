// Preferences (#27) as real users through the API: public.profiles, one
// row per user, read through RLS (own row only), written only through
// set_preferences (SECURITY DEFINER, the caller's row). NULL leaves a
// field unchanged; '' clears the default currency; the first save takes
// the column defaults for NULL fields. docs/preferences.md.
import { anonymousUser, permanentUser, rest, type User } from './api'
import { expectError, rpc } from './groups'
import { pool } from './pool'
import { body, nullable, obj, str } from '../body'

const isPrefs = obj({
  default_currency: nullable(str),
  number_format: str,
  theme: str,
  updated_at: str,
})

const set = (
  who: User | null,
  args: {
    p_default_currency?: string | null
    p_number_format?: string | null
    p_theme?: string | null
  },
) =>
  rpc(who, 'set_preferences', {
    p_default_currency: null,
    p_number_format: null,
    p_theme: null,
    ...args,
  })

async function saved(who: User, args: Parameters<typeof set>[1]) {
  return body('saved', await set(who, args), isPrefs)
}

const readOwn = (who: User | null) =>
  rest(who, 'profiles?select=user_id,default_currency,number_format,theme')

describe('preferences', () => {
  it('the first save creates the row, NULL fields taking the defaults', async () => {
    const u = await permanentUser()
    const r = await saved(u, { p_theme: 'dark' })
    expect(r).toEqual({
      default_currency: null,
      number_format: 'auto',
      theme: 'dark',
      updated_at: expect.any(String),
    })
    expect((await readOwn(u)).body).toEqual([
      {
        user_id: u.id,
        default_currency: null,
        number_format: 'auto',
        theme: 'dark',
      },
    ])
  })

  it('each NULL argument leaves its field unchanged', async () => {
    const u = await permanentUser()
    await saved(u, {
      p_default_currency: 'EUR',
      p_number_format: '1.234,56',
      p_theme: 'light',
    })
    expect(await saved(u, { p_theme: 'dark' })).toMatchObject({
      default_currency: 'EUR',
      number_format: '1.234,56',
      theme: 'dark',
    })
    expect(await saved(u, { p_number_format: "1'234.56" })).toMatchObject({
      default_currency: 'EUR',
      number_format: "1'234.56",
      theme: 'dark',
    })
    expect(await saved(u, { p_default_currency: 'JPY' })).toMatchObject({
      default_currency: 'JPY',
      number_format: "1'234.56",
      theme: 'dark',
    })
    expect(await saved(u, {})).toMatchObject({
      default_currency: 'JPY',
      number_format: "1'234.56",
      theme: 'dark',
    })
  })

  it("'' clears the default currency to NULL, and only that field", async () => {
    const u = await permanentUser()
    await saved(u, { p_default_currency: 'GBP', p_theme: 'light' })
    expect(await saved(u, { p_default_currency: '' })).toMatchObject({
      default_currency: null,
      theme: 'light',
    })
  })

  it.each([
    ['UNSUPPORTED_CURRENCY', { p_default_currency: 'XYZ' }],
    ['UNSUPPORTED_CURRENCY', { p_default_currency: 'eur' }],
    ['NUMBER_FORMAT_INVALID', { p_number_format: '' }],
    ['NUMBER_FORMAT_INVALID', { p_number_format: 'en-US' }],
    ['THEME_INVALID', { p_theme: '' }],
    ['THEME_INVALID', { p_theme: 'Dark' }],
  ])('%s for %j, and nothing is stored', async (message, args) => {
    const u = await permanentUser()
    expectError(await set(u, args), '22023', message)
    expect((await readOwn(u)).body).toEqual([])
  })

  it('anon cannot call it at all (no EXECUTE)', async () => {
    const res = await set(null, { p_theme: 'dark' })
    expect(res.status).toBe(401)
    expect(res.body).toMatchObject({
      code: '42501',
      message: 'permission denied for function set_preferences',
    })
  })

  it('NOT_AUTHENTICATED as the authenticated role without a uid', async () => {
    const client = await pool.connect()
    try {
      await client.query('begin')
      await client.query('set local role authenticated')
      await expect(
        client.query(`select public.set_preferences(null, null, 'dark')`),
      ).rejects.toMatchObject({ code: '42501', message: 'NOT_AUTHENTICATED' })
    } finally {
      await client.query('rollback')
      client.release()
    }
  })

  it('updated_at advances on each save', async () => {
    const u = await permanentUser()
    const first = await saved(u, { p_theme: 'dark' })
    await new Promise((r) => setTimeout(r, 20))
    const second = await saved(u, { p_theme: 'light' })
    expect(new Date(second.updated_at).getTime()).toBeGreaterThan(
      new Date(first.updated_at).getTime(),
    )
  })

  it('a guest saves and reads their own row', async () => {
    const guest = await anonymousUser()
    await saved(guest, { p_default_currency: 'CAD' })
    expect((await readOwn(guest)).body).toEqual([
      {
        user_id: guest.id,
        default_currency: 'CAD',
        number_format: 'auto',
        theme: 'system',
      },
    ])
  })

  describe('RLS and grants', () => {
    let alice: User
    let bob: User

    beforeAll(async () => {
      ;[alice, bob] = await Promise.all([permanentUser(), permanentUser()])
      await saved(alice, { p_theme: 'dark' })
      await saved(bob, { p_theme: 'light' })
    })

    it('a user reads only their own row; anon reads nothing', async () => {
      const mine = (await readOwn(alice)).body as { user_id: string }[]
      expect(mine.map((r) => r.user_id)).toEqual([alice.id])
      const anon = await readOwn(null)
      expect(anon.status).toBe(401)
      expect(anon.body).toMatchObject({
        code: '42501',
        message: 'permission denied for table profiles',
      })
    })

    it('authenticated cannot insert, update or delete profiles directly', async () => {
      // A fresh user with no row: a refusal can't be a duplicate key.
      const fresh = await permanentUser()
      const denied = (res: { status: number; body: unknown }) => {
        expect(res.status).toBe(403)
        expect(res.body).toMatchObject({
          code: '42501',
          message: 'permission denied for table profiles',
        })
      }
      denied(
        await rest(fresh, 'profiles', {
          method: 'POST',
          body: { user_id: fresh.id, theme: 'light' },
        }),
      )
      expect(
        (
          await pool.query(`select 1 from public.profiles where user_id = $1`, [
            fresh.id,
          ])
        ).rowCount,
      ).toBe(0)
      denied(
        await rest(alice, `profiles?user_id=eq.${alice.id}`, {
          method: 'PATCH',
          body: { theme: 'light' },
        }),
      )
      denied(
        await rest(alice, `profiles?user_id=eq.${bob.id}`, {
          method: 'DELETE',
        }),
      )
      const { rows } = await pool.query<{ user_id: string; theme: string }>(
        `select user_id, theme from public.profiles where user_id = any ($1)`,
        [[alice.id, bob.id]],
      )
      expect(Object.fromEntries(rows.map((r) => [r.user_id, r.theme]))).toEqual(
        { [alice.id]: 'dark', [bob.id]: 'light' },
      )
    })

    it("set_preferences only ever touches the caller's row", async () => {
      await saved(alice, { p_theme: 'system' })
      const { rows } = await pool.query<{ theme: string }>(
        `select theme from public.profiles where user_id = $1`,
        [bob.id],
      )
      expect(rows[0]!.theme).toBe('light')
    })
  })

  it('deleting the user deletes the row', async () => {
    const u = await permanentUser()
    await saved(u, { p_theme: 'dark' })
    await pool.query(`delete from auth.users where id = $1`, [u.id])
    const { rowCount } = await pool.query(
      `select 1 from public.profiles where user_id = $1`,
      [u.id],
    )
    expect(rowCount).toBe(0)
  })
})
