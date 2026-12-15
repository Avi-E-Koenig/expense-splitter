// Groups and members by name (#16) as real users through the API:
// create / update / delete a group, add / rename / remove / restore a
// member. Owner-only management, the limits under concurrency (20 owned
// groups, seed_guest included; 20 members), removal only at a zero
// balance, restore by name (unlinked) or by id (linked), the currency
// lock, idempotency, and create/delete receipts that outlive the group.
import { randomUUID } from 'node:crypto'
import { anonymousUser, permanentUser, seedGuest, type User } from './api'
import {
  addMember,
  createArgs,
  expectError,
  memberRow,
  newGroup,
  revision,
  rpc,
  type CreateResult,
  type MemberResult,
} from './groups'
import {
  otherCategory,
  recordSettlement,
  saveExpense,
  snapshot,
  userTransaction,
  waitsOnLock,
} from './ledger'
import { pool } from './pool'

const today = () => new Date().toISOString().slice(0, 10)

async function ownedCount(user: User): Promise<number> {
  const { rows } = await pool.query<{ n: number }>(
    `select count(*)::int as n from public.groups where owner_id = $1`,
    [user.id],
  )
  return rows[0]!.n
}

/** Give `user` empty groups (as the DB owner) until they own `n`. */
async function fillOwned(user: User, n: number) {
  await pool.query(
    `insert into public.groups (name, default_currency, owner_id)
     select 'filler', 'USD', $1
       from generate_series(1, $2::int - (select count(*) from public.groups
                                           where owner_id = $1))`,
    [user.id, n],
  )
}

/** Fill a group (as the DB owner) with unlinked members until it has `n` rows. */
async function fillMembers(groupId: string, n: number) {
  await pool.query(
    `insert into public.members (group_id, display_name, avatar_color, sort_order)
     select $1, 'Filler ' || i, '#123456',
            (select coalesce(max(sort_order), 0) from public.members
              where group_id = $1) + i
       from generate_series(1, $2::int - (select count(*) from public.members
                                           where group_id = $1)) i`,
    [groupId, n],
  )
}

/** An expense of 100.00 paid by `payer`, split equally among `among`. */
async function expense(
  user: User,
  groupId: string,
  payer: string,
  among: string[],
) {
  const res = await saveExpense(user, {
    p_group_id: groupId,
    p_request_id: randomUUID(),
    p_amount_minor: '10000',
    p_currency: 'USD',
    p_payer_member_id: payer,
    p_participant_ids: among,
    p_occurred_on: today(),
    p_category_id: await otherCategory(),
    p_description: 'Dinner',
  })
  expect(res.status).toBe(200)
}

/**
 * Two calls as `user` made to overlap deterministically: A runs and holds
 * its transaction, B starts and Postgres shows it waiting on an advisory
 * lock (pg_locks), A commits, B must then fail with `refusal`. Both end
 * whatever fails, A first (B's rollback queues behind its blocked call).
 */
async function lockRace(
  user: User,
  a: [string, unknown[]],
  b: [string, unknown[]],
  refusal: string,
  locktype = 'advisory',
) {
  const ta = await userTransaction(user)
  let aOpen = true
  let tb: Awaited<ReturnType<typeof userTransaction>> | undefined
  try {
    tb = await userTransaction(user)
    await ta.query(a[0], a[1])
    const second = tb.query(b[0], b[1])
    second.catch(() => {})
    expect(await waitsOnLock(tb.pid, locktype)).toBe(true)
    aOpen = false
    await ta.done('commit')
    await expect(second).rejects.toThrow(refusal)
  } finally {
    try {
      if (aOpen) await ta.done('rollback')
    } finally {
      await tb?.done('rollback')
    }
  }
}

const CREATE_SQL = `select public.create_group($1, 'Race', null, 'USD', 'Me', '#000000')`
const ADD_SQL = `select public.add_member($1, $2, $3, '#000000')`

