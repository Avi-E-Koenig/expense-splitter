// Editing and deleting ledger rows (#11) as real users through the API:
// update_expense, delete_expense and delete_settlement on the ledger write
// contract. Any active linked member may edit or delete, not only the
// creator. Optimistic concurrency on expenses.version (VERSION_CONFLICT,
// HTTP 409); EXPENSE_NOT_FOUND / SETTLEMENT_NOT_FOUND (HTTP 404) also for
// another group's ids. A replay is answered before the version and
// not-found checks. A removed member stays allowed on an expense they were
// already on, and is never newly added.
import { randomUUID } from 'node:crypto'
import { anonymousUser, permanentUser, type ApiResult, type User } from './api'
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
  pgError,
  recordSettlement,
  saveExpense,
  seededGroup,
  snapshot,
  userTransaction,
  waitsOnAdvisoryLock,
  type SaveResult,
} from './ledger'
import { pool } from './pool'

type UpdateResult = SaveResult & { version: number }
type DeleteResult = { replayed: boolean; ledger_revision: string } & (
  { expense_id: string } | { settlement_id: string }
)

const today = () => new Date().toISOString().slice(0, 10)

describe('expense edits and deletes', () => {
  let owner: User
  let member: User
  let stranger: User
  let g: CreateResult
  /** Unlinked members: a (later removed in some tests), b, c. */
  let a: string
  let b: string
  let c: string

  beforeAll(async () => {
    ;[owner, member, stranger] = await Promise.all([
      permanentUser(),
      permanentUser(),
      permanentUser(),
    ])
    g = await newGroup(owner)
    const linked = await addMember(owner, g.group_id, 'Mem')
    await pool.query(`update public.members set user_id = $1 where id = $2`, [
      member.id,
      linked,
    ])
    a = await addMember(owner, g.group_id, 'Ana')
    b = await addMember(owner, g.group_id, 'Ben')
    c = await addMember(owner, g.group_id, 'Cy')
  })

  /** A fresh expense by the owner: 100.00 paid by the owner, owner + a + b. */
  async function newExpense(over: Record<string, unknown> = {}) {
    const res = await saveExpense(owner, {
      p_group_id: g.group_id,
      p_request_id: randomUUID(),
      p_amount_minor: '10000',
      p_currency: 'USD',
      p_payer_member_id: g.member_id,
      p_participant_ids: [g.member_id, a, b],
      p_occurred_on: today(),
      p_category_id: await otherCategory(),
      p_description: 'Dinner',
      ...over,
    })
    expect(res.status).toBe(200)
    return (res.body as SaveResult).expense_id
  }

  async function editArgs(
    expenseId: string,
    version: number,
    over: Record<string, unknown> = {},
  ) {
    return {
      p_group_id: g.group_id,
      p_expense_id: expenseId,
      p_expected_version: version,
      p_request_id: randomUUID(),
      p_amount_minor: '9000',
      p_currency: 'USD',
      p_payer_member_id: g.member_id,
      p_participant_ids: [g.member_id, a],
      p_occurred_on: today(),
      p_category_id: await otherCategory(),
      p_description: 'Dinner, corrected',
      p_notes: null,
      ...over,
    }
  }

  const update = async (
    who: User | null,
    expenseId: string,
    version: number,
    over: Record<string, unknown> = {},
  ) => rpc(who, 'update_expense', await editArgs(expenseId, version, over))

  const deleteExpense = (
    who: User | null,
    expenseId: string,
    version: number,
    over: Record<string, unknown> = {},
  ) =>
    rpc(who, 'delete_expense', {
      p_group_id: g.group_id,
      p_expense_id: expenseId,
      p_expected_version: version,
      p_request_id: randomUUID(),
      ...over,
    })

  const deleteSettlement = (
    who: User | null,
    settlementId: string,
    over: Record<string, unknown> = {},
  ) =>
    rpc(who, 'delete_settlement', {
      p_group_id: g.group_id,
      p_settlement_id: settlementId,
      p_request_id: randomUUID(),
      ...over,
    })

  async function expenseRow(id: string) {
    const { rows } = await pool.query<{
      version: number
      amount_minor: string
      description: string
      payer_member_id: string
      fx_rate: string
      fx_source: string
      group_amount_minor: string
      updated_at: Date
    }>(
      `select version, amount_minor::text, description, payer_member_id,
              fx_rate::text, fx_source, group_amount_minor::text, updated_at
         from public.expenses where id = $1`,
      [id],
    )
    return rows[0]
  }

  async function splitsOf(id: string) {
    const { rows } = await pool.query<{ member_id: string; owed: string }>(
      `select member_id, owed_minor::text as owed from public.expense_splits
        where expense_id = $1 order by member_id`,
      [id],
    )
    return rows
  }

  /** A second group the caller also belongs to, with its own expense. */
  async function foreignExpense(): Promise<string> {
    const other = await newGroup(owner)
    const res = await saveExpense(owner, {
      p_group_id: other.group_id,
      p_request_id: randomUUID(),
      p_amount_minor: '500',
      p_currency: 'USD',
      p_payer_member_id: other.member_id,
      p_participant_ids: [other.member_id],
      p_occurred_on: today(),
      p_category_id: await otherCategory(),
      p_description: 'Elsewhere',
    })
    expect(res.status).toBe(200)
    return (res.body as SaveResult).expense_id
  }

  function expectStatus(res: ApiResult, status: number, message: string) {
    expect(res.status).toBe(status)
    expect(pgError(res).message).toBe(message)
  }

  describe('update_expense', () => {
    it('any linked member edits, not only the creator: splits, version and revision move', async () => {
      const id = await newExpense()
      const before = BigInt(await revision(g.group_id))
      const old = await expenseRow(id)
      const res = await update(member, id, 1)
      expect(res.status).toBe(200)
      const r = res.body as UpdateResult
      expect(r).toMatchObject({
        expense_id: id,
        replayed: false,
        version: 2,
        ledger_revision: String(before + 1n),
        currency: 'USD',
        amount_minor: '9000',
        group_amount_minor: '9000',
      })
      expect(r.shares.map((s) => s.owed_minor).sort()).toEqual(['4500', '4500'])
      const row = await expenseRow(id)
      expect(row).toMatchObject({
        version: 2,
        amount_minor: '9000',
        description: 'Dinner, corrected',
      })
      expect(row!.updated_at.getTime()).toBeGreaterThanOrEqual(
        old!.updated_at.getTime(),
      )
      expect((await splitsOf(id)).map((s) => s.member_id).sort()).toEqual(
        [g.member_id, a].sort(),
      )
    })

    it('VERSION_CONFLICT (409) with the current version, after another edit', async () => {
      const id = await newExpense()
      expect((await update(owner, id, 1)).status).toBe(200)
      const res = await update(member, id, 1)
      expectStatus(res, 409, 'VERSION_CONFLICT')
      expect(pgError(res)).toMatchObject({ code: 'PT409' })
      expect((res.body as { details?: string }).details).toBe('2')
      expect((await expenseRow(id))!.version).toBe(2)
    })

    it('EXPENSE_NOT_FOUND (404) for an unknown id and for another group of mine', async () => {
      expectStatus(
        await update(owner, randomUUID(), 1),
        404,
        'EXPENSE_NOT_FOUND',
      )
      const elsewhere = await foreignExpense()
      expectStatus(await update(owner, elsewhere, 1), 404, 'EXPENSE_NOT_FOUND')
    })

    it('NOT_A_MEMBER for a stranger, even with a real id', async () => {
      const id = await newExpense()
      expectError(await update(stranger, id, 1), '42501', 'NOT_A_MEMBER')
    })

    it('a retry replays its result, even once the version has moved on', async () => {
      const id = await newExpense()
      const args = await editArgs(id, 1)
      const first = await rpc(owner, 'update_expense', args)
      expect(first.status).toBe(200)
      expect((await update(member, id, 2)).status).toBe(200)
      const again = await rpc(owner, 'update_expense', args)
      expect(again.status).toBe(200)
      expect(again.body).toEqual({
        ...(first.body as UpdateResult),
        replayed: true,
      })
      expect((await expenseRow(id))!.version).toBe(3)
    })

    it('a retry replays after the expense was deleted', async () => {
      const id = await newExpense()
      const args = await editArgs(id, 1)
      const first = await rpc(owner, 'update_expense', args)
      expect((await deleteExpense(owner, id, 2)).status).toBe(200)
      const again = await rpc(owner, 'update_expense', args)
      expect(again.status).toBe(200)
      expect((again.body as UpdateResult).replayed).toBe(true)
      expect((again.body as UpdateResult).version).toBe(
        (first.body as UpdateResult).version,
      )
    })

    it('IDEMPOTENCY_CONFLICT for one request id with a different edit', async () => {
      const id = await newExpense()
      const args = await editArgs(id, 1)
      expect((await rpc(owner, 'update_expense', args)).status).toBe(200)
      const res = await rpc(owner, 'update_expense', {
        ...args,
        p_description: 'Something else',
      })
      expectStatus(res, 409, 'IDEMPOTENCY_CONFLICT')
      expect(pgError(res)).toMatchObject({ code: '23505' })
    })

    it.each([
      ['DESCRIPTION_INVALID', { p_description: ' \t ' }],
      ['INVALID_AMOUNT', { p_amount_minor: '0' }],
      ['CATEGORY_NOT_IN_GROUP', { p_category_id: randomUUID() }],
      ['PARTICIPANTS_INVALID', { p_participant_ids: [] }],
      ['FX_RATE_REQUIRED', { p_currency: 'EUR' }],
    ])('%s, as save_expense reports it', async (message, over) => {
      const id = await newExpense()
      const res = await update(owner, id, 1, over)
      expect(pgError(res).message).toBe(message)
      expect((await expenseRow(id))!.version).toBe(1)
    })

    it('NULL_INPUT for a missing expected version', async () => {
      const id = await newExpense()
      expectError(
        await update(owner, id, 1, { p_expected_version: null }),
        '22004',
        'NULL_INPUT',
      )
    })

    describe('removed members', () => {
      let id: string

      beforeAll(async () => {
        // a is on the expense and then removed; c never was, then removed.
        id = await newExpense()
        await pool.query(
          `update public.members set removed_at = now() where id = any ($1)`,
          [[a, c]],
        )
      })

      afterAll(async () => {
        await pool.query(
          `update public.members set removed_at = null where id = any ($1)`,
          [[a, c]],
        )
      })

      it('keeps one already on the expense', async () => {
        const v = (await expenseRow(id))!.version
        const res = await update(owner, id, v, {
          p_participant_ids: [g.member_id, a, b],
        })
        expect(res.status).toBe(200)
      })

      it('lets one already on the expense become its payer', async () => {
        const v = (await expenseRow(id))!.version
        const res = await update(owner, id, v, {
          p_payer_member_id: a,
          p_participant_ids: [g.member_id, a, b],
        })
        expect(res.status).toBe(200)
        expect((await expenseRow(id))!.payer_member_id).toBe(a)
      })

      it('never adds one who was not on it, as participant or payer', async () => {
        const v = (await expenseRow(id))!.version
        expect(
          pgError(
            await update(owner, id, v, {
              p_participant_ids: [g.member_id, b, c],
            }),
          ).message,
        ).toBe('PARTICIPANTS_INVALID')
        expect(
          pgError(
            await update(owner, id, v, {
              p_payer_member_id: c,
              p_participant_ids: [g.member_id, b],
            }),
          ).message,
        ).toBe('PAYER_NOT_MEMBER')
        expect((await expenseRow(id))!.version).toBe(v)
      })
    })

    it('a same-currency edit keeps the stored rate snapshot', async () => {
      const user = await anonymousUser()
      const f = await seededGroup(user, 'grp_japan_2024')
      const { rows } = await pool.query<{ id: string; payer: string }>(
        `select id, payer_member_id as payer from public.expenses
          where group_id = $1 and currency = 'JPY' and split_type = 'equal'
          limit 1`,
        [f.groupId],
      )
      const e = rows[0]!
      const before = await expenseRow(e.id)
      const res = await rpc(user, 'update_expense', {
        p_group_id: f.groupId,
        p_expense_id: e.id,
        p_expected_version: before!.version,
        p_request_id: randomUUID(),
        p_amount_minor: '3000',
        p_currency: 'JPY',
        p_payer_member_id: e.payer,
        p_participant_ids: f.members.map((m) => m.id),
        p_occurred_on: today(),
        p_category_id: await otherCategory(),
        p_description: 'Ramen',
      })
      expect(res.status).toBe(200)
      const after = await expenseRow(e.id)
      expect(after).toMatchObject({
        fx_rate: before!.fx_rate,
        fx_source: before!.fx_source,
        // 3000 JPY × 0.0067 = 20.10 USD
        group_amount_minor: '2010',
      })
      expect((res.body as UpdateResult).group_amount_minor).toBe('2010')
    })
  })

  it('SPLIT_TYPE_NOT_EDITABLE (400) for a non-equal expense until #10; its splits stay', async () => {
    const user = await anonymousUser()
    const f = await seededGroup(user, 'grp_apt_4b')
    const { rows } = await pool.query<{ id: string; payer: string }>(
      `select id, payer_member_id as payer from public.expenses
        where group_id = $1 and split_type = 'exact' limit 1`,
      [f.groupId],
    )
    const e = rows[0]!
    const splitsBefore = await pool.query(
      `select member_id, input_value::text, share_minor::text, owed_minor::text
         from public.expense_splits where expense_id = $1 order by member_id`,
      [e.id],
    )
    const before = await expenseRow(e.id)
    const res = await rpc(user, 'update_expense', {
      p_group_id: f.groupId,
      p_expense_id: e.id,
      p_expected_version: before!.version,
      p_request_id: randomUUID(),
      p_amount_minor: '1000',
      p_currency: f.currency,
      p_payer_member_id: e.payer,
      p_participant_ids: f.members.map((m) => m.id),
      p_occurred_on: today(),
      p_category_id: await otherCategory(),
      p_description: 'Rent',
    })
    expectStatus(res, 400, 'SPLIT_TYPE_NOT_EDITABLE')
    expect(await expenseRow(e.id)).toEqual(before)
    expect(
      (
        await pool.query(
          `select member_id, input_value::text, share_minor::text, owed_minor::text
             from public.expense_splits where expense_id = $1 order by member_id`,
          [e.id],
        )
      ).rows,
    ).toEqual(splitsBefore.rows)
    // Deleting one is still allowed.
    expect(
      (
        await rpc(user, 'delete_expense', {
          p_group_id: f.groupId,
          p_expense_id: e.id,
          p_expected_version: before!.version,
          p_request_id: randomUUID(),
        })
      ).status,
    ).toBe(200)
  })

  describe('delete_expense', () => {
    it('any linked member deletes it: splits gone, revision moves', async () => {
      const id = await newExpense()
      const before = BigInt(await revision(g.group_id))
      const res = await deleteExpense(member, id, 1)
      expect(res.status).toBe(200)
      expect(res.body).toEqual({
        expense_id: id,
        replayed: false,
        ledger_revision: String(before + 1n),
      })
      expect(await expenseRow(id)).toBeUndefined()
      expect(await splitsOf(id)).toEqual([])
    })

    it('VERSION_CONFLICT after an edit; EXPENSE_NOT_FOUND once gone or elsewhere', async () => {
      const id = await newExpense()
      expect((await update(owner, id, 1)).status).toBe(200)
      expectStatus(await deleteExpense(owner, id, 1), 409, 'VERSION_CONFLICT')
      expect((await deleteExpense(owner, id, 2)).status).toBe(200)
      expectStatus(await deleteExpense(owner, id, 2), 404, 'EXPENSE_NOT_FOUND')
      const elsewhere = await foreignExpense()
      expectStatus(
        await deleteExpense(owner, elsewhere, 1),
        404,
        'EXPENSE_NOT_FOUND',
      )
    })

    it('a retry replays after the delete', async () => {
      const id = await newExpense()
      const requestId = randomUUID()
      const first = await deleteExpense(owner, id, 1, {
        p_request_id: requestId,
      })
      const again = await deleteExpense(owner, id, 1, {
        p_request_id: requestId,
      })
      expect(again.status).toBe(200)
      expect(again.body).toEqual({
        ...(first.body as DeleteResult),
        replayed: true,
      })
    })

    it('NOT_A_MEMBER for a stranger', async () => {
      const id = await newExpense()
      expectError(await deleteExpense(stranger, id, 1), '42501', 'NOT_A_MEMBER')
    })

    it('may leave a settlement above the new net; the snapshot shows the balances', async () => {
      // Its own group so the nets are exact: Bo owes 50.00, settles it, then
      // the expense goes. Bo is now owed 50.00 back.
      const own = await newGroup(owner)
      const bo = await addMember(owner, own.group_id, 'Bo')
      const saved = await saveExpense(owner, {
        p_group_id: own.group_id,
        p_request_id: randomUUID(),
        p_amount_minor: '10000',
        p_currency: 'USD',
        p_payer_member_id: own.member_id,
        p_participant_ids: [own.member_id, bo],
        p_occurred_on: today(),
        p_category_id: await otherCategory(),
        p_description: 'Hotel',
      })
      const id = (saved.body as SaveResult).expense_id
      expect(
        (
          await recordSettlement(owner, {
            p_group_id: own.group_id,
            p_request_id: randomUUID(),
            p_from_member: bo,
            p_to_member: own.member_id,
            p_amount_minor: '5000',
            p_currency: 'USD',
            p_occurred_on: today(),
          })
        ).status,
      ).toBe(200)
      const res = await rpc(owner, 'delete_expense', {
        p_group_id: own.group_id,
        p_expense_id: id,
        p_expected_version: 1,
        p_request_id: randomUUID(),
      })
      expect(res.status).toBe(200)
      const n = await nets(own.group_id)
      expect(n.get(bo)).toBe(5000n)
      expect(n.get(own.member_id)).toBe(-5000n)
      const snap = (await snapshot(owner, own.group_id)).body as {
        balances: { member_id: string; net_minor: string }[]
        expenses: unknown[]
      }
      expect(snap.expenses).toEqual([])
      expect(
        Object.fromEntries(
          snap.balances.map((x) => [x.member_id, x.net_minor]),
        ),
      ).toEqual({ [bo]: '5000', [own.member_id]: '-5000' })
    })
  })

  describe('delete_settlement', () => {
    async function newSettlement() {
      const res = await recordSettlement(owner, {
        p_group_id: g.group_id,
        p_request_id: randomUUID(),
        p_from_member: b,
        p_to_member: g.member_id,
        p_amount_minor: '100',
        p_currency: 'USD',
        p_occurred_on: today(),
      })
      expect(res.status).toBe(200)
      return (res.body as { settlement_id: string }).settlement_id
    }

    beforeAll(async () => {
      await newExpense() // b owes the owner, so a settlement fits.
    })

    it('any linked member deletes it; the nets go back; revision moves', async () => {
      const before = await nets(g.group_id)
      const id = await newSettlement()
      const rev = BigInt(await revision(g.group_id))
      const res = await deleteSettlement(member, id)
      expect(res.status).toBe(200)
      expect(res.body).toEqual({
        settlement_id: id,
        replayed: false,
        ledger_revision: String(rev + 1n),
      })
      expect(await nets(g.group_id)).toEqual(before)
    })

    it('SETTLEMENT_NOT_FOUND (404) once gone, unknown, or elsewhere; a retry replays', async () => {
      const id = await newSettlement()
      const requestId = randomUUID()
      const first = await deleteSettlement(owner, id, {
        p_request_id: requestId,
      })
      expect(first.status).toBe(200)
      const again = await deleteSettlement(owner, id, {
        p_request_id: requestId,
      })
      expect(again.body).toEqual({
        ...(first.body as DeleteResult),
        replayed: true,
      })
      expectStatus(
        await deleteSettlement(owner, id),
        404,
        'SETTLEMENT_NOT_FOUND',
      )
      expectStatus(
        await deleteSettlement(owner, randomUUID()),
        404,
        'SETTLEMENT_NOT_FOUND',
      )
      const live = await newSettlement()
      const other = await newGroup(owner)
      const elsewhere = await deleteSettlement(owner, live, {
        p_group_id: other.group_id,
      })
      expectStatus(elsewhere, 404, 'SETTLEMENT_NOT_FOUND')
    })

    it('NOT_A_MEMBER for a stranger', async () => {
      const id = await newSettlement()
      expectError(await deleteSettlement(stranger, id), '42501', 'NOT_A_MEMBER')
    })
  })

  describe('races, under the group lock', () => {
    /** Run an RPC as `user` inside a held transaction. */
    async function held(user: User, fn: string, args: unknown[]) {
      const tx = await userTransaction(user)
      const placeholders = args.map((_, i) => `$${i + 1}`).join(', ')
      const result = tx.query<{ r: unknown }>(
        `select public.${fn}(${placeholders}) as r`,
        args,
      )
      return { tx, result }
    }

    const editRow = async (id: string, v: number) => {
      const x = await editArgs(id, v)
      return [
        x.p_group_id,
        x.p_expense_id,
        x.p_expected_version,
        x.p_request_id,
        x.p_amount_minor,
        x.p_currency,
        x.p_payer_member_id,
        x.p_participant_ids,
        x.p_occurred_on,
        x.p_category_id,
        x.p_description,
        x.p_notes,
      ]
    }

    /**
     * A holds `first` open; B runs `second` and must wait on the group
     * lock (proved in pg_locks); A commits; B's outcome is returned.
     * Cleanup: A ends exactly once, before B, because B's rollback queues
     * behind its blocked call while A still holds the lock.
     */
    async function race(
      first: { fn: string; args: unknown[] },
      second: { fn: string; args: unknown[] },
    ): Promise<string> {
      const A = await held(owner, first.fn, first.args)
      let aEnded = false
      const endA = async (how: 'commit' | 'rollback') => {
        if (aEnded) return
        aEnded = true
        await A.tx.done(how)
      }
      try {
        await A.result
        const B = await held(member, second.fn, second.args)
        const outcome = B.result.then(
          () => 'ok',
          (e: Error) => e.message,
        )
        try {
          try {
            expect(await waitsOnAdvisoryLock(B.tx.pid)).toBe(true)
            await endA('commit')
          } finally {
            await endA('rollback').catch(() => {})
          }
          return await outcome
        } finally {
          await outcome
          await B.tx.done('rollback').catch(() => {})
        }
      } finally {
        await endA('rollback').catch(() => {})
      }
    }

    it('two edits at one version: the second waits, then VERSION_CONFLICT', async () => {
      const id = await newExpense()
      expect(
        await race(
          { fn: 'update_expense', args: await editRow(id, 1) },
          { fn: 'update_expense', args: await editRow(id, 1) },
        ),
      ).toBe('VERSION_CONFLICT')
    })

    it('an edit behind a delete: waits, then EXPENSE_NOT_FOUND', async () => {
      const id = await newExpense()
      expect(
        await race(
          {
            fn: 'delete_expense',
            args: [g.group_id, id, 1, randomUUID()],
          },
          { fn: 'update_expense', args: await editRow(id, 1) },
        ),
      ).toBe('EXPENSE_NOT_FOUND')
    })
  })

  it('an edit opened before its category was deleted gets VERSION_CONFLICT (#72)', async () => {
    const created = await rpc(owner, 'create_category', {
      p_group_id: g.group_id,
      p_request_id: randomUUID(),
      p_name: `Gone ${randomUUID().slice(0, 8)}`,
      p_icon: 'zap',
    })
    const category = (created.body as { category_id: string }).category_id
    const id = await newExpense({ p_category_id: category })
    const del = await rpc(owner, 'delete_category', {
      p_group_id: g.group_id,
      p_request_id: randomUUID(),
      p_category_id: category,
      p_expected_revision: await revision(g.group_id),
    })
    expect(del.status).toBe(200)
    const res = await update(member, id, 1, { p_category_id: category })
    expectStatus(res, 409, 'VERSION_CONFLICT')
  })

  describe('get_group_snapshot', () => {
    it('gives each expense its version as an integer', async () => {
      const id = await newExpense()
      await update(owner, id, 1)
      const snap = (await snapshot(owner, g.group_id)).body as {
        expenses: { id: string; version: number }[]
      }
      expect(snap.expenses.find((e) => e.id === id)!.version).toBe(2)
    })

    it('says ledger edits are available, in a group with no expenses too', async () => {
      const empty = await newGroup(owner)
      const snap = (await snapshot(owner, empty.group_id)).body as {
        capabilities: Record<string, unknown>
        expenses: unknown[]
      }
      expect(snap.expenses).toEqual([])
      expect(snap.capabilities).toMatchObject({ ledger_edit: true })
    })
  })
})
