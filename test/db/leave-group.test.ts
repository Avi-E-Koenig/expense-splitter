// Leave a group (#117) as real users through the API: a linked member who
// isn't the owner unlinks themself, at any balance. The row stays, active
// and name-only, with its email cleared so the next claim can't relink it
// (docs/ledger-writes.md, "Leaving a group").
import { randomUUID } from 'node:crypto'
import { permanentUser, type User } from './api'
import {
  expectError,
  newGroup,
  revision,
  rpc,
  type CreateResult,
} from './groups'
import {
  nets,
  otherCategory,
  pgError,
  recordSettlement,
  saveExpense,
  snapshot,
  userTransaction,
} from './ledger'
import { pool } from './pool'

type LeaveResult = {
  group_id: string
  member_id: string
  replayed: boolean
  ledger_revision: string
}

const address = () => `leave-${randomUUID()}@example.test`

function leave(
  who: User | null,
  groupId: string,
  expected: string,
  requestId = randomUUID(),
) {
  return rpc(who, 'leave_group', {
    p_group_id: groupId,
    p_request_id: requestId,
    p_expected_revision: expected,
  })
}

async function row(id: string) {
  const { rows } = await pool.query<{
    user_id: string | null
    email: string | null
    removed_at: Date | null
    display_name: string
  }>(
    `select user_id, email, removed_at, display_name
       from public.members where id = $1`,
    [id],
  )
  return rows[0]!
}

/** A group whose owner invited `who` by email, with `who` linked by claim. */
async function linkedGroup(): Promise<{
  owner: User
  who: User & { email: string }
  g: CreateResult
  memberId: string
}> {
  const owner = await permanentUser()
  const email = address()
  const who = { ...(await permanentUser(email)), email }
  const g = await newGroup(owner)
  const added = await rpc(owner, 'add_member', {
    p_group_id: g.group_id,
    p_request_id: randomUUID(),
    p_name: 'Kim',
    p_avatar_color: '#F59E0B',
    p_email: email,
  })
  expect(added.status).toBe(200)
  const memberId = (added.body as { member_id: string }).member_id
  expect((await rpc(who, 'claim_member_links', {})).body).toHaveLength(1)
  expect((await row(memberId)).user_id).toBe(who.id)
  return { owner, who, g, memberId }
}

/** The owner pays 100.00 split with Kim: Kim owes 50.00. */
async function kimOwes(owner: User, g: CreateResult, memberId: string) {
  const res = await saveExpense(owner, {
    p_group_id: g.group_id,
    p_request_id: randomUUID(),
    p_amount_minor: '10000',
    p_currency: 'USD',
    p_payer_member_id: g.member_id,
    p_participant_ids: [g.member_id, memberId],
    p_occurred_on: new Date().toISOString().slice(0, 10),
    p_category_id: await otherCategory(),
    p_description: 'Dinner',
  })
  expect(res.status).toBe(200)
}

/** Whether a call to `fn` waits on an ungranted advisory lock. */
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

const groupIds = async (who: User) =>
  (
    (await rpc(who, 'get_group_list', {})).body as { group: { id: string } }[]
  ).map((x) => x.group.id)

