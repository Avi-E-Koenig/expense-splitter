// Deleting an account (#28) as real users through the API:
// account_deletion_preview() and delete_account_data(p_plan), SECURITY
// DEFINERs on auth.uid() (no target id; p_plan is the preview's hash).
// Owned groups pass to the oldest active, linked, non-anonymous member (created_at, then id) or are deleted, even
// unsettled; every member row of the user becomes name-only
// (account_deleted_at); created_by goes, receipts and the guest seed go.
// A re-run returns [] and deletes nothing. Afterwards the Auth user can be
// deleted (delete from auth.users stands in for auth.admin.deleteUser).
import { randomUUID } from 'node:crypto'
import { anonymousUser, permanentUser, rest, type User } from './api'
import {
  addMember,
  expectError,
  newGroup,
  revision,
  rpc,
  type CreateResult,
} from './groups'
import {
  nets,
  otherCategory,
  saveExpense,
  snapshot,
  userTransaction,
} from './ledger'
import { pool } from './pool'
import { body, nullable, obj, savedExpense, str, valid } from '../body'

type Outcome = {
  group_id: string
  name: string
  outcome: 'transfer' | 'delete'
  successor_display_name: string | null
  unsettled: boolean
}

const today = () => new Date().toISOString().slice(0, 10)

/**
 * Whether some backend running `fn` (a PostgREST request) is waiting on an
 * advisory lock: polled, since the request may not have arrived yet.
 */
async function blockedOnAdvisoryLock(fn: string, ms = 5_000) {
  const deadline = Date.now() + ms
  while (Date.now() < deadline) {
    const { rows } = await pool.query(
      `select 1 from pg_catalog.pg_locks l
         join pg_catalog.pg_stat_activity a on a.pid = l.pid
        where l.locktype = 'advisory' and not l.granted
          and a.query like '%' || $1 || '%'`,
      [fn],
    )
    if (rows.length > 0) return true
    await new Promise((r) => setTimeout(r, 25))
  }
  return false
}

const preview = (who: User | null) => rpc(who, 'account_deletion_preview', {})
type Preview = { plan: string | null; groups: Outcome[] }
/** The plan a preview showed; null without one (no session, refused). */
async function planOf(who: User | null) {
  const res = who ? await preview(who) : null
  if (res?.status !== 200) return null
  return (
    valid('planOf', res.body, nullable(obj({ plan: nullable(str) })))?.plan ??
    null
  )
}
/** As the app does: confirm the plan the preview just showed. */
const deleteData = async (who: User | null, plan?: string | null) =>
  rpc(who, 'delete_account_data', {
    p_plan: plan === undefined ? await planOf(who) : plan,
  })

/** Add a member by name as `owner`, linked to `user` (as #19 would). */
async function linked(
  owner: User,
  groupId: string,
  name: string,
  user: User,
): Promise<string> {
  const id = await addMember(owner, groupId, name)
  await pool.query(
    `update public.members set user_id = $1, email = $2 where id = $3`,
    [user.id, `${name.toLowerCase()}@example.test`, id],
  )
  return id
}

async function setCreatedAt(memberId: string, at: string) {
  await pool.query(`update public.members set created_at = $1 where id = $2`, [
    at,
    memberId,
  ])
}

async function spend(owner: User, g: CreateResult, participants: string[]) {
  const res = await saveExpense(owner, {
    p_group_id: g.group_id,
    p_request_id: randomUUID(),
    p_amount_minor: '1000',
    p_currency: 'USD',
    p_payer_member_id: g.member_id,
    p_participant_ids: participants,
    p_occurred_on: today(),
    p_category_id: await otherCategory(),
    p_description: 'Dinner',
  })
  return body('spend', res, savedExpense).expense_id
}

/**
 * delete_account_data inside a held transaction, as the app would call it:
 * a fresh amr in the claims and the plan the preview shows right now.
 */