describe('group and member writes', () => {
  let owner: User
  let guest: User
  let stranger: User

  beforeAll(async () => {
    ;[owner, guest, stranger] = await Promise.all([
      permanentUser(),
      anonymousUser(),
      permanentUser(),
    ])
  })

  describe('create_group', () => {
    it('creates the group and the caller as its owner member', async () => {
      const args = createArgs({
        p_name: '  Ski trip  ',
        p_description: '   ',
        p_owner_name: ' Avi ',
        p_avatar_color: '#6366f1',
      })
      const res = await rpc(owner, 'create_group', args)
      expect(res.status).toBe(200)
      const r = res.body as CreateResult
      expect(r).toEqual({
        group_id: expect.any(String),
        member_id: expect.any(String),
        replayed: false,
        ledger_revision: '0',
      })
      const { rows } = await pool.query(
        `select g.name, g.description, g.default_currency, g.owner_id,
                m.display_name, m.avatar_color, m.user_id, m.sort_order
           from public.groups g join public.members m on m.group_id = g.id
          where g.id = $1`,
        [r.group_id],
      )
      expect(rows).toEqual([
        {
          name: 'Ski trip',
          description: null,
          default_currency: 'USD',
          owner_id: owner.id,
          display_name: 'Avi',
          avatar_color: '#6366F1',
          user_id: owner.id,
          sort_order: 0,
        },
      ])
      // The owner reads it through RLS like any member.
      expect((await snapshot(owner, r.group_id)).body).not.toBeNull()
    })

    it('guests can create groups too', async () => {
      const r = await newGroup(guest)
      expect((await memberRow(r.member_id))?.user_id).toBe(guest.id)
    })

    it('a double submit creates once; another payload conflicts', async () => {
      const args = createArgs()
      const first = await rpc(owner, 'create_group', args)
      const before = await ownedCount(owner)
      const again = await rpc(owner, 'create_group', args)
      expect(again.body).toEqual({ ...(first.body as object), replayed: true })
      expect(await ownedCount(owner)).toBe(before)
      expectError(
        await rpc(owner, 'create_group', { ...args, p_name: 'Other' }),
        '23505',
        'IDEMPOTENCY_CONFLICT',
      )
    })

    it("another user's key is theirs: no conflict, no replay of mine", async () => {
      const args = createArgs()
      const mine = (await rpc(owner, 'create_group', args)).body as CreateResult
      const theirs = await rpc(stranger, 'create_group', args)
      expect(theirs.status).toBe(200)
      expect((theirs.body as CreateResult).group_id).not.toBe(mine.group_id)
    })

    it.each([
      'p_request_id',
      'p_name',
      'p_currency',
      'p_owner_name',
      'p_avatar_color',
    ])('NULL_INPUT: %s', async (field) => {
      expectError(
        await rpc(owner, 'create_group', createArgs({ [field]: null })),
        '22004',
        'NULL_INPUT',
      )
    })

    it.each<[string, Record<string, unknown>, string]>([
      ['a blank name', { p_name: '  ' }, 'NAME_INVALID'],
      ['a tab-only name', { p_name: '\t' }, 'NAME_INVALID'],
      [
        'a whitespace-only name (newline, NBSP, ideographic space)',
        { p_name: '\n\u00a0\u3000\ufeff' },
        'NAME_INVALID',
      ],
      ['a tab-only owner name', { p_owner_name: '\t\r\n' }, 'NAME_INVALID'],
      ['a 101-char name', { p_name: 'x'.repeat(101) }, 'NAME_INVALID'],
      [
        'a 501-char description',
        { p_description: 'x'.repeat(501) },
        'DESCRIPTION_INVALID',
      ],
      ['an unknown currency', { p_currency: 'XYZ' }, 'UNSUPPORTED_CURRENCY'],
      ['a lowercase currency', { p_currency: 'usd' }, 'UNSUPPORTED_CURRENCY'],
      ['a blank owner name', { p_owner_name: ' ' }, 'NAME_INVALID'],
      [
        'an 81-char owner name',
        { p_owner_name: 'x'.repeat(81) },
        'NAME_INVALID',
      ],
      ['a named colour', { p_avatar_color: 'red' }, 'AVATAR_INVALID'],
    ])('rejects %s', async (_label, over, message) => {
      const before = await ownedCount(owner)
      expectError(
        await rpc(owner, 'create_group', createArgs(over)),
        '22023',
        message,
      )
      expect(await ownedCount(owner)).toBe(before)
    })

    it('no session: no access', async () => {
      const res = await rpc(null, 'create_group', createArgs())
      expect([401, 403]).toContain(res.status)
    })

    it('20 owned groups: at 19, a second create waits on the lock, then GROUP_LIMIT', async () => {
      const u = await permanentUser()
      await fillOwned(u, 19)
      await lockRace(
        u,
        [CREATE_SQL, [randomUUID()]],
        [CREATE_SQL, [randomUUID()]],
        'GROUP_LIMIT',
      )
      expect(await ownedCount(u)).toBe(20)
    })

    it('20 owned groups: concurrent creates at 19 let exactly one through', async () => {
      const u = await permanentUser()
      await fillOwned(u, 19)
      const results = await Promise.all(
        Array.from({ length: 4 }, () => rpc(u, 'create_group', createArgs())),
      )
      expect(results.filter((r) => r.status === 200)).toHaveLength(1)
      for (const r of results.filter((r) => r.status !== 200)) {
        expectError(r, 'P0001', 'GROUP_LIMIT')
      }
      expect(await ownedCount(u)).toBe(20)
    })
  })

  describe('seed_guest counts against the owned-group limit', () => {
    it('refuses the whole batch when 5 more would pass 20', async () => {
      const g = await anonymousUser()
      await fillOwned(g, 16)
      expectError(await seedGuest(g), 'P0001', 'GROUP_LIMIT')
      expect(await ownedCount(g)).toBe(16)
      const { rows } = await pool.query(
        `select 1 from public.guest_seeds where user_id = $1`,
        [g.id],
      )
      expect(rows).toHaveLength(0)
    })

    it('seeds when the batch fits exactly', async () => {
      const g = await anonymousUser()
      await fillOwned(g, 15)
      expect((await seedGuest(g)).status).toBe(200)
      expect(await ownedCount(g)).toBe(20)
    })

    it('a seed and a create race on one lock: never past 20', async () => {
      const g = await anonymousUser()
      await fillOwned(g, 15)
      const [seeded, created] = await Promise.all([
        seedGuest(g),
        rpc(g, 'create_group', createArgs()),
      ])
      // 15 + 5 + 1 > 20: whichever took the lock first wins, the other
      // finds the limit.
      const results = [seeded, created]
      expect(results.filter((r) => r.status === 200)).toHaveLength(1)
      expectError(
        results.find((r) => r.status !== 200)!,
        'P0001',
        'GROUP_LIMIT',
      )
      expect([16, 20]).toContain(await ownedCount(g))
    })
  })

  describe('update_group', () => {
    let g: CreateResult
    let memberUser: User

    beforeAll(async () => {
      g = await newGroup(owner)
      memberUser = await permanentUser()
      const id = await addMember(owner, g.group_id, 'Linked')
      await pool.query(`update public.members set user_id = $1 where id = $2`, [
        memberUser.id,
        id,
      ])
    })

    const upd = (over: Record<string, unknown> = {}) => ({
      p_group_id: g.group_id,
      p_request_id: randomUUID(),
      p_name: 'Renamed',
      p_description: 'New text',
      p_currency: 'USD',
      ...over,
    })

    it('the owner edits name and description; the revision moves', async () => {
      const before = BigInt(await revision(g.group_id))
      const res = await rpc(owner, 'update_group', upd())
      expect(res.status).toBe(200)
      expect(res.body).toMatchObject({
        group_id: g.group_id,
        replayed: false,
        ledger_revision: String(before + 1n),
      })
      const { rows } = await pool.query(
        `select name, description from public.groups where id = $1`,
        [g.group_id],
      )
      expect(rows[0]).toEqual({ name: 'Renamed', description: 'New text' })
    })

    it('NOT_OWNER for a member; NOT_A_MEMBER for a stranger', async () => {
      expectError(
        await rpc(memberUser, 'update_group', upd()),
        '42501',
        'NOT_OWNER',
      )
      expectError(
        await rpc(stranger, 'update_group', upd()),
        '42501',
        'NOT_A_MEMBER',
      )
    })

    it('the currency changes only while the group has no transactions', async () => {
      const fresh = await newGroup(owner)
      const args = (currency: string) => ({
        p_group_id: fresh.group_id,
        p_request_id: randomUUID(),
        p_name: 'Fresh',
        p_description: null,
        p_currency: currency,
      })
      expect((await rpc(owner, 'update_group', args('EUR'))).status).toBe(200)
      expect((await rpc(owner, 'update_group', args('USD'))).status).toBe(200)
      const b = await addMember(owner, fresh.group_id, 'Bea')
      await expense(owner, fresh.group_id, fresh.member_id, [
        fresh.member_id,
        b,
      ])
      expectError(
        await rpc(owner, 'update_group', args('EUR')),
        '22023',
        'CURRENCY_LOCKED',
      )
      // The same currency is not a change: renaming still works.
      expect((await rpc(owner, 'update_group', args('USD'))).status).toBe(200)
    })

    it('a settlement alone locks the currency too', async () => {
      const fresh = await newGroup(owner)
      const b = await addMember(owner, fresh.group_id, 'Bea')
      // Only a settlement, no expense (written as the DB owner: the cap
      // would refuse one between square members).
      await pool.query(
        `insert into public.settlements
           (group_id, from_member, to_member, amount_minor, currency, fx_rate,
            fx_quote_ccy, fx_source, group_amount_minor, occurred_on)
         values ($1, $2, $3, 100, 'USD', 1, 'USD', 'seed', 100, current_date)`,
        [fresh.group_id, b, fresh.member_id],
      )
      expectError(
        await rpc(owner, 'update_group', {
          p_group_id: fresh.group_id,
          p_request_id: randomUUID(),
          p_name: 'Fresh',
          p_description: null,
          p_currency: 'EUR',
        }),
        '22023',
        'CURRENCY_LOCKED',
      )
    })

    it('replays and conflicts like every ledger write', async () => {
      const args = upd({ p_name: 'Once' })
      const first = await rpc(owner, 'update_group', args)
      const rev = await revision(g.group_id)
      const again = await rpc(owner, 'update_group', args)
      expect(again.body).toEqual({ ...(first.body as object), replayed: true })
      expect(await revision(g.group_id)).toBe(rev)
      expectError(
        await rpc(owner, 'update_group', { ...args, p_name: 'Twice' }),
        '23505',
        'IDEMPOTENCY_CONFLICT',
      )
    })
  })

  describe('add_member, rename_member, restore', () => {
    let g: CreateResult

    beforeAll(async () => {
      g = await newGroup(owner)
    })

    const add = (name: string, over: Record<string, unknown> = {}) =>
      rpc(owner, 'add_member', {
        p_group_id: g.group_id,
        p_request_id: randomUUID(),
        p_name: name,
        p_avatar_color: '#F59E0B',
        ...over,
      })
    const remove = (id: string, group = g.group_id) =>
      rpc(owner, 'remove_member', {
        p_group_id: group,
        p_request_id: randomUUID(),
        p_member_id: id,
      })

    it('adds an unlinked member at the end, the revision moves', async () => {
      const before = BigInt(await revision(g.group_id))
      const res = await add(' Bea ')
      expect(res.status).toBe(200)
      const r = res.body as MemberResult
      expect(r).toMatchObject({
        restored: false,
        replayed: false,
        ledger_revision: String(before + 1n),
      })
      expect(await memberRow(r.member_id)).toMatchObject({
        display_name: 'Bea',
        avatar_color: '#F59E0B',
        user_id: null,
        removed_at: null,
        sort_order: 1,
      })
    })

    it('a double submit adds once and replays', async () => {
      const args = {
        p_group_id: g.group_id,
        p_request_id: randomUUID(),
        p_name: 'Once',
        p_avatar_color: '#000000',
      }
      const first = await rpc(owner, 'add_member', args)
      const again = await rpc(owner, 'add_member', args)
      expect(again.body).toEqual({ ...(first.body as object), replayed: true })
      const { rows } = await pool.query(
        `select count(*)::int as n from public.members
          where group_id = $1 and display_name = 'Once'`,
        [g.group_id],
      )
      expect(rows[0]).toEqual({ n: 1 })
      expectError(
        await rpc(owner, 'add_member', { ...args, p_name: 'Twice' }),
        '23505',
        'IDEMPOTENCY_CONFLICT',
      )
    })

    it('DUPLICATE_NAME for an active name, ignoring case and whitespace', async () => {
      expectError(await add('  bEA '), '22023', 'DUPLICATE_NAME')
      expectError(await add('\tBea\n'), '22023', 'DUPLICATE_NAME')
      expectError(await add('\u00a0Bea\u3000'), '22023', 'DUPLICATE_NAME')
    })

    it('stores names trimmed of any whitespace, as JS trim() does', async () => {
      const res = await add('\t\u00a0Hal\u2003\n')
      expect(res.status).toBe(200)
      expect(
        (await memberRow((res.body as MemberResult).member_id))!.display_name,
      ).toBe('Hal')
      // Inner whitespace is kept.
      const inner = await add('Ann\tMarie')
      expect(
        (await memberRow((inner.body as MemberResult).member_id))!.display_name,
      ).toBe('Ann\tMarie')
    })

    it('NOT_OWNER for a plain member; NOT_A_MEMBER for a stranger', async () => {
      const m = await permanentUser()
      const id = await addMember(owner, g.group_id, 'Member Two')
      await pool.query(`update public.members set user_id = $1 where id = $2`, [
        m.id,
        id,
      ])
      const args = {
        p_group_id: g.group_id,
        p_request_id: randomUUID(),
        p_name: 'Sneaky',
        p_avatar_color: '#000000',
      }
      expectError(await rpc(m, 'add_member', args), '42501', 'NOT_OWNER')
      expectError(
        await rpc(stranger, 'add_member', args),
        '42501',
        'NOT_A_MEMBER',
      )
    })

    it('re-adding a removed unlinked member by name restores them', async () => {
      const id = await addMember(owner, g.group_id, 'Cal')
      const colour = (await memberRow(id))!.avatar_color
      expect((await remove(id)).status).toBe(200)
      expect((await memberRow(id))!.removed_at).not.toBeNull()
      // Padded with a tab and a newline: still Cal.
      const res = await add('\tcal\n', { p_avatar_color: '#000000' })
      expect(res.status).toBe(200)
      expect(res.body).toMatchObject({ member_id: id, restored: true })
      // The same person: same id, name and colour, history intact.
      expect(await memberRow(id)).toMatchObject({
        display_name: 'Cal',
        avatar_color: colour,
        removed_at: null,
      })
    })

    it('a removed LINKED member needs restore_member by id, not a name', async () => {
      const linked = await permanentUser()
      const id = await addMember(owner, g.group_id, 'Dana')
      await pool.query(`update public.members set user_id = $1 where id = $2`, [
        linked.id,
        id,
      ])
      expect((await remove(id)).status).toBe(200)
      // Removed: the linked account lost access.
      expect((await snapshot(linked, g.group_id)).body).toBeNull()
      // Someone else called Dana must not bring the account back.
      expectError(await add('Dana'), '22023', 'RESTORE_REQUIRES_ID')
      expect((await memberRow(id))!.removed_at).not.toBeNull()
      // The owner restores the account deliberately, by id.
      const res = await rpc(owner, 'restore_member', {
        p_group_id: g.group_id,
        p_request_id: randomUUID(),
        p_member_id: id,
      })
      expect(res.status).toBe(200)
      expect(res.body).toMatchObject({ member_id: id, restored: true })
      expect((await snapshot(linked, g.group_id)).body).not.toBeNull()
    })

    it('restore_member: MEMBER_NOT_REMOVED for an active or foreign id', async () => {
      const other = await newGroup(stranger)
      for (const id of [g.member_id, other.member_id, randomUUID()]) {
        expectError(
          await rpc(owner, 'restore_member', {
            p_group_id: g.group_id,
            p_request_id: randomUUID(),
            p_member_id: id,
          }),
          '22023',
          'MEMBER_NOT_REMOVED',
        )
      }
    })

    it('rename_member: trims, allows a case change, refuses any other name in use', async () => {
      const id = await addMember(owner, g.group_id, 'Eve')
      const rename = (name: string, member = id) =>
        rpc(owner, 'rename_member', {
          p_group_id: g.group_id,
          p_request_id: randomUUID(),
          p_member_id: member,
          p_name: name,
        })
      expect((await rename(' EVE ')).status).toBe(200)
      expect((await memberRow(id))!.display_name).toBe('EVE')
      expectError(await rename('bea'), '22023', 'DUPLICATE_NAME')
      // A removed member's name too: a later re-add would be ambiguous.
      const gone = await addMember(owner, g.group_id, 'Fay')
      expect((await remove(gone)).status).toBe(200)
      expectError(await rename('fay'), '22023', 'DUPLICATE_NAME')
      expectError(
        await rename('Zed', randomUUID()),
        '22023',
        'MEMBER_NOT_FOUND',
      )
    })

    it('20 members: at 19 rows, a second add waits on the lock, then MEMBER_LIMIT', async () => {
      const h = await newGroup(owner)
      await fillMembers(h.group_id, 19)
      await lockRace(
        owner,
        [ADD_SQL, [h.group_id, randomUUID(), 'R1']],
        [ADD_SQL, [h.group_id, randomUUID(), 'R2']],
        'MEMBER_LIMIT',
      )
      const { rows } = await pool.query(
        `select count(*)::int as n from public.members where group_id = $1`,
        [h.group_id],
      )
      expect(rows[0]).toEqual({ n: 20 })
    })

    it('20 members: removed rows count; concurrent adds at 19 let one through', async () => {
      const h = await newGroup(owner)
      await fillMembers(h.group_id, 19)
      // One of them removed: still a row, still counted.
      await pool.query(
        `update public.members set removed_at = now()
          where group_id = $1 and display_name = 'Filler 1'`,
        [h.group_id],
      )
      const results = await Promise.all(
        ['N1', 'N2', 'N3', 'N4'].map((name) =>
          rpc(owner, 'add_member', {
            p_group_id: h.group_id,
            p_request_id: randomUUID(),
            p_name: name,
            p_avatar_color: '#000000',
          }),
        ),
      )
      expect(results.filter((r) => r.status === 200)).toHaveLength(1)
      for (const r of results.filter((r) => r.status !== 200)) {
        expectError(r, 'P0001', 'MEMBER_LIMIT')
      }
      // At 20 rows, restoring the removed one adds no row: allowed.
      const res = await rpc(owner, 'add_member', {
        p_group_id: h.group_id,
        p_request_id: randomUUID(),
        p_name: 'filler 1',
        p_avatar_color: '#000000',
      })
      expect(res.status).toBe(200)
      expect(res.body).toMatchObject({ restored: true })
    })

    it.each(['p_group_id', 'p_request_id', 'p_name', 'p_avatar_color'])(
      'add_member NULL_INPUT: %s',
      async (field) => {
        expectError(await add('Gil', { [field]: null }), '22004', 'NULL_INPUT')
      },
    )
  })

  describe('remove_member', () => {
    let g: CreateResult
    let bea: string

    beforeEach(async () => {
      g = await newGroup(owner)
      bea = await addMember(owner, g.group_id, 'Bea')
    })

    const remove = (id: string) =>
      rpc(owner, 'remove_member', {
        p_group_id: g.group_id,
        p_request_id: randomUUID(),
        p_member_id: id,
      })

    it('BALANCE_NOT_ZERO while they owe or are owed; allowed once square', async () => {
      await expense(owner, g.group_id, g.member_id, [g.member_id, bea])
      expectError(await remove(bea), '22023', 'BALANCE_NOT_ZERO')
      const settle = await recordSettlement(owner, {
        p_group_id: g.group_id,
        p_request_id: randomUUID(),
        p_from_member: bea,
        p_to_member: g.member_id,
        p_amount_minor: '5000',
        p_currency: 'USD',
        p_occurred_on: today(),
      })
      expect(settle.status).toBe(200)
      const res = await remove(bea)
      expect(res.status).toBe(200)
      // History keeps them: still in the snapshot's members and balances.
      const snap = (await snapshot(owner, g.group_id)).body as {
        members: { id: string; removed_at: string | null }[]
        balances: { member_id: string; net_minor: string }[]
      }
      expect(snap.members.find((m) => m.id === bea)?.removed_at).not.toBeNull()
      expect(snap.balances.find((b) => b.member_id === bea)?.net_minor).toBe(
        '0',
      )
    })

    it("OWNER_MEMBER: the owner's own member can't be removed", async () => {
      expectError(await remove(g.member_id), '22023', 'OWNER_MEMBER')
    })

    it('MEMBER_NOT_FOUND for a removed, foreign or unknown member', async () => {
      expect((await remove(bea)).status).toBe(200)
      const other = await newGroup(stranger)
      for (const id of [bea, other.member_id, randomUUID()]) {
        expectError(await remove(id), '22023', 'MEMBER_NOT_FOUND')
      }
    })

    it('removed members are excluded from new expenses only', async () => {
      expect((await remove(bea)).status).toBe(200)
      const res = await saveExpense(owner, {
        p_group_id: g.group_id,
        p_request_id: randomUUID(),
        p_amount_minor: '100',
        p_currency: 'USD',
        p_payer_member_id: g.member_id,
        p_participant_ids: [g.member_id, bea],
        p_occurred_on: today(),
        p_category_id: await otherCategory(),
        p_description: 'Late',
      })
      expectError(res, '22023', 'PARTICIPANTS_INVALID')
    })
  })

  describe('delete_group', () => {
    let g: CreateResult
    let bea: string

    beforeEach(async () => {
      g = await newGroup(owner)
      bea = await addMember(owner, g.group_id, 'Bea')
    })

    const del = (rev: string, req: string = randomUUID(), who = owner) =>
      rpc(who, 'delete_group', {
        p_group_id: g.group_id,
        p_request_id: req,
        p_expected_revision: rev,
      })

    async function settleUp() {
      await expense(owner, g.group_id, g.member_id, [g.member_id, bea])
      const res = await recordSettlement(owner, {
        p_group_id: g.group_id,
        p_request_id: randomUUID(),
        p_from_member: bea,
        p_to_member: g.member_id,
        p_amount_minor: '5000',
        p_currency: 'USD',
        p_occurred_on: today(),
      })
      expect(res.status).toBe(200)
    }

    it('deletes a settled group with history, everything with it', async () => {
      await settleUp()
      const rev = await revision(g.group_id)
      const req = randomUUID()
      const res = await del(rev, req)
      expect(res.status).toBe(200)
      expect(res.body).toEqual({
        group_id: g.group_id,
        deleted: true,
        replayed: false,
        ledger_revision: rev,
      })
      const { rows } = await pool.query(
        `select (select count(*)::int from public.groups where id = $1)
              + (select count(*)::int from public.members where group_id = $1)
              + (select count(*)::int from public.expenses where group_id = $1)
              + (select count(*)::int from public.settlements where group_id = $1)
              + (select count(*)::int from public.ledger_receipts where group_id = $1)
                as n`,
        [g.group_id],
      )
      expect(rows[0]).toEqual({ n: 0 })
      // The receipt outlived the group: a retry proves the delete happened.
      const again = await del(rev, req)
      expect(again.body).toEqual({ ...(res.body as object), replayed: true })
      expectError(await del('0', req), '23505', 'IDEMPOTENCY_CONFLICT')
    })

    it('GROUP_NOT_SETTLED while anyone owes', async () => {
      await expense(owner, g.group_id, g.member_id, [g.member_id, bea])
      expectError(
        await del(await revision(g.group_id)),
        '22023',
        'GROUP_NOT_SETTLED',
      )
    })

    it('STALE_REVISION when anything happened since the confirmation', async () => {
      const confirmed = await revision(g.group_id)
      await addMember(owner, g.group_id, 'Late')
      expectError(await del(confirmed), '22023', 'STALE_REVISION')
      expectError(await del('abc'), '22023', 'INVALID_REVISION')
      expect(await revision(g.group_id)).not.toBe(confirmed)
    })

    it('NOT_OWNER for a member; NOT_A_MEMBER for a stranger', async () => {
      const m = await permanentUser()
      await pool.query(`update public.members set user_id = $1 where id = $2`, [
        m.id,
        bea,
      ])
      const rev = await revision(g.group_id)
      expectError(await del(rev, randomUUID(), m), '42501', 'NOT_OWNER')
      expectError(
        await del(rev, randomUUID(), stranger),
        '42501',
        'NOT_A_MEMBER',
      )
    })

    it('a create and a delete racing on one key: IDEMPOTENCY_CONFLICT, nothing deleted', async () => {
      // Different locks (user vs group): both miss the receipt; the
      // delete's receipt insert waits on the create's uncommitted row.
      const key = randomUUID()
      const rev = await revision(g.group_id)
      await lockRace(
        owner,
        [CREATE_SQL, [key]],
        [`select public.delete_group($1, $2, $3)`, [g.group_id, key, rev]],
        'IDEMPOTENCY_CONFLICT',
        'transactionid',
      )
      const { rows } = await pool.query(
        `select (select count(*)::int from public.groups where id = $1) as g,
                (select operation from public.actor_receipts
                  where actor = $2 and request_id = $3) as op`,
        [g.group_id, owner.id, key],
      )
      expect(rows[0]).toEqual({ g: 1, op: 'create_group' })
    })

    it("a delayed create retry can't bring a deleted group back", async () => {
      const args = createArgs()
      const created = (await rpc(owner, 'create_group', args))
        .body as CreateResult
      const rev = await revision(created.group_id)
      const res = await rpc(owner, 'delete_group', {
        p_group_id: created.group_id,
        p_request_id: randomUUID(),
        p_expected_revision: rev,
      })
      expect(res.status).toBe(200)
      const before = await ownedCount(owner)
      const retry = await rpc(owner, 'create_group', args)
      expect(retry.body).toEqual({ ...created, replayed: true })
      expect(await ownedCount(owner)).toBe(before)
    })
  })

  it('a removal waits for an expense holding the group lock (pg_locks)', async () => {
    const g = await newGroup(owner)
    const bea = await addMember(owner, g.group_id, 'Bea')
    await lockRace(
      owner,
      [
        `select public.save_expense($1, $2, '1000', 'USD', $3, $4, current_date, $5, 'Race')`,
        [
          g.group_id,
          randomUUID(),
          g.member_id,
          [g.member_id, bea],
          await otherCategory(),
        ],
      ],
      [
        `select public.remove_member($1, $2, $3)`,
        [g.group_id, randomUUID(), bea],
      ],
      'BALANCE_NOT_ZERO',
    )
  })
})