describe('leave_group', () => {
  it('unlinks the caller at any balance and keeps the row and its debts', async () => {
    const { owner, who, g, memberId } = await linkedGroup()
    await kimOwes(owner, g, memberId)
    const before = await nets(g.group_id)
    expect(before.get(memberId)).toBe(-5000n)
    const rev = await revision(g.group_id)

    const res = await leave(who, g.group_id, rev)
    expect(res.status).toBe(200)
    expect(res.body).toEqual({
      group_id: g.group_id,
      member_id: memberId,
      replayed: false,
      ledger_revision: (BigInt(rev) + 1n).toString(),
    })

    // Name-only and still active: same name, no account, no email.
    expect(await row(memberId)).toMatchObject({
      user_id: null,
      email: null,
      removed_at: null,
      display_name: 'Kim',
    })
    // The ledger still adds up, with the debt on the name-only row.
    expect(await nets(g.group_id)).toEqual(before)
    // The leaver can't see the group any more; the owner sees Kim unlinked.
    expect(await groupIds(who)).not.toContain(g.group_id)
    expect((await snapshot(who, g.group_id)).body).toBeNull()
    const seen = (await snapshot(owner, g.group_id)).body as {
      members: { id: string; user_id: string | null; removed: boolean }[]
    }
    expect(seen.members.find((m) => m.id === memberId)).toMatchObject({
      user_id: null,
    })
  })

  it('leaves a settled-up member the same way', async () => {
    const { who, g, memberId } = await linkedGroup()
    const res = await leave(who, g.group_id, await revision(g.group_id))
    expect(res.status).toBe(200)
    expect((await row(memberId)).user_id).toBeNull()
  })

  it('the name-only row stays usable: the owner settles its debt', async () => {
    const { owner, who, g, memberId } = await linkedGroup()
    await kimOwes(owner, g, memberId)
    expect(
      (await leave(who, g.group_id, await revision(g.group_id))).status,
    ).toBe(200)
    const paid = await recordSettlement(owner, {
      p_group_id: g.group_id,
      p_request_id: randomUUID(),
      p_from_member: memberId,
      p_to_member: g.member_id,
      p_amount_minor: '5000',
      p_currency: 'USD',
      p_occurred_on: new Date().toISOString().slice(0, 10),
    })
    expect(paid.status).toBe(200)
    expect((await nets(g.group_id)).get(memberId)).toBe(0n)
  })

  it('the next claim does not relink; only the owner re-adding the email does', async () => {
    const { owner, who, g, memberId } = await linkedGroup()
    expect(
      (await leave(who, g.group_id, await revision(g.group_id))).status,
    ).toBe(200)
    expect((await rpc(who, 'claim_member_links', {})).body).toEqual([])
    expect(await groupIds(who)).not.toContain(g.group_id)

    const set = await rpc(owner, 'set_member_email', {
      p_group_id: g.group_id,
      p_request_id: randomUUID(),
      p_member_id: memberId,
      p_email: who.email,
    })
    expect(set.status).toBe(200)
    expect((await rpc(who, 'claim_member_links', {})).body).toEqual([
      { group_id: g.group_id, group_name: 'Ski trip', member_id: memberId },
    ])
    expect((await row(memberId)).user_id).toBe(who.id)
  })

  it('clears an email even on a linked row, so nothing can relink it', async () => {
    // The claim already clears the email when it links, and
    // set_member_email refuses a linked row: only a direct write (as the
    // table owner) puts one there. Leaving clears it anyway.
    const { who, g, memberId } = await linkedGroup()
    await pool.query('update public.members set email = $2 where id = $1', [
      memberId,
      who.email,
    ])
    expect(
      (await leave(who, g.group_id, await revision(g.group_id))).status,
    ).toBe(200)
    expect((await row(memberId)).email).toBeNull()
    expect((await rpc(who, 'claim_member_links', {})).body).toEqual([])
  })

  it('a retry after leaving replays, with no second bump', async () => {
    const { who, g } = await linkedGroup()
    const rev = await revision(g.group_id)
    const key = randomUUID()
    const first = await leave(who, g.group_id, rev, key)
    expect(first.status).toBe(200)
    const again = await leave(who, g.group_id, rev, key)
    expect(again.status).toBe(200)
    expect(again.body).toEqual({
      ...(first.body as LeaveResult),
      replayed: true,
    })
    expect(await revision(g.group_id)).toBe(
      (first.body as LeaveResult).ledger_revision,
    )
  })

  it('only an exact match replays before the membership check', async () => {
    const { who, g } = await linkedGroup()
    const rev = await revision(g.group_id)
    const key = randomUUID()
    expect((await leave(who, g.group_id, rev, key)).status).toBe(200)
    // The same key, another revision: no replay, and once they've left,
    // the membership check answers.
    const res = await leave(who, g.group_id, (BigInt(rev) + 5n).toString(), key)
    expectError(res, '42501', 'NOT_A_MEMBER')

    // Still a member: their own receipt for another operation under the
    // key is a conflict, not a leave.
    const other = await linkedGroup()
    const saveKey = randomUUID()
    const saved = await saveExpense(other.who, {
      p_group_id: other.g.group_id,
      p_request_id: saveKey,
      p_amount_minor: '1000',
      p_currency: 'USD',
      p_payer_member_id: other.memberId,
      p_participant_ids: [other.memberId, other.g.member_id],
      p_occurred_on: new Date().toISOString().slice(0, 10),
      p_category_id: await otherCategory(),
      p_description: 'Taxi',
    })
    expect(saved.status).toBe(200)
    const clash = await leave(
      other.who,
      other.g.group_id,
      await revision(other.g.group_id),
      saveKey,
    )
    expect(clash.status).toBe(409)
    expectError(clash, '23505', 'IDEMPOTENCY_CONFLICT')
    expect((await row(other.memberId)).user_id).toBe(other.who.id)
  })

  it("someone else's key: a stranger gets NOT_A_MEMBER, a member a conflict", async () => {
    const { owner, who, g } = await linkedGroup()
    const rev = await revision(g.group_id)
    const key = randomUUID()
    expect((await leave(who, g.group_id, rev, key)).status).toBe(200)
    // Nothing about the receipt reaches a non-member.
    const stranger = await permanentUser()
    expectError(
      await leave(stranger, g.group_id, rev, key),
      '42501',
      'NOT_A_MEMBER',
    )
    // A member reusing it (the hash names the actor) is refused, not replayed.
    const res = await leave(owner, g.group_id, rev, key)
    expect(res.status).toBe(409)
    expectError(res, '23505', 'IDEMPOTENCY_CONFLICT')
  })

  it('the owner gets OWNER_CANNOT_LEAVE and nothing changes', async () => {
    const owner = await permanentUser()
    const g = await newGroup(owner)
    const rev = await revision(g.group_id)
    const res = await leave(owner, g.group_id, rev)
    expect(res.status).toBe(400)
    expectError(res, '22023', 'OWNER_CANNOT_LEAVE')
    expect((await row(g.member_id)).user_id).toBe(owner.id)
    expect(await revision(g.group_id)).toBe(rev)
  })

  it('a stale revision is STALE_REVISION with the current one', async () => {
    const { owner, who, g, memberId } = await linkedGroup()
    const rev = await revision(g.group_id)
    await kimOwes(owner, g, memberId)
    const res = await leave(who, g.group_id, rev)
    expect(res.status).toBe(400)
    expect(res.body).toMatchObject({
      code: '22023',
      message: 'STALE_REVISION',
      details: await revision(g.group_id),
    })
    expect((await row(memberId)).user_id).toBe(who.id)
  })

  it('refuses strangers, removed members, bad input and no session', async () => {
    const { owner, who, g, memberId } = await linkedGroup()
    const rev = await revision(g.group_id)
    expectError(
      await leave(await permanentUser(), g.group_id, rev),
      '42501',
      'NOT_A_MEMBER',
    )
    expectError(await leave(who, g.group_id, '01'), '22023', 'INVALID_REVISION')
    expectError(await leave(who, g.group_id, '-1'), '22023', 'INVALID_REVISION')
    const missing = await rpc(who, 'leave_group', {
      p_group_id: g.group_id,
      p_request_id: null,
      p_expected_revision: rev,
    })
    expect(pgError(missing)).toMatchObject({ message: 'NULL_INPUT' })
    expect((await leave(null, g.group_id, rev)).status).toBeGreaterThanOrEqual(
      400,
    )

    // A removed linked member has already lost access.
    const removed = await rpc(owner, 'remove_member', {
      p_group_id: g.group_id,
      p_request_id: randomUUID(),
      p_member_id: memberId,
    })
    expect(removed.status).toBe(200)
    expectError(
      await leave(who, g.group_id, await revision(g.group_id)),
      '42501',
      'NOT_A_MEMBER',
    )
    expect((await row(memberId)).user_id).toBe(who.id)
  })

  it('waits for the group lock, then checks the revision the write made', async () => {
    const { owner, who, g, memberId } = await linkedGroup()
    const rev = await revision(g.group_id)
    const tx = await userTransaction(owner)
    let leaving: ReturnType<typeof leave> | undefined
    try {
      await tx.save({
        p_group_id: g.group_id,
        p_request_id: randomUUID(),
        p_amount_minor: '10000',
        p_currency: 'USD',
        p_payer_member_id: g.member_id,
        p_participant_ids: [g.member_id, memberId],
        p_occurred_on: new Date().toISOString().slice(0, 10),
        p_category_id: await otherCategory(),
        p_description: 'Held',
      })
      leaving = leave(who, g.group_id, rev)
      const waiting = await blockedOnAdvisoryLock('leave_group')
      expect(waiting).toBe(true)
      await tx.done('commit')
    } catch (e) {
      await tx.done('rollback').catch(() => {})
      throw e
    }
    const res = await leaving!
    expectError(res, '22023', 'STALE_REVISION')
    expect((await row(memberId)).user_id).toBe(who.id)
  })
})