async function deleteInTransaction(
  tx: Awaited<ReturnType<typeof userTransaction>>,
  who: User,
) {
  const plan = await planOf(who)
  await tx.query(`select set_config('request.jwt.claims', $1, true)`, [
    JSON.stringify({
      sub: who.id,
      role: 'authenticated',
      is_anonymous: false,
      amr: [{ method: 'password', timestamp: Math.floor(Date.now() / 1000) }],
    }),
  ])
  await tx.query(`select public.delete_account_data($1)`, [plan])
}

/**
 * A permanent user whose sign-in is `ageSeconds` old: the session's amr
 * claim is backdated, then the session is refreshed, so the new JWT
 * carries the old timestamp (as a long-lived browser session would).
 */
async function agedUser(ageSeconds: number): Promise<User> {
  const api = process.env.API_URL!
  const key = process.env.PUBLISHABLE_KEY!
  const service = process.env.SERVICE_ROLE_KEY!
  const email = `aged-${randomUUID()}@example.test`
  const password = randomUUID()
  const post = async (path: string, body: unknown, admin = false) => {
    const res = await fetch(`${api}${path}`, {
      method: 'POST',
      redirect: 'error',
      headers: {
        apikey: admin ? service : key,
        ...(admin ? { authorization: `Bearer ${service}` } : {}),
        'content-type': 'application/json',
      },
      body: JSON.stringify(body),
    })
    expect(res.status).toBe(200)
    return (await res.json()) as {
      access_token: string
      refresh_token: string
      user: { id: string }
    }
  }
  await post(
    '/auth/v1/admin/users',
    { email, password, email_confirm: true },
    true,
  )
  const first = await post('/auth/v1/token?grant_type=password', {
    email,
    password,
    gotrue_meta_security: { captcha_token: 'test-token' },
  })
  const { session_id } = JSON.parse(
    Buffer.from(first.access_token.split('.')[1]!, 'base64url').toString(),
  ) as { session_id: string }
  const { rowCount } = await pool.query(
    `update auth.mfa_amr_claims
        set created_at = now() - make_interval(secs => $2),
            updated_at = now() - make_interval(secs => $2)
      where session_id = $1`,
    [session_id, ageSeconds],
  )
  expect(rowCount).toBe(1)
  const refreshed = await post('/auth/v1/token?grant_type=refresh_token', {
    refresh_token: first.refresh_token,
  })
  return {
    id: refreshed.user.id,
    token: refreshed.access_token,
    anonymous: false,
  }
}

