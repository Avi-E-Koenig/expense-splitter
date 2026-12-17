// Split types (#10) as real users through the API: save_expense and
// update_expense take p_split_type and p_split_values (exact, percentage,
// shares), checked in lib/expenses/split-contract.ts's order, allocated
// with money.allocate on the same weights for share and owed. Equal stays
// byte-identical (no new hash keys); non-equal hashes the canonical
// weights on uuid-sorted (participant, value) pairs. The snapshot carries
// splits[].input_value and capabilities.split_types.
import { randomUUID } from 'node:crypto'
import fc from 'fast-check'
import {
  splitWeights,
  SplitError,
  type SplitRow,
  type SplitType,
} from '@/lib/expenses/split-contract'
import { allocate } from '@/lib/money/allocate'
import { anonymousUser, permanentUser, type User } from './api'
import { addMember, newGroup, rpc, type CreateResult } from './groups'
import {
  otherCategory,
  pgError,
  saveExpense,
  seededGroup,
  snapshot,
  isSaveResult,
  type SaveResult,
} from './ledger'
import { pool } from './pool'
import { body } from '../body'

const today = () => new Date().toISOString().slice(0, 10)

type Split = {
  member_id: string
  input_value: string | null
  share: string
  owed: string
}

async function splitsOf(expenseId: string): Promise<Split[]> {
  const { rows } = await pool.query<Split>(
    `select s.member_id, s.input_value::text as input_value,
            s.share_minor::text as share, s.owed_minor::text as owed
       from public.expense_splits s
       join public.members m on m.id = s.member_id
      where s.expense_id = $1 order by m.sort_order, m.id`,
    [expenseId],
  )
  return rows
}