// GPT on #155: a pending invite to the leaver's address elsewhere in the
// group would link them straight back on their next claim (the redirect
// to /groups runs one). Leaving cancels it.
describe('leave_group cancels a pending invite to the leaver', () => {
  /** Kai linked to one row, and a second row invited at Kai's address. */
  async function invitedTwice() {
    const linked = await linkedGroup()
    const added = await rpc(linked.owner, 'add_member', {
      p_group_id: linked.g.group_id,
      p_request_id: randomUUID(),
      p_name: 'Kai again',
      p_avatar_color: '#14B8A6',
      p_email: linked.who.email,
    })
    expect(added.status).toBe(200)
    const second = (added.body as { member_id: string }).member_id
    // The claim skips it while Kai is in the group: the invite stays.
    expect((await rpc(linked.who, 'claim_member_links', {})).body).toEqual([])
    expect((await row(second)).email).toBe(linked.who.email)
    return { ...linked, second }
  }

  it('the claim after leaving (the /groups redirect) links nothing', async () => {
    const { who, g, second } = await invitedTwice()
    const before = BigInt(await revision(g.group_id))
    const res = await leave(who, g.group_id, before.toString())
    expect(res.status).toBe(200)
    // One bump for the leave and the cancelled invite together.
    expect(BigInt(await revision(g.group_id))).toBe(before + 1n)
    expect(await row(second)).toMatchObject({ user_id: null, email: null })
    expect((await rpc(who, 'claim_member_links', {})).body).toEqual([])
    expect(await groupIds(who)).not.toContain(g.group_id)
  })

  it('a claim waiting on the group lock links nothing once the leave commits', async () => {
    const { who, g, second } = await invitedTwice()
    const tx = await userTransaction(who)
    let claiming: ReturnType<typeof rpc> | undefined
    try {
      await tx.query('select public.leave_group($1, $2, $3)', [
        g.group_id,
        randomUUID(),
        await revision(g.group_id),
      ])
      claiming = rpc(who, 'claim_member_links', {})
      expect(await blockedOnAdvisoryLock('claim_member_links')).toBe(true)
      await tx.done('commit')
    } catch (e) {
      await tx.done('rollback').catch(() => {})
      throw e
    }
    expect((await claiming!).body).toEqual([])
    expect(await row(second)).toMatchObject({ user_id: null, email: null })
    expect(await groupIds(who)).not.toContain(g.group_id)
  })

  it('leaves invites to other addresses and other groups alone', async () => {
    const { owner, who, g } = await invitedTwice()
    const otherAddress = `other-${randomUUID()}@example.test`
    const kept = await rpc(owner, 'add_member', {
      p_group_id: g.group_id,
      p_request_id: randomUUID(),
      p_name: 'Someone else',
      p_avatar_color: '#14B8A6',
      p_email: otherAddress,
    })
    expect(kept.status).toBe(200)
    const elsewhere = await newGroup(owner, { p_name: 'Elsewhere' })
    const there = await rpc(owner, 'add_member', {
      p_group_id: elsewhere.group_id,
      p_request_id: randomUUID(),
      p_name: 'Kai',
      p_avatar_color: '#14B8A6',
      p_email: who.email,
    })
    expect(there.status).toBe(200)
    expect(
      (await leave(who, g.group_id, await revision(g.group_id))).status,
    ).toBe(200)
    expect(
      (await row((kept.body as { member_id: string }).member_id)).email,
    ).toBe(otherAddress)
    // The invite in another group still links, as an owner intended.
    expect((await rpc(who, 'claim_member_links', {})).body).toEqual([
      {
        group_id: elsewhere.group_id,
        group_name: 'Elsewhere',
        member_id: (there.body as { member_id: string }).member_id,
      },
    ])
  })
})