describe('delete account', () => {
  it('NOT_AUTHENTICATED without a session; a guest is refused (ANONYMOUS_USER)', async () => {
    const anonCall = await deleteData(null)
    expect(anonCall.status).toBeGreaterThanOrEqual(400)
    const guest = await anonymousUser()
    expectError(await preview(guest), '42501', 'ANONYMOUS_USER')
    expectError(await deleteData(guest), '42501', 'ANONYMOUS_USER')
  })

  describe('a group passes to the oldest eligible member', () => {
    let me: User
    let g: CreateResult
    let others: Record<string, User>
    let ids: Record<string, string>

    beforeAll(async () => {
      me = await permanentUser()
      g = await newGroup(me, { p_name: 'Flat' })
      others = {
        guest: await anonymousUser(),
        gone: await permanentUser(),
        early: await permanentUser(),
        tieLow: await permanentUser(),
        tieHigh: await permanentUser(),
      }
      ids = {}
      for (const [name, u] of Object.entries(others)) {
        ids[name] = await linked(me, g.group_id, name, u)
      }
      ids.unlinked = await addMember(me, g.group_id, 'unlinked')
      // Oldest first: the unlinked, the guest and the removed one are
      // skipped; of the two at one instant, the lower id wins.
      await setCreatedAt(ids.unlinked!, '2020-01-01T00:00:00Z')
      await setCreatedAt(ids.guest!, '2020-01-02T00:00:00Z')
      await setCreatedAt(ids.gone!, '2020-01-03T00:00:00Z')
      await pool.query(
        `update public.members set removed_at = now() where id = $1`,
        [ids.gone],
      )
      await setCreatedAt(ids.early!, '2020-01-05T00:00:00Z')
      await setCreatedAt(ids.tieLow!, '2020-01-04T00:00:00Z')
      await setCreatedAt(ids.tieHigh!, '2020-01-04T00:00:00Z')
    })

    it('the preview names the successor, and writes nothing', async () => {
      const [low, high] = [ids.tieLow!, ids.tieHigh!].sort()
      const expectedName = low === ids.tieLow ? 'tieLow' : 'tieHigh'
      void high
      const rev = await revision(g.group_id)
      const res = await preview(me)
      expect((res.body as Preview).plan).toMatch(/^[0-9a-f]{64}$/)
      expect(res.status).toBe(200)
      expect((res.body as Preview).groups).toEqual([
        {
          group_id: g.group_id,
          name: 'Flat',
          outcome: 'transfer',
          successor_display_name: expectedName,
          unsettled: false,
        },
      ])
      expect(await revision(g.group_id)).toBe(rev)
    })

    it('the delete transfers it, anonymises me, and the Auth user can go', async () => {
      const [low] = [ids.tieLow!, ids.tieHigh!].sort()
      const successor = low === ids.tieLow ? others.tieLow! : others.tieHigh!
      const before = BigInt(await revision(g.group_id))
      const res = await deleteData(me)
      expect(res.status).toBe(200)
      expect((res.body as Outcome[])[0]).toMatchObject({
        group_id: g.group_id,
        outcome: 'transfer',
      })
      const { rows: grp } = await pool.query<{ owner_id: string }>(
        `select owner_id from public.groups where id = $1`,
        [g.group_id],
      )
      expect(grp[0]!.owner_id).toBe(successor.id)
      // One bump for the transfer and the anonymisation together.
      expect(BigInt(await revision(g.group_id))).toBe(before + 1n)
      const { rows: mine } = await pool.query(
        `select user_id, email, display_name, account_deleted_at is not null as gone
           from public.members where id = $1`,
        [g.member_id],
      )
      expect(mine[0]).toEqual({
        user_id: null,
        email: null,
        display_name: 'Me',
        gone: true,
      })
      // My old session sees nothing; the successor sees me as deleted.
      expect((await rest(me, 'groups?select=id')).body).toEqual([])
      const snap = (await snapshot(successor, g.group_id)).body as {
        members: { id: string; account_deleted: boolean }[]
      }
      expect(
        snap.members.find((m) => m.id === g.member_id)!.account_deleted,
      ).toBe(true)
      expect(
        snap.members.find((m) => m.id === ids.early)!.account_deleted,
      ).toBe(false)
      // A re-run does nothing.
      const rev = await revision(g.group_id)
      const again = await deleteData(me)
      expect(again.status).toBe(200)
      expect(again.body).toEqual([])
      expect(await revision(g.group_id)).toBe(rev)
      await pool.query(`delete from auth.users where id = $1`, [me.id])
    })
  })

  it('the successor inherits even past the 20-owned-groups limit (Avi: allow)', async () => {
    const me = await permanentUser()
    const heir = await permanentUser()
    for (let i = 0; i < 20; i += 1) await newGroup(heir)
    const g = await newGroup(me)
    await linked(me, g.group_id, 'Heir', heir)
    const res = await deleteData(me)
    expect(res.status).toBe(200)
    const { rows } = await pool.query<{ n: number }>(
      `select count(*)::int as n from public.groups where owner_id = $1`,
      [heir.id],
    )
    expect(rows[0]!.n).toBe(21)
  })

  it('no eligible successor: the group is deleted, even unsettled', async () => {
    const me = await permanentUser()
    const guest = await anonymousUser()
    const g = await newGroup(me, { p_name: 'Solo' })
    const other = await linked(me, g.group_id, 'Guesty', guest)
    await spend(me, g, [g.member_id, other])
    const p = await preview(me)
    expect((p.body as Preview).groups).toEqual([
      {
        group_id: g.group_id,
        name: 'Solo',
        outcome: 'delete',
        successor_display_name: null,
        unsettled: true,
      },
    ])
    const res = await deleteData(me)
    expect(res.body).toEqual((p.body as Preview).groups)
    const { rowCount } = await pool.query(
      `select 1 from public.groups where id = $1`,
      [g.group_id],
    )
    expect(rowCount).toBe(0)
    await pool.query(`delete from auth.users where id = $1`, [me.id])
  })

  it("a group I only belong to: others' balances unchanged; my traces go", async () => {
    const owner = await permanentUser()
    const me = await permanentUser()
    const g = await newGroup(owner)
    const mine = await linked(owner, g.group_id, 'Leaver', me)
    const bo = await addMember(owner, g.group_id, 'Bo')
    // An expense I created (and its receipt).
    const res = await saveExpense(me, {
      p_group_id: g.group_id,
      p_request_id: randomUUID(),
      p_amount_minor: '3000',
      p_currency: 'USD',
      p_payer_member_id: mine,
      p_participant_ids: [g.member_id, mine, bo],
      p_occurred_on: today(),
      p_category_id: await otherCategory(),
      p_description: 'Taxi',
    })
    expect(res.status).toBe(200)
    const expenseId = (res.body as { expense_id: string }).expense_id
    // A guest who upgraded keeps their seed row (same user id).
    await pool.query(`insert into public.guest_seeds (user_id) values ($1)`, [
      me.id,
    ])
    const before = await nets(g.group_id)
    const rev = BigInt(await revision(g.group_id))

    const out = await deleteData(me)
    expect(out.status).toBe(200)
    // I own nothing: nothing to report.
    expect(out.body).toEqual([])

    expect(await nets(g.group_id)).toEqual(before)
    expect(BigInt(await revision(g.group_id))).toBe(rev + 1n)
    const { rows } = await pool.query(
      `select (select created_by from public.expenses where id = $1) as created_by,
              (select count(*)::int from public.ledger_receipts where created_by = $2) as receipts,
              (select count(*)::int from public.guest_seeds where user_id = $2) as seeds,
              (select count(*)::int from public.groups where owner_id = $2) as owned,
              (select count(*)::int from public.members where user_id = $2) as members`,
      [expenseId, me.id],
    )
    expect(rows[0]).toEqual({
      created_by: null,
      receipts: 0,
      seeds: 0,
      owned: 0,
      members: 0,
    })
    await pool.query(`delete from auth.users where id = $1`, [me.id])
  })

  it('the Auth delete still works for a user who never ran it (FK safety net)', async () => {
    const owner = await permanentUser()
    const me = await permanentUser()
    const g = await newGroup(owner)
    const mine = await linked(owner, g.group_id, 'Never', me)
    const res = await saveExpense(me, {
      p_group_id: g.group_id,
      p_request_id: randomUUID(),
      p_amount_minor: '100',
      p_currency: 'USD',
      p_payer_member_id: mine,
      p_participant_ids: [mine],
      p_occurred_on: today(),
      p_category_id: await otherCategory(),
      p_description: 'Snack',
    })
    expect(res.status).toBe(200)
    await pool.query(`delete from auth.users where id = $1`, [me.id])
    const { rows } = await pool.query(
      `select user_id from public.members where id = $1`,
      [mine],
    )
    expect(rows[0]!.user_id).toBeNull()
  })

  it('an owner who still owns a group cannot be Auth-deleted (RESTRICT)', async () => {
    const me = await permanentUser()
    await newGroup(me)
    await expect(
      pool.query(`delete from auth.users where id = $1`, [me.id]),
    ).rejects.toThrow(/groups_owner_id_fkey/)
  })

  describe('GPT on #114: freshness and the confirmed plan', () => {
    it('REAUTH_REQUIRED through PostgREST when the sign-in is over 10 minutes old', async () => {
      const me = await agedUser(601)
      const g = await newGroup(me)
      expectError(await deleteData(me), '42501', 'REAUTH_REQUIRED')
      // Nothing happened: still my group, no marker.
      expect((await rest(me, 'groups?select=id')).body).toEqual([
        { id: g.group_id },
      ])
      const { rows } = await pool.query(
        `select 1 from public.account_deletions where user_id = $1`,
        [me.id],
      )
      expect(rows).toEqual([])
    })

    it('a sign-in 9 minutes old is fresh enough', async () => {
      const me = await agedUser(540)
      await newGroup(me)
      expect((await deleteData(me)).status).toBe(200)
      await pool.query(`delete from auth.users where id = $1`, [me.id])
    })

    it('PLAN_CHANGED when the successor leaves between preview and delete', async () => {
      const me = await permanentUser()
      const heir = await permanentUser()
      const g = await newGroup(me)
      const heirMember = await linked(me, g.group_id, 'Heir', heir)
      await spend(me, g, [g.member_id, heirMember])
      const shown = await planOf(me)
      // The heir leaves: the transfer would now be a deletion of debts.
      await pool.query(
        `update public.members set removed_at = now() where id = $1`,
        [heirMember],
      )
      expectError(await deleteData(me, shown), '22023', 'PLAN_CHANGED')
      expect((await rest(me, 'groups?select=id')).body).toEqual([
        { id: g.group_id },
      ])
      // Confirming the new plan deletes it.
      const fresh = await planOf(me)
      expect(fresh).not.toBe(shown)
      const done = await deleteData(me, fresh)
      expect((done.body as Outcome[])[0]).toMatchObject({
        outcome: 'delete',
        unsettled: true,
      })
    })

    it('PLAN_CHANGED for a missing plan, or a new owned group', async () => {
      const me = await permanentUser()
      await newGroup(me)
      expectError(await deleteData(me, null), '22023', 'PLAN_CHANGED')
      const shown = await planOf(me)
      await newGroup(me, { p_name: 'Late' })
      expectError(await deleteData(me, shown), '22023', 'PLAN_CHANGED')
    })

    it('a retry after the data step needs no new confirmation', async () => {
      const me = await permanentUser()
      await newGroup(me)
      const shown = await planOf(me)
      expect((await deleteData(me, shown)).status).toBe(200)
      // The Auth delete "failed": the app retries with the old plan.
      const again = await deleteData(me, shown)
      expect(again.status).toBe(200)
      expect(again.body).toEqual([])
    })

    it('the deletion marker: set by delete (not preview), upserted on a re-run, gone with the Auth user', async () => {
      const me = await permanentUser()
      await newGroup(me)
      const marker = async () =>
        (
          await pool.query<{ started_at: Date }>(
            `select started_at from public.account_deletions where user_id = $1`,
            [me.id],
          )
        ).rows
      await preview(me)
      expect(await marker()).toEqual([])
      await deleteData(me)
      const [first] = await marker()
      expect(first).toBeDefined()
      await deleteData(me)
      const [second] = await marker()
      expect(second!.started_at.getTime()).toBeGreaterThanOrEqual(
        first!.started_at.getTime(),
      )
      await pool.query(`delete from auth.users where id = $1`, [me.id])
      expect(await marker()).toEqual([])
    })
  })

  describe('GPT round 2: sign-in methods and one plan snapshot', () => {
    /**
     * delete_account_data as `who` with these amr claims and the current
     * plan, in a transaction rolled back afterwards: the error message, or
     * 'ok'. Also how often the plan was read (pg_stat_xact_user_functions,
     * plpgsql calls counted with track_functions = 'pl').
     */
    async function attempt(who: User, amr: unknown) {
      const plan = await planOf(who)
      const client = await pool.connect()
      try {
        await client.query('begin')
        await client.query(`set local track_functions = 'pl'`)
        await client.query(
          `select set_config('request.jwt.claims', $1, true)`,
          [
            JSON.stringify({
              sub: who.id,
              role: 'authenticated',
              is_anonymous: false,
              amr,
            }),
          ],
        )
        // Pending stats can include earlier, unflushed transactions on this
        // pooled backend: count the delta around the call.
        const reads = async () =>
          Number(
            (
              await client.query<{ calls: string }>(
                `select coalesce(sum(calls), 0) as calls
                   from pg_catalog.pg_stat_xact_user_functions
                  where schemaname = 'public'
                    and funcname = 'account_deletion_plan_rows'`,
              )
            ).rows[0]!.calls,
          )
        const before = await reads()
        await client.query('set local role authenticated')
        let outcome = 'ok'
        try {
          await client.query('savepoint a')
          await client.query(`select public.delete_account_data($1)`, [plan])
        } catch (e) {
          outcome = (e as Error).message
          await client.query('rollback to savepoint a')
        }
        await client.query('reset role')
        return { outcome, planReads: (await reads()) - before }
      } finally {
        await client.query('rollback')
        client.release()
      }
    }
    const now = () => Math.floor(Date.now() / 1000)

    it('only password, otp, oauth and recovery date a sign-in', async () => {
      const me = await permanentUser()
      await newGroup(me)
      for (const method of ['password', 'otp', 'oauth', 'recovery']) {
        expect(
          (await attempt(me, [{ method, timestamp: now() }])).outcome,
        ).toBe('ok')
      }
      for (const amr of [
        [{ method: 'anonymous', timestamp: now() }],
        [{ method: 'totp', timestamp: now() }],
        [{ timestamp: now() }],
        [{ method: 'password', timestamp: String(now()) }],
        [{ method: 'password' }],
        ['password'],
        'password',
        null,
      ]) {
        expect((await attempt(me, amr)).outcome).toBe('REAUTH_REQUIRED')
      }
    })

    it('a stale sign-in next to a recent non-sign-in entry is stale', async () => {
      const me = await permanentUser()
      await newGroup(me)
      const amr = [
        { method: 'password', timestamp: now() - 3600 },
        { method: 'anonymous', timestamp: now() - 5 },
      ]
      expect((await attempt(me, amr)).outcome).toBe('REAUTH_REQUIRED')
    })

    it('reads the plan once: the hash checked is the plan executed and returned', async () => {
      const me = await permanentUser()
      const heir = await permanentUser()
      const g = await newGroup(me)
      await linked(me, g.group_id, 'Heir', heir)
      const run = await attempt(me, [{ method: 'password', timestamp: now() }])
      expect(run).toEqual({ outcome: 'ok', planReads: 1 })
    })
  })

  describe('races, under the locks', () => {
    it('create_group waits behind it on the owned-groups lock', async () => {
      const me = await permanentUser()
      await newGroup(me)
      const A = await userTransaction(me)
      let aEnded = false
      try {
        await deleteInTransaction(A, me)
        const B = rpc(me, 'create_group', {
          p_request_id: randomUUID(),
          p_name: 'Late',
          p_description: '',
          p_currency: 'USD',
          p_owner_name: 'Me',
          p_avatar_color: '#6366F1',
        })
        expect(await blockedOnAdvisoryLock('create_group')).toBe(true)
        aEnded = true
        await A.done('commit')
        expect((await B).status).toBe(200)
      } finally {
        if (!aEnded) await A.done('rollback')
      }
      // The late group is mine again: a re-run hands it on.
      expect(((await deleteData(me)).body as Outcome[]).length).toBe(1)
      await pool.query(`delete from auth.users where id = $1`, [me.id])
    })

    it("add_member into a group I belong to waits on that group's lock", async () => {
      const owner = await permanentUser()
      const me = await permanentUser()
      const g = await newGroup(owner)
      await linked(owner, g.group_id, 'Racer', me)
      const A = await userTransaction(me)
      let aEnded = false
      try {
        await deleteInTransaction(A, me)
        const B = rpc(owner, 'add_member', {
          p_group_id: g.group_id,
          p_request_id: randomUUID(),
          p_name: 'Newcomer',
          p_avatar_color: '#F59E0B',
        })
        expect(await blockedOnAdvisoryLock('add_member')).toBe(true)
        aEnded = true
        await A.done('commit')
        expect((await B).status).toBe(200)
      } finally {
        if (!aEnded) await A.done('rollback')
      }
    })
  })
})
