// RLS and grants, tried as real users through the API (GoTrue sessions,
// PostgREST queries): two seeded guests, a permanent user with no groups,
// and a caller with no session at all.
import {
  anonymousUser,
  permanentUser,
  rest,
  rows,
  seedGuest,
  signUpAnonymously,
  type SeededGroup,
  type User,
} from './api'
import { pool } from './pool'
import { nullable, obj, recordOf, str } from '../body'

const TABLES = [
  'groups',
  'members',
  'categories',
  'expenses',
  'expense_splits',
  'settlements',
] as const
// Readable columns that carry the group (groups: its own id).
const GROUP_COLUMN: Record<(typeof TABLES)[number], string> = {
  groups: 'id',
  members: 'group_id',
  categories: 'group_id',
  expenses: 'group_id',
  expense_splits: 'group_id',
  settlements: 'group_id',
}

function denied(res: { status: number; body: unknown }) {
  // PostgREST: 401 for the anon role, 403 for authenticated; the
  // Postgres error is permission denied (42501) either way.
  expect([401, 403]).toContain(res.status)
  expect((res.body as { code?: string }).code).toBe('42501')
}

describe('RLS as real users', () => {
  let alice: User
  let bob: User
  let perm: User
  let aliceGroups: string[]
  let bobGroups: string[]

  beforeAll(async () => {
    ;[alice, bob, perm] = await Promise.all([
      anonymousUser(),
      anonymousUser(),
      permanentUser(),
    ])
    const [a, b] = await Promise.all([seedGuest(alice), seedGuest(bob)])
    aliceGroups = (a.body as SeededGroup[]).map((g) => g.group_id)
    bobGroups = (b.body as SeededGroup[]).map((g) => g.group_id)
    expect(aliceGroups).toHaveLength(5)
    expect(bobGroups).toHaveLength(5)
    // Real data in the private and group-owned corners: custom categories
    // in both users' groups, and emails on members (seeding leaves them
    // NULL), so a leak would show up as rows, not as an empty result.
    await pool.query(
      `insert into public.categories (group_id, name, icon)
       values ($1, 'Alice only', 'lock'), ($2, 'Bob only', 'lock')`,
      [aliceGroups[0], bobGroups[0]],
    )
    await pool.query(
      `update public.members set email = 'private-' || sort_order || '@example.test'
        where group_id = any ($1::uuid[])`,
      [[...aliceGroups, ...bobGroups]],
    )
  })

  it.each(TABLES)('%s: a guest reads only their own groups', async (table) => {
    const col = GROUP_COLUMN[table]
    const got = await rows(
      alice,
      `${table}?select=${col}`,
      recordOf(nullable(str)),
    )
    expect(got.length).toBeGreaterThan(0)
    for (const r of got) {
      // Predefined categories (no group) are shared by everyone.
      if (table === 'categories' && r[col] === null) continue
      expect(aliceGroups).toContain(r[col])
    }
  })

  it.each(TABLES)(
    "%s: another user's group can't be read even by id",
    async (table) => {
      const col = GROUP_COLUMN[table]
      const filter = `${col}=in.(${bobGroups.join(',')})`
      expect(await rows(alice, `${table}?select=${col}&${filter}`)).toEqual([])
      expect(await rows(perm, `${table}?select=${col}&${filter}`)).toEqual([])
    },
  )

  it('group_balances: own groups only', async () => {
    const mine = await rows(
      alice,
      'group_balances?select=group_id',
      obj({ group_id: str }),
    )
    expect(new Set(mine.map((r) => r.group_id))).toEqual(new Set(aliceGroups))
    expect(
      await rows(alice, `group_balances?group_id=in.(${bobGroups.join(',')})`),
    ).toEqual([])
  })

  it('a permanent user with no groups sees none, but sees the predefined categories', async () => {
    expect(await rows(perm, 'groups')).toEqual([])
    expect(await rows(perm, 'group_balances')).toEqual([])
    const cats = await rows(
      perm,
      'categories?select=group_id',
      obj({ group_id: nullable(str) }),
    )
    expect(cats).toHaveLength(9)
    expect(cats.every((c) => c.group_id === null)).toBe(true)
  })

  it("custom categories: your groups' are visible, another user's are not", async () => {
    const names = (
      await rows(alice, 'categories?select=name', obj({ name: str }))
    ).map((c) => c.name)
    expect(names).toContain('Alice only')
    expect(names).not.toContain('Bob only')
    expect(names).toHaveLength(10)
  })

  it('a permanent user linked to a group reads it, and only it, until removed', async () => {
    const member = await permanentUser()
    const group = aliceGroups[0]
    await pool.query(
      `insert into public.members (group_id, user_id, display_name, avatar_color, sort_order)
       values ($1, $2, 'Linked', '#123456', 50)`,
      [group, member.id],
    )
    expect(
      (await rows(member, 'groups?select=id', obj({ id: str }))).map(
        (g) => g.id,
      ),
    ).toEqual([group])
    expect(
      (await rows(member, `expenses?group_id=eq.${group}`)).length,
    ).toBeGreaterThan(0)
    denied(await rest(member, `members?select=email&group_id=eq.${group}`))

    await pool.query(
      `update public.members set removed_at = now()
        where group_id = $1 and user_id = $2`,
      [group, member.id],
    )
    for (const table of TABLES) {
      const col = GROUP_COLUMN[table]
      expect(
        await rows(member, `${table}?select=${col}&${col}=eq.${group}`),
      ).toEqual([])
    }
    expect(await rows(member, `group_balances?group_id=eq.${group}`)).toEqual(
      [],
    )
  })

  it('members.email is not readable, not even in your own group', async () => {
    denied(await rest(alice, 'members?select=email'))
    denied(await rest(alice, 'members?select=*'))
  })

  it('guest_seeds is not readable', async () => {
    denied(await rest(alice, 'guest_seeds'))
  })

  it.each([...TABLES, 'guest_seeds'])(
    '%s: direct writes are denied, even to your own rows',
    async (table) => {
      // A real column and the caller's own row, so the only reason left
      // to refuse is the missing privilege.
      const [column, value] =
        table === 'groups'
          ? ['id', aliceGroups[0]]
          : table === 'guest_seeds'
            ? ['user_id', alice.id]
            : ['group_id', aliceGroups[0]]
      const where = `${column}=eq.${value}`
      denied(
        await rest(alice, table, { method: 'POST', body: { [column]: value } }),
      )
      denied(
        await rest(alice, `${table}?${where}`, {
          method: 'PATCH',
          body: { [column]: value },
        }),
      )
      denied(await rest(alice, `${table}?${where}`, { method: 'DELETE' }))
    },
  )

  it('group_balances is read-only: no write privilege, and not updatable', async () => {
    const { rows: r } = await pool.query(
      `select bool_or(has_table_privilege(role, 'public.group_balances', priv)) as any
         from unnest(array['anon', 'authenticated']) role,
              unnest(array['INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) priv`,
    )
    expect(r[0].any).toBe(false)
    const res = await rest(alice, 'group_balances', {
      method: 'POST',
      body: { group_id: aliceGroups[0] },
    })
    expect(res.status).toBeGreaterThanOrEqual(400)
  })

  it('the rows are untouched after the write attempts', async () => {
    const { rows: r } = await pool.query(
      `select count(*)::int as n from public.groups where owner_id = $1`,
      [alice.id],
    )
    expect(r[0].n).toBe(5)
  })

  it('no session (anon role): every table and the seed are denied', async () => {
    for (const table of [...TABLES, 'group_balances', 'guest_seeds']) {
      denied(await rest(null, table))
    }
    denied(await seedGuest(null))
  })

  it('a permanent user cannot seed: the guest seed never touches a real account', async () => {
    const res = await seedGuest(perm)
    expect(res.status).toBe(403)
    expect(res.body).toMatchObject({ code: '42501', message: 'NOT_ANONYMOUS' })
    const { rows: r } = await pool.query(
      `select (select count(*) from public.groups where owner_id = $1)::int as groups,
              (select count(*) from public.guest_seeds where user_id = $1)::int as marks`,
      [perm.id],
    )
    expect(r[0]).toEqual({ groups: 0, marks: 0 })
  })

  it('is_group_member answers for the caller only', async () => {
    const ask = (user: User, group: string) =>
      rest(user, 'rpc/is_group_member', {
        method: 'POST',
        body: { target_group: group },
      })
    expect((await ask(alice, aliceGroups[0])).body).toBe(true)
    expect((await ask(alice, bobGroups[0])).body).toBe(false)
  })

  it('a removed member loses access to the group', async () => {
    const guest = await anonymousUser()
    const seeded = (await seedGuest(guest)).body as SeededGroup[]
    const group = seeded[0].group_id
    await pool.query(
      `update public.members set removed_at = now()
        where group_id = $1 and user_id = $2`,
      [group, guest.id],
    )
    expect(await rows(guest, `groups?id=eq.${group}`)).toEqual([])
    expect(await rows(guest, `expenses?group_id=eq.${group}`)).toEqual([])
    expect(await rows(guest, 'groups')).toHaveLength(4)
  })

  it('anonymous sign-in without a CAPTCHA token is rejected', async () => {
    const res = await signUpAnonymously(false)
    expect(res.status).toBe(400)
    expect(res.body).toMatchObject({ error_code: 'captcha_failed' })
  })
})