describe('split types', () => {
  let owner: User
  let g: CreateResult
  /** The owner's member, then three unlinked ones, in sort order. */
  let ids: string[]
  let orders: Map<string, number>

  beforeAll(async () => {
    owner = await permanentUser()
    g = await newGroup(owner)
    ids = [g.member_id]
    for (const name of ['Ana', 'Ben', 'Cy']) {
      ids.push(await addMember(owner, g.group_id, name))
    }
    const { rows } = await pool.query<{ id: string; sort_order: number }>(
      `select id, sort_order from public.members where group_id = $1`,
      [g.group_id],
    )
    orders = new Map(rows.map((r) => [r.id, r.sort_order]))
  })

  async function args(over: Record<string, unknown> = {}) {
    return {
      p_group_id: g.group_id,
      p_request_id: randomUUID(),
      p_amount_minor: '10000',
      p_currency: 'USD',
      p_payer_member_id: ids[0],
      p_participant_ids: ids.slice(0, 3),
      p_occurred_on: today(),
      p_category_id: await otherCategory(),
      p_description: 'Split',
      ...over,
    }
  }

  async function save(over: Record<string, unknown> = {}) {
    return saveExpense(owner, await args(over))
  }

  async function saved(over: Record<string, unknown> = {}) {
    return body('saved', await save(over), isSaveResult)
  }

  describe('save_expense', () => {
    it('exact: the values are the shares; input_value in major units', async () => {
      const r = await saved({
        p_split_type: 'exact',
        p_split_values: ['1250', '0', '8750'],
      })
      expect(await splitsOf(r.expense_id)).toEqual([
        {
          member_id: ids[0],
          input_value: '12.50',
          share: '1250',
          owed: '1250',
        },
        { member_id: ids[1], input_value: '0.00', share: '0', owed: '0' },
        {
          member_id: ids[2],
          input_value: '87.50',
          share: '8750',
          owed: '8750',
        },
      ])
      const { rows } = await pool.query(
        `select split_type from public.expenses where id = $1`,
        [r.expense_id],
      )
      expect(rows[0].split_type).toBe('exact')
    })

    it('percentage: basis points as weights; input_value as typed', async () => {
      const r = await saved({
        p_amount_minor: '1000',
        p_split_type: 'percentage',
        p_split_values: ['33.3', '33.35', '33.35'],
      })
      const s = await splitsOf(r.expense_id)
      expect(s.map((x) => x.input_value)).toEqual(['33.3', '33.35', '33.35'])
      expect(s.reduce((t, x) => t + BigInt(x.share), 0n)).toBe(1000n)
      expect(s.map((x) => x.share)).toEqual(
        expectedShares('percentage', 1000n, ['33.3', '33.35', '33.35']),
      )
    })

    it('shares: a zero-weight member stays a participant with 0', async () => {
      const r = await saved({
        p_participant_ids: ids,
        p_split_type: 'shares',
        p_split_values: ['1', '2', '0', '1'],
      })
      const s = await splitsOf(r.expense_id)
      expect(s).toHaveLength(4)
      expect(s.map((x) => [x.input_value, x.share])).toEqual([
        ['1', '2500'],
        ['2', '5000'],
        ['0', '0'],
        ['1', '2500'],
      ])
    })

    it.each([
      ['JPY', '1250', '1250'],
      ['KWD', '1250', '1.250'],
    ])('exact input_value in %s is %s minor → %s', async (ccy, v, shown) => {
      const grp = await newGroup(owner, { p_currency: ccy })
      const res = await saveExpense(owner, {
        p_group_id: grp.group_id,
        p_request_id: randomUUID(),
        p_amount_minor: v,
        p_currency: ccy,
        p_payer_member_id: grp.member_id,
        p_participant_ids: [grp.member_id],
        p_occurred_on: today(),
        p_category_id: await otherCategory(),
        p_description: 'Local',
        p_split_type: 'exact',
        p_split_values: [v],
      })
      expect(res.status).toBe(200)
      const s = await splitsOf((res.body as SaveResult).expense_id)
      expect(s[0]!.input_value).toBe(shown)
    })

    it('an old-shape call (no split arguments) through PostgREST is equal', async () => {
      const r = await saved()
      const s = await splitsOf(r.expense_id)
      expect(s.map((x) => [x.input_value, x.share])).toEqual([
        [null, '3334'],
        [null, '3333'],
        [null, '3333'],
      ])
    })

    describe('refusals, in the contract order, before the lock and replay', () => {
      it.each<
        [
          string,
          Record<string, unknown>,
          string,
          (() => string) | string | null,
        ]
      >([
        [
          'an unknown type',
          { p_split_type: 'halves', p_split_values: ['1', '1', '1'] },
          'SPLIT_TYPE_INVALID',
          null,
        ],
        [
          'equal with values',
          { p_split_type: 'equal', p_split_values: ['1', '1', '1'] },
          'SPLIT_VALUES_INVALID',
          'length',
        ],
        [
          'non-equal without values',
          { p_split_type: 'shares' },
          'SPLIT_VALUES_INVALID',
          'length',
        ],
        [
          'too few values',
          { p_split_type: 'shares', p_split_values: ['1', '1'] },
          'SPLIT_VALUES_INVALID',
          'length',
        ],
        [
          'a null value',
          { p_split_type: 'shares', p_split_values: ['1', null, '1'] },
          'SPLIT_VALUES_INVALID',
          'length',
        ],
        [
          'a bad exact value',
          { p_split_type: 'exact', p_split_values: ['10000', '01', 'x'] },
          'SPLIT_VALUES_INVALID',
          () => ids[1]!,
        ],
        [
          'a percentage with 3 decimals',
          { p_split_type: 'percentage', p_split_values: ['100', '0', '0.001'] },
          'SPLIT_VALUES_INVALID',
          () => ids[2]!,
        ],
        [
          'one percentage over 100, before the total',
          { p_split_type: 'percentage', p_split_values: ['0', '100.01', '0'] },
          'SPLIT_VALUES_INVALID',
          () => ids[1]!,
        ],
        [
          'too many values',
          { p_split_type: 'shares', p_split_values: ['1', '1', '1', '1'] },
          'SPLIT_VALUES_INVALID',
          'length',
        ],
        [
          'shares over 1000',
          { p_split_type: 'shares', p_split_values: ['1001', '1', '1'] },
          'SPLIT_VALUES_INVALID',
          () => ids[0]!,
        ],
        [
          'exact not summing',
          { p_split_type: 'exact', p_split_values: ['5000', '4000', '999'] },
          'EXACT_SUM_MISMATCH',
          '9999',
        ],
        [
          'percent not 100',
          { p_split_type: 'percentage', p_split_values: ['50', '25', '24.99'] },
          'PERCENT_NOT_100',
          '9999',
        ],
        [
          'all zero shares',
          { p_split_type: 'shares', p_split_values: ['0', '0', '0'] },
          'ZERO_TOTAL_WEIGHT',
          null,
        ],
        [
          'all zero percent',
          { p_split_type: 'percentage', p_split_values: ['0', '0', '0'] },
          'PERCENT_NOT_100',
          '0',
        ],
      ])('%s', async (_l, over, message, detail) => {
        const res = await save(over)
        expect(res.status).toBe(400)
        expect(pgError(res)).toMatchObject({ code: '22023', message })
        const want = typeof detail === 'function' ? detail() : detail
        expect((res.body as { details: string | null }).details).toBe(want)
      })

      it('names the first bad value in input order, not sorted order', async () => {
        // Both bad, sent in DESCENDING uuid order: validating after a sort
        // would name the other one.
        const [low, high] = [ids[1]!, ids[2]!].sort()
        const res = await save({
          p_participant_ids: [high, low],
          p_split_type: 'shares',
          p_split_values: ['x', 'y'],
        })
        expect(res.body).toMatchObject({
          message: 'SPLIT_VALUES_INVALID',
          details: high,
        })
      })

      it('a split refusal wins over a replay of the same request id', async () => {
        const a = await args({
          p_split_type: 'shares',
          p_split_values: ['1', '1', '1'],
        })
        expect((await saveExpense(owner, a)).status).toBe(200)
        const res = await saveExpense(owner, {
          ...a,
          p_split_values: ['0', '0', '0'],
        })
        expect(pgError(res).message).toBe('ZERO_TOTAL_WEIGHT')
      })
    })

    describe('the request hash', () => {
      it('equal: byte-identical to the pre-#10 v1 hash', async () => {
        const a = await args({ p_notes: 'n' })
        const res = await saveExpense(owner, a)
        expect(res.status).toBe(200)
        const { rows } = await pool.query<{ stored: string; old: string }>(
          `select e.request_hash as stored,
                  encode(sha256(convert_to(jsonb_build_object(
                    'op', 'save_expense', 'v', 1, 'actor', $2::uuid,
                    'group', $3::uuid, 'amount', $4::text, 'currency', $5::text,
                    'payer', $6::uuid,
                    'participants', (select to_jsonb(array_agg(distinct x order by x))
                                       from unnest($7::uuid[]) x),
                    'occurred_on', to_char($8::date, 'YYYY-MM-DD'),
                    'category', $9::uuid,
                    'description', $10::text,
                    'notes', $11::text)::text, 'UTF8')), 'hex') as old
             from public.expenses e where e.id = $1`,
          [
            (res.body as SaveResult).expense_id,
            owner.id,
            a.p_group_id,
            a.p_amount_minor,
            a.p_currency,
            a.p_payer_member_id,
            a.p_participant_ids,
            a.p_occurred_on,
            a.p_category_id,
            a.p_description,
            'n',
          ],
        )
        expect(rows[0]!.stored).toBe(rows[0]!.old)
      })

      it('an explicit equal hashes as an omitted one (a replay)', async () => {
        const a = await args()
        const first = await saveExpense(owner, a)
        const again = await saveExpense(owner, {
          ...a,
          p_split_type: 'equal',
          p_split_values: null,
        })
        expect(again.status).toBe(200)
        expect((again.body as SaveResult).replayed).toBe(true)
        expect((again.body as SaveResult).expense_id).toBe(
          (first.body as SaveResult).expense_id,
        )
      })

      it('a reordering that keeps each value with its member replays', async () => {
        const a = await args({
          p_split_type: 'exact',
          p_split_values: ['1000', '2000', '7000'],
        })
        const first = await saveExpense(owner, a)
        const again = await saveExpense(owner, {
          ...a,
          p_participant_ids: [ids[2], ids[0], ids[1]],
          p_split_values: ['7000', '1000', '2000'],
        })
        expect(again.status).toBe(200)
        expect(again.body).toEqual({
          ...(first.body as SaveResult),
          replayed: true,
        })
      })

      it('a reformatted percentage replays ("33.3" = "33.30")', async () => {
        const a = await args({
          p_split_type: 'percentage',
          p_split_values: ['33.3', '33.3', '33.4'],
        })
        expect((await saveExpense(owner, a)).status).toBe(200)
        const again = await saveExpense(owner, {
          ...a,
          p_split_values: ['33.30', '33.30', '33.40'],
        })
        expect(again.status).toBe(200)
        expect((again.body as SaveResult).replayed).toBe(true)
      })

      it('a swap (same ids, same values, paired differently) is IDEMPOTENCY_CONFLICT', async () => {
        const a = await args({
          p_split_type: 'exact',
          p_split_values: ['1000', '2000', '7000'],
        })
        expect((await saveExpense(owner, a)).status).toBe(200)
        const res = await saveExpense(owner, {
          ...a,
          p_split_values: ['2000', '1000', '7000'],
        })
        expect(res.status).toBe(409)
        expect(pgError(res).message).toBe('IDEMPOTENCY_CONFLICT')
      })
    })

    /** The TS reference: splitWeights + allocate, as share strings in sort order. */
    function expectedShares(
      type: SplitType,
      amount: bigint,
      values: string[],
      participants = ids.slice(0, values.length),
      payer = ids[0]!,
    ): string[] {
      const rows: SplitRow[] = participants.map((id, i) => ({
        id,
        order: orders.get(id)!,
        value: values[i]!,
      }))
      const shares = allocate(amount, splitWeights(type, amount, rows), payer)
      return [...participants]
        .sort((x, y) => orders.get(x)! - orders.get(y)!)
        .map((id) => String(shares.get(id)))
    }

    /**
     * One case through the RPC and the TS reference: the same shares (and
     * owed: same currency), or the same refusal and detail. Returns
     * whether it was accepted.
     */
    async function differential(
      type: SplitType,
      amount: bigint,
      values: string[],
      payerIndex: number,
    ): Promise<boolean> {
      const participants = ids.slice(0, values.length)
      const payer = participants[payerIndex % participants.length]!
      let want: { message: string; details: string | null } | string[]
      try {
        want = expectedShares(type, amount, values, participants, payer)
      } catch (e) {
        if (!(e instanceof SplitError)) throw e
        want = { message: e.code, details: e.detail ?? null }
      }
      const res = await save({
        p_amount_minor: String(amount),
        p_payer_member_id: payer,
        p_participant_ids: participants,
        p_split_type: type,
        p_split_values: values,
      })
      if (!Array.isArray(want)) {
        expect(res.body).toMatchObject(want)
        return false
      }
      expect(res.status).toBe(200)
      const s = await splitsOf((res.body as SaveResult).expense_id)
      expect(s.map((x) => x.share)).toEqual(want)
      expect(s.map((x) => x.owed)).toEqual(want)
      return true
    }

    /** n non-negative parts summing to total. */
    const partition = (total: bigint, n: number) =>
      fc
        .array(fc.bigInt({ min: 0n, max: total }), {
          minLength: n - 1,
          maxLength: n - 1,
        })
        .map((cuts) => {
          const c = [
            0n,
            ...cuts.sort((x, y) => (x < y ? -1 : x > y ? 1 : 0)),
            total,
          ]
          return c.slice(1).map((x, i) => x - c[i]!)
        })

    /** Basis points as the form types them: "33", "33.5" or "33.33". */
    const percentText = (bp: bigint) => {
      const whole = bp / 100n
      const frac = bp % 100n
      if (frac === 0n) return String(whole)
      return frac % 10n === 0n
        ? `${whole}.${frac / 10n}`
        : `${whole}.${String(frac).padStart(2, '0')}`
    }

    const validCase = (type: SplitType) =>
      fc.integer({ min: 1, max: 4 }).chain((n) =>
        fc.bigInt({ min: 1n, max: 20000n }).chain((amount) =>
          fc.record({
            amount: fc.constant(amount),
            payerIndex: fc.nat(n - 1),
            values:
              type === 'exact'
                ? partition(amount, n).map((p) => p.map(String))
                : type === 'percentage'
                  ? partition(10000n, n).map((p) => p.map(percentText))
                  : fc
                      .array(fc.integer({ min: 0, max: 1000 }), {
                        minLength: n,
                        maxLength: n,
                      })
                      .filter((a) => a.some((x) => x > 0))
                      .map((a) => a.map(String)),
          }),
        ),
      )

    it.each<SplitType>(['exact', 'percentage', 'shares'])(
      'valid %s splits: every one accepted, shares as the TS reference',
      async (type) => {
        const runs = 25
        let accepted = 0
        await fc.assert(
          fc.asyncProperty(validCase(type), async (c) => {
            if (await differential(type, c.amount, c.values, c.payerIndex))
              accepted += 1
          }),
          { numRuns: runs },
        )
        expect(accepted).toBe(runs)
      },
    )

    it('rounding ties: equal weights over small amounts, every payer', async () => {
      const equalValues: Record<'percentage' | 'shares', string[][]> = {
        percentage: [
          ['50', '50'],
          ['33.33', '33.33', '33.34'],
          ['25', '25', '25', '25'],
        ],
        shares: [
          ['1', '1'],
          ['2', '2', '2'],
          ['1', '1', '1', '1'],
        ],
      }
      let accepted = 0
      for (const type of ['percentage', 'shares'] as const) {
        for (const values of equalValues[type]) {
          for (const amount of [1n, 2n, 3n, 5n, 7n]) {
            for (let payer = 0; payer < values.length; payer += 1) {
              if (await differential(type, amount, values, payer)) accepted += 1
            }
          }
        }
      }
      // 2 types × (2 + 3 + 4 payers) × 5 amounts.
      expect(accepted).toBe(90)
    })

    it('invalid values: the same refusal and detail as the TS reference', async () => {
      const value = (type: SplitType) =>
        type === 'exact'
          ? fc.oneof(
              fc.bigInt({ min: 0n, max: 20000n }).map(String),
              fc.constantFrom('01', '-1', '1.5', ''),
            )
          : type === 'percentage'
            ? fc.oneof(
                fc
                  .integer({ min: 0, max: 10000 })
                  .map((bp) => percentText(BigInt(bp))),
                fc.constantFrom('100.001', '1000', '.5', '100.01', '999.99'),
              )
            : fc.oneof(
                fc.integer({ min: 0, max: 1000 }).map(String),
                fc.constantFrom('1001', '007', '1.0'),
              )
      const input = fc
        .constantFrom<SplitType>('exact', 'percentage', 'shares')
        .chain((type) =>
          fc.record({
            type: fc.constant(type),
            values: fc.array(value(type), { minLength: 1, maxLength: 4 }),
            amount: fc.bigInt({ min: 1n, max: 20000n }),
            payerIndex: fc.nat(3),
          }),
        )
      await fc.assert(
        fc.asyncProperty(input, async (c) => {
          await differential(c.type, c.amount, c.values, c.payerIndex)
        }),
        { numRuns: 60 },
      )
    })
  })

  describe('update_expense', () => {
    async function edit(
      expenseId: string,
      version: number,
      over: Record<string, unknown>,
    ) {
      const a = await args(over)
      return rpc(owner, 'update_expense', {
        ...a,
        p_expense_id: expenseId,
        p_expected_version: version,
      })
    }

    it('a non-equal edit round-trips its values', async () => {
      const r = await saved({
        p_split_type: 'exact',
        p_split_values: ['1000', '2000', '7000'],
      })
      const res = await edit(r.expense_id, 1, {
        p_amount_minor: '900',
        p_split_type: 'shares',
        p_split_values: ['1', '1', '1'],
      })
      expect(res.status).toBe(200)
      expect(
        (await splitsOf(r.expense_id)).map((x) => [x.input_value, x.share]),
      ).toEqual([
        ['1', '300'],
        ['1', '300'],
        ['1', '300'],
      ])
      const snap = (await snapshot(owner, g.group_id)).body as {
        expenses: { id: string; split_type: string }[]
        splits: { expense_id: string; input_value: string | null }[]
      }
      expect(snap.expenses.find((e) => e.id === r.expense_id)!.split_type).toBe(
        'shares',
      )
      expect(
        snap.splits
          .filter((s) => s.expense_id === r.expense_id)
          .map((s) => s.input_value),
      ).toEqual(['1', '1', '1'])
    })

    it('a seeded exact expense can now be edited, keeping exact', async () => {
      const user = await anonymousUser()
      const f = await seededGroup(user, 'grp_apt_4b')
      const { rows } = await pool.query<{
        id: string
        payer: string
        version: number
      }>(
        `select id, payer_member_id as payer, version from public.expenses
          where group_id = $1 and split_type = 'exact' limit 1`,
        [f.groupId],
      )
      const e = rows[0]!
      const participants = f.members.map((m) => m.id)
      const values = participants.map((_, i) => (i === 0 ? '1000' : '0'))
      const res = await rpc(user, 'update_expense', {
        p_group_id: f.groupId,
        p_expense_id: e.id,
        p_expected_version: e.version,
        p_request_id: randomUUID(),
        p_amount_minor: '1000',
        p_currency: f.currency,
        p_payer_member_id: e.payer,
        p_participant_ids: participants,
        p_occurred_on: today(),
        p_category_id: await otherCategory(),
        p_description: 'Rent',
        p_split_type: 'exact',
        p_split_values: values,
      })
      expect(res.status).toBe(200)
      expect((await splitsOf(e.id)).map((x) => x.share).sort()).toEqual(
        values.slice().sort(),
      )
    })

    it('a foreign-currency exact edit: each member its own share and USD owed', async () => {
      // A seeded JPY expense in a USD group (rate 0.0067), edited to
      // unequal exact weights. Owed is allocated independently from the
      // converted total, by the same weights.
      const user = await anonymousUser()
      const f = await seededGroup(user, 'grp_japan_2024')
      const { rows } = await pool.query<{
        id: string
        payer: string
        version: number
      }>(
        `select id, payer_member_id as payer, version from public.expenses
          where group_id = $1 and currency = 'JPY' and split_type = 'equal'
          limit 1`,
        [f.groupId],
      )
      const e = rows[0]!
      const members = f.members.slice(0, 3)
      const weights = ['1000', '2000', '3001']
      const res = await rpc(user, 'update_expense', {
        p_group_id: f.groupId,
        p_expense_id: e.id,
        p_expected_version: e.version,
        p_request_id: randomUUID(),
        p_amount_minor: '6001',
        p_currency: 'JPY',
        p_payer_member_id: members[0]!.id,
        p_participant_ids: members.map((m) => m.id),
        p_occurred_on: today(),
        p_category_id: await otherCategory(),
        p_description: 'Hotel',
        p_split_type: 'exact',
        p_split_values: weights,
      })
      expect(res.status).toBe(200)
      // 6001 JPY × 0.0067 = 40.2067 USD → 4021 (half-even, minor units).
      expect((res.body as SaveResult).group_amount_minor).toBe('4021')
      const parts = members.map((m, i) => ({
        id: m.id,
        order: m.sort_order,
        weight: BigInt(weights[i]!),
      }))
      const owed = allocate(4021n, parts, members[0]!.id)
      const got = await pool.query<{
        member_id: string
        share: string
        owed: string
      }>(
        `select member_id, share_minor::text as share, owed_minor::text as owed
           from public.expense_splits where expense_id = $1`,
        [e.id],
      )
      expect(
        Object.fromEntries(
          got.rows.map((r) => [r.member_id, [r.share, r.owed]]),
        ),
      ).toEqual(
        Object.fromEntries(
          members.map((m, i) => [m.id, [weights[i], String(owed.get(m.id))]]),
        ),
      )
    })

    it('an edit without split arguments still refuses a non-equal expense', async () => {
      const r = await saved({
        p_split_type: 'exact',
        p_split_values: ['1000', '2000', '7000'],
      })
      const before = await splitsOf(r.expense_id)
      const res = await edit(r.expense_id, 1, {})
      expect(res.status).toBe(400)
      expect(pgError(res).message).toBe('SPLIT_TYPE_NOT_EDITABLE')
      expect(await splitsOf(r.expense_id)).toEqual(before)
    })

    it('an explicit equal converts a non-equal expense', async () => {
      const r = await saved({
        p_split_type: 'exact',
        p_split_values: ['1000', '2000', '7000'],
      })
      const res = await edit(r.expense_id, 1, { p_split_type: 'equal' })
      expect(res.status).toBe(200)
      expect((await splitsOf(r.expense_id)).map((x) => x.input_value)).toEqual([
        null,
        null,
        null,
      ])
    })
  })

  it('the snapshot lists the split types it accepts, in an empty group too', async () => {
    const empty = await newGroup(owner)
    const snap = (await snapshot(owner, empty.group_id)).body as {
      capabilities: { ledger_edit: boolean; split_types: string[] }
    }
    expect(snap.capabilities).toEqual({
      ledger_edit: true,
      currency_rebase: true,
      split_types: ['equal', 'exact', 'percentage', 'shares'],
    })
  })
})
