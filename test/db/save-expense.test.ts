// save_expense (#8) as real users through the API: the authoritative
// recompute, input rejection, authorization, idempotency (sequential,
// concurrent, key reuse, durability), the group lock under concurrency,
// the expense limit, and that a failed write leaves nothing behind.
import { randomUUID } from 'node:crypto'
import { anonymousUser, permanentUser, rest, type User } from './api'
import {
  ledgerState,
  otherCategory,
  pgError,
  saveExpense,
  seededGroup,
  stillPending,
  userTransaction,
  validArgs,
  type Fixture,
  type SaveArgs,
  type SaveResult,
} from './ledger'
import { pool } from './pool'

function expectError(
  res: { status: number; body: unknown },
  code: string,
  message: string,
) {
  expect(res.status).toBeGreaterThanOrEqual(400)
  expect(pgError(res)).toMatchObject({ code, message })
}

/** Run `fn`, then assert the group's ledger is exactly as before. */
async function leavesNothing(groupId: string, fn: () => Promise<unknown>) {
  const before = await ledgerState(groupId)
  await fn()
  expect(await ledgerState(groupId)).toEqual(before)
}

function utcDate(offsetDays: number): string {
  const d = new Date()
  d.setUTCDate(d.getUTCDate() + offsetDays)
  return d.toISOString().slice(0, 10)
}

describe('save_expense', () => {
  let alice: User
  let bob: User
  let stranger: User
  let apt: Fixture // alice's Apartment 4B: 3 members, USD
  let japan: Fixture // alice's Trip to Japan: 4 members, USD
  let bobApt: Fixture

  beforeAll(async () => {
    ;[alice, bob, stranger] = await Promise.all([
      anonymousUser(),
      anonymousUser(),
      permanentUser(),
    ])
    apt = await seededGroup(alice, 'grp_apt_4b')
    japan = await seededGroup(alice, 'grp_japan_2024')
    bobApt = await seededGroup(bob, 'grp_apt_4b')
    expect(apt.members).toHaveLength(3)
  })

  describe('the authoritative result', () => {
    it('splits 100.00 three ways with the leftover cent to the payer', async () => {
      const payer = apt.members[1]! // not the first: the cent follows the payer
      const args = await validArgs(apt, { p_payer_member_id: payer.id })
      const before = await ledgerState(apt.groupId)
      const res = await saveExpense(alice, args)
      expect(res.status).toBe(200)
      const r = res.body as SaveResult
      expect(r).toMatchObject({
        replayed: false,
        currency: 'USD',
        amount_minor: '10000',
        group_amount_minor: '10000',
        ledger_revision: String(BigInt(before.revision) + 1n),
      })
      // Ordered by sort_order; strings, not numbers.
      expect(r.shares).toEqual(
        apt.members.map((m) => {
          const share = m.id === payer.id ? '3334' : '3333'
          return { member_id: m.id, share_minor: share, owed_minor: share }
        }),
      )
      const after = await ledgerState(apt.groupId)
      expect(after).toEqual({
        ...before,
        expenses: before.expenses + 1,
        splits: before.splits + 3,
        receipts: before.receipts + 1,
        revision: r.ledger_revision,
      })
      // Stored as computed, with the snapshot and the request's identity.
      const { rows } = await pool.query(
        `select e.amount_minor::text, e.group_amount_minor::text, e.fx_rate::text,
                e.fx_quote_ccy, e.fx_source, e.split_type, e.client_request_id,
                e.request_hash ~ '^[0-9a-f]{64}$' as hashed, e.created_by,
                e.description, e.payer_member_id
           from public.expenses e where e.id = $1`,
        [r.expense_id],
      )
      expect(rows[0]).toEqual({
        amount_minor: '10000',
        group_amount_minor: '10000',
        fx_rate: '1',
        fx_quote_ccy: 'USD',
        fx_source: 'market',
        split_type: 'equal',
        client_request_id: args.p_request_id,
        hashed: true,
        created_by: alice.id,
        description: 'Dinner',
        payer_member_id: payer.id,
      })
    })

    it('lets the payer stay out of the split', async () => {
      const [a, b, c] = apt.members
      const res = await saveExpense(
        alice,
        await validArgs(apt, {
          p_amount_minor: '101',
          p_payer_member_id: a!.id,
          p_participant_ids: [c!.id, b!.id], // order of input doesn't matter
        }),
      )
      expect(res.status).toBe(200)
      // The payer isn't a part: the leftover goes by sort_order.
      expect((res.body as SaveResult).shares.map((s) => s.share_minor)).toEqual(
        ['51', '50'],
      )
      expect((res.body as SaveResult).shares.map((s) => s.member_id)).toEqual([
        b!.id,
        c!.id,
      ])
    })

    it('trims the description and stores blank notes as null', async () => {
      const res = await saveExpense(
        alice,
        await validArgs(apt, { p_description: '  Taxi  ', p_notes: '   ' }),
      )
      expect(res.status).toBe(200)
      const { rows } = await pool.query(
        `select description, notes from public.expenses where id = $1`,
        [(res.body as SaveResult).expense_id],
      )
      expect(rows[0]).toEqual({ description: 'Taxi', notes: null })
    })

    it('keeps every group netting to zero', async () => {
      const { rows } = await pool.query(
        `select group_id, sum(net_minor)::text as total
           from public.group_balances where group_id = any ($1::uuid[])
          group by group_id`,
        [[apt.groupId, japan.groupId]],
      )
      expect(rows.map((r) => r.total)).toEqual(['0', '0'])
    })
  })

  describe('only inputs, never computed values', () => {
    it.each([
      [
        'a forged allocation',
        { p_shares: [{ member_id: 'x', share_minor: 1 }] },
      ],
      ['a tampered group total', { p_group_amount_minor: '1' }],
      ['a client-chosen rate', { p_fx_rate: '2' }],
    ])('rejects %s (no such parameter)', async (_label, extra) => {
      await leavesNothing(apt.groupId, async () => {
        const res = await saveExpense(alice, {
          ...(await validArgs(apt)),
          ...extra,
        })
        // PostgREST finds no function with that argument list.
        expect(res.status).toBe(404)
        expect(pgError(res).code).toBe('PGRST202')
      })
    })

    it.each([
      ['zero', '0'],
      ['negative', '-100'],
      ['a fraction', '100.5'],
      ['a leading zero', '0100'],
      ['an exponent', '1e3'],
      ['whitespace', ' 100'],
      ['over the bound', '1000000000000000'],
      ['not a number', 'abc'],
    ])('INVALID_AMOUNT: %s', async (_label, amount) => {
      await leavesNothing(apt.groupId, async () => {
        const res = await saveExpense(
          alice,
          await validArgs(apt, { p_amount_minor: amount }),
        )
        expectError(res, '22023', 'INVALID_AMOUNT')
      })
    })

    it('takes the largest amount exactly', async () => {
      const res = await saveExpense(
        alice,
        await validArgs(apt, { p_amount_minor: '999999999999999' }),
      )
      expect(res.status).toBe(200)
      expect((res.body as SaveResult).amount_minor).toBe('999999999999999')
    })
  })

  describe('NULL_INPUT for every required argument', () => {
    it.each([
      'p_group_id',
      'p_request_id',
      'p_amount_minor',
      'p_currency',
      'p_payer_member_id',
      'p_participant_ids',
      'p_occurred_on',
      'p_category_id',
      'p_description',
    ] as const)('%s', async (field) => {
      await leavesNothing(apt.groupId, async () => {
        const res = await saveExpense(
          alice,
          await validArgs(apt, { [field]: null } as Partial<SaveArgs>),
        )
        expectError(res, '22004', 'NULL_INPUT')
      })
    })

    it('a NULL participant', async () => {
      await leavesNothing(apt.groupId, async () => {
        const res = await saveExpense(
          alice,
          await validArgs(apt, { p_participant_ids: [apt.me.id, null] }),
        )
        expectError(res, '22004', 'NULL_INPUT')
      })
    })
  })

  describe('field checks', () => {
    it.each<[string, Partial<SaveArgs>, string]>([
      [
        'a foreign currency with no cached rate',
        { p_currency: 'JPY' },
        'FX_RATE_REQUIRED',
      ],
      ['an unknown currency', { p_currency: 'XYZ' }, 'UNSUPPORTED_CURRENCY'],
      ['a lowercase code', { p_currency: 'usd' }, 'UNSUPPORTED_CURRENCY'],
      ['a blank description', { p_description: '   ' }, 'DESCRIPTION_INVALID'],
      [
        'a 121-char description',
        { p_description: 'x'.repeat(121) },
        'DESCRIPTION_INVALID',
      ],
      ['1,001-char notes', { p_notes: 'x'.repeat(1001) }, 'NOTES_INVALID'],
      [
        'the day after tomorrow (UTC)',
        { p_occurred_on: utcDate(2) },
        'DATE_OUT_OF_RANGE',
      ],
      ['infinity', { p_occurred_on: 'infinity' }, 'DATE_OUT_OF_RANGE'],
      ['-infinity', { p_occurred_on: '-infinity' }, 'DATE_OUT_OF_RANGE'],
      ['a BC date', { p_occurred_on: '0001-12-31 BC' }, 'DATE_OUT_OF_RANGE'],
      ['no participants', { p_participant_ids: [] }, 'PARTICIPANTS_INVALID'],
    ])('rejects %s', async (_label, over, message) => {
      await leavesNothing(japan.groupId, async () => {
        const res = await saveExpense(alice, await validArgs(japan, over))
        expectError(res, '22023', message)
      })
    })

    it('rejects duplicate and too many participants', async () => {
      await leavesNothing(japan.groupId, async () => {
        const dup = await saveExpense(
          alice,
          await validArgs(japan, {
            p_participant_ids: [japan.me.id, japan.me.id],
          }),
        )
        expectError(dup, '22023', 'PARTICIPANTS_INVALID')
        const many = await saveExpense(
          alice,
          await validArgs(japan, {
            p_participant_ids: Array.from({ length: 21 }, () => randomUUID()),
          }),
        )
        expectError(many, '22023', 'PARTICIPANTS_INVALID')
      })
    })

    it('accepts 0001-01-01, the first AD day', async () => {
      const res = await saveExpense(
        alice,
        await validArgs(japan, { p_occurred_on: '0001-01-01' }),
      )
      expect(res.status).toBe(200)
    })

    it("a BC date can't replay its AD twin's request (the hash drops the era)", async () => {
      const args = await validArgs(japan, { p_occurred_on: '0044-03-15' })
      expect((await saveExpense(alice, args)).status).toBe(200)
      await leavesNothing(japan.groupId, async () => {
        const res = await saveExpense(alice, {
          ...args,
          p_occurred_on: '0044-03-15 BC',
        })
        expectError(res, '22023', 'DATE_OUT_OF_RANGE')
      })
    })

    it.each([
      ['nested', (ids: string[]) => [ids]],
      ['a 2x1 matrix', (ids: string[]) => [[ids[0]], [ids[1]]]],
    ])('PARTICIPANTS_INVALID for a %s participant array', async (_l, shape) => {
      await leavesNothing(japan.groupId, async () => {
        const args = await validArgs(japan)
        const res = await saveExpense(alice, {
          ...args,
          p_participant_ids: shape(args.p_participant_ids as string[]),
        })
        expectError(res, '22023', 'PARTICIPANTS_INVALID')
      })
    })

    it('accepts tomorrow (UTC): a user east of UTC is already there', async () => {
      const res = await saveExpense(
        alice,
        await validArgs(japan, { p_occurred_on: utcDate(1) }),
      )
      expect(res.status).toBe(200)
    })

    // #71: whitespace is what JS trim() strips (public.trim_ws), not just
    // the plain spaces btrim removes.
    it.each([
      ['a tab', '\t'],
      ['newlines', '\r\n'],
      ['NBSP and an ideographic space', '\u00a0\u3000'],
      ['a BOM', '\ufeff'],
    ])('DESCRIPTION_INVALID for a description of only %s', async (_l, text) => {
      await leavesNothing(japan.groupId, async () => {
        expectError(
          await saveExpense(
            alice,
            await validArgs(japan, { p_description: text }),
          ),
          '22023',
          'DESCRIPTION_INVALID',
        )
      })
    })

    it('stores padded text trimmed (inner whitespace kept); blank notes are null', async () => {
      const res = await saveExpense(
        alice,
        await validArgs(japan, {
          p_description: '\t\u00a0Dinner\tout\ufeff\n',
          p_notes: '\u3000\t',
        }),
      )
      expect(res.status).toBe(200)
      const { rows } = await pool.query(
        `select description, notes from public.expenses where id = $1`,
        [(res.body as SaveResult).expense_id],
      )
      expect(rows[0]).toEqual({ description: 'Dinner\tout', notes: null })
    })

    it('space-padded input hashes exactly as the pre-#71 btrim form: v1 receipts keep replaying', async () => {
      // The hash is still v1. For input whose edge whitespace is plain
      // spaces (all the app sends: it JS-trims first), trim_ws and btrim
      // agree, so the stored hash equals the one the old function computed.
      const args = await validArgs(japan, {
        p_description: '  Dinner  ',
        p_notes: ' table 4 ',
      })
      const res = await saveExpense(alice, args)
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
                  'description', btrim($10::text),
                  'notes', nullif(btrim($11::text), ''))::text, 'UTF8')), 'hex') as old
           from public.expenses e where e.id = $1`,
        [
          (res.body as SaveResult).expense_id,
          alice.id,
          args.p_group_id,
          args.p_amount_minor,
          args.p_currency,
          args.p_payer_member_id,
          args.p_participant_ids,
          args.p_occurred_on,
          args.p_category_id,
          args.p_description,
          args.p_notes,
        ],
      )
      expect(rows[0]!.stored).toBe(rows[0]!.old)
    })

    it('a tab-padded retry is the same request: it replays', async () => {
      const args = await validArgs(japan, { p_description: 'Dinner' })
      const first = await saveExpense(alice, args)
      const again = await saveExpense(alice, {
        ...args,
        p_description: '\tDinner\u00a0',
      })
      expect(again.status).toBe(200)
      expect(again.body).toEqual({ ...(first.body as object), replayed: true })
    })

    it('accepts an old date: there is no lower bound', async () => {
      const res = await saveExpense(
        alice,
        await validArgs(japan, { p_occurred_on: '1999-12-31' }),
      )
      expect(res.status).toBe(200)
    })
  })

  describe('authorization', () => {
    it('no session: no access to the function at all', async () => {
      const res = await saveExpense(null, await validArgs(apt))
      expect([401, 403]).toContain(res.status)
      expect(pgError(res).code).toBe('42501')
    })

    it.each([
      ['a permanent user with no groups', () => stranger],
      ["another guest, in alice's group", () => bob],
    ])('NOT_A_MEMBER: %s', async (_label, who) => {
      await leavesNothing(apt.groupId, async () => {
        const res = await saveExpense(who(), await validArgs(apt))
        expectError(res, '42501', 'NOT_A_MEMBER')
      })
    })

    it('NOT_A_MEMBER for a group that does not exist (no probing)', async () => {
      const res = await saveExpense(
        alice,
        await validArgs(apt, { p_group_id: randomUUID() }),
      )
      expectError(res, '42501', 'NOT_A_MEMBER')
    })

    it("rejects another group's payer, participant and category", async () => {
      const { rows } = await pool.query<{ id: string }>(
        `insert into public.categories (group_id, name, icon)
         values ($1, 'Bob private', 'lock') returning id`,
        [bobApt.groupId],
      )
      const bobCategory = rows[0]!.id
      await leavesNothing(apt.groupId, async () => {
        expectError(
          await saveExpense(
            alice,
            await validArgs(apt, { p_payer_member_id: bobApt.me.id }),
          ),
          '22023',
          'PAYER_NOT_MEMBER',
        )
        expectError(
          await saveExpense(
            alice,
            await validArgs(apt, {
              p_participant_ids: [apt.me.id, bobApt.members[1]!.id],
            }),
          ),
          '22023',
          'PARTICIPANTS_INVALID',
        )
        expectError(
          await saveExpense(
            alice,
            await validArgs(apt, { p_category_id: bobCategory }),
          ),
          '22023',
          'CATEGORY_NOT_IN_GROUP',
        )
        expectError(
          await saveExpense(
            alice,
            await validArgs(apt, { p_category_id: randomUUID() }),
          ),
          '22023',
          'CATEGORY_NOT_IN_GROUP',
        )
      })
    })

    it("accepts the group's own custom category", async () => {
      const { rows } = await pool.query<{ id: string }>(
        `insert into public.categories (group_id, name, icon)
         values ($1, 'Alice own', 'star') returning id`,
        [apt.groupId],
      )
      const res = await saveExpense(
        alice,
        await validArgs(apt, { p_category_id: rows[0]!.id }),
      )
      expect(res.status).toBe(200)
    })

    describe('removed members', () => {
      let carol: User
      let g: Fixture

      beforeAll(async () => {
        carol = await anonymousUser()
        g = await seededGroup(carol, 'grp_camping')
        await pool.query(
          `update public.members set removed_at = now() where id = $1`,
          [g.members[1]!.id],
        )
      })

      it('a removed member can be neither payer nor participant', async () => {
        const removed = g.members[1]!.id
        await leavesNothing(g.groupId, async () => {
          expectError(
            await saveExpense(
              carol,
              await validArgs(g, { p_payer_member_id: removed }),
            ),
            '22023',
            'PAYER_NOT_MEMBER',
          )
          expectError(
            await saveExpense(carol, await validArgs(g)), // everyone, incl. removed
            '22023',
            'PARTICIPANTS_INVALID',
          )
        })
      })

      it('a removed caller is NOT_A_MEMBER', async () => {
        const args = await validArgs(g, {
          p_participant_ids: [g.me.id],
        })
        await pool.query(
          `update public.members set removed_at = now() where id = $1`,
          [g.me.id],
        )
        try {
          await leavesNothing(g.groupId, async () => {
            expectError(await saveExpense(carol, args), '42501', 'NOT_A_MEMBER')
          })
        } finally {
          await pool.query(
            `update public.members set removed_at = null where id = $1`,
            [g.me.id],
          )
        }
      })
    })

    it('a permanent user who is a member can save too', async () => {
      const perm = await permanentUser()
      const { rows } = await pool.query<{ id: string }>(
        `insert into public.members (group_id, user_id, display_name, avatar_color, sort_order)
         values ($1, $2, 'Perm', '#123456', 99) returning id`,
        [apt.groupId, perm.id],
      )
      const res = await saveExpense(
        perm,
        await validArgs(apt, {
          p_payer_member_id: rows[0]!.id,
          p_participant_ids: [rows[0]!.id, apt.me.id],
        }),
      )
      expect(res.status).toBe(200)
      await pool.query(
        `update public.members set removed_at = now() where id = $1`,
        [rows[0]!.id],
      )
    })

    it('no direct writes: inserting an expense row is denied', async () => {
      const res = await rest(alice, 'expenses', {
        method: 'POST',
        body: { group_id: apt.groupId },
      })
      expect(res.status).toBe(403)
      expect(pgError(res).code).toBe('42501')
    })
  })

  describe('idempotency', () => {
    it('a double submit saves once and replays the first result', async () => {
      const args = await validArgs(apt)
      const before = await ledgerState(apt.groupId)
      const first = await saveExpense(alice, args)
      const second = await saveExpense(alice, args)
      expect(first.status).toBe(200)
      expect(second.status).toBe(200)
      const a = first.body as SaveResult
      expect(second.body).toEqual({ ...a, replayed: true })
      expect(await ledgerState(apt.groupId)).toEqual({
        ...before,
        expenses: before.expenses + 1,
        splits: before.splits + 3,
        receipts: before.receipts + 1,
        revision: a.ledger_revision,
      })
    })

    it('the same request after trimming is the same request', async () => {
      const args = await validArgs(apt, { p_description: 'Pizza' })
      const first = await saveExpense(alice, args)
      const again = await saveExpense(alice, {
        ...args,
        p_description: ' Pizza ',
        p_participant_ids: [...args.p_participant_ids!].reverse(),
      })
      expect(again.status).toBe(200)
      expect((again.body as SaveResult).expense_id).toBe(
        (first.body as SaveResult).expense_id,
      )
    })

    it('the second of two same-key calls waits on the group lock, then replays', async () => {
      // Deterministic: A holds its transaction open. Without the lock, B
      // would miss the uncommitted receipt and hit the expenses unique
      // key (a raw 23505) when A commits; with it, B waits, then finds the
      // receipt.
      const args = await validArgs(apt)
      const a = await userTransaction(alice)
      const b = await userTransaction(alice)
      try {
        const first = await a.save(args)
        const second = b.save(args)
        expect(await stillPending(second)).toBe(true)
        await a.done('commit')
        expect(await second).toEqual({ ...first, replayed: true })
      } finally {
        await b.done('rollback')
      }
    })

    it('a failed write releases the lock and leaves no receipt: a retry succeeds', async () => {
      const args = await validArgs(apt)
      const a = await userTransaction(alice)
      await a.save(args)
      await a.done('rollback') // e.g. the connection dropped before commit
      const res = await saveExpense(alice, args)
      expect(res.status).toBe(200)
      expect((res.body as SaveResult).replayed).toBe(false)
    })

    it('concurrent submits with one key: one expense, every caller gets it', async () => {
      const args = await validArgs(apt)
      const before = await ledgerState(apt.groupId)
      const results = await Promise.all(
        Array.from({ length: 6 }, () => saveExpense(alice, args)),
      )
      expect(results.map((r) => r.status)).toEqual(Array(6).fill(200))
      const bodies = results.map((r) => r.body as SaveResult)
      expect(new Set(bodies.map((b) => b.expense_id)).size).toBe(1)
      expect(bodies.filter((b) => !b.replayed)).toHaveLength(1)
      expect(new Set(bodies.map((b) => b.ledger_revision)).size).toBe(1)
      expect(await ledgerState(apt.groupId)).toEqual({
        ...before,
        expenses: before.expenses + 1,
        splits: before.splits + 3,
        receipts: before.receipts + 1,
        revision: String(BigInt(before.revision) + 1n),
      })
    })

    it.each<[string, Partial<SaveArgs>]>([
      ['another amount', { p_amount_minor: '10001' }],
      ['another payer', { p_payer_member_id: 'second' }],
      ['fewer participants', { p_participant_ids: ['first'] }],
      ['another description', { p_description: 'Lunch' }],
      ['notes added', { p_notes: 'tip included' }],
      ['another date', { p_occurred_on: '2024-01-01' }],
    ])('IDEMPOTENCY_CONFLICT: the same key with %s', async (_label, change) => {
      const args = await validArgs(apt)
      expect((await saveExpense(alice, args)).status).toBe(200)
      // Placeholders for member ids, filled from the fixture.
      const member = (k: string) =>
        k === 'first' ? apt.members[0]!.id : apt.members[1]!.id
      const resolved: Partial<SaveArgs> = { ...change }
      if (change.p_payer_member_id) {
        resolved.p_payer_member_id = member(change.p_payer_member_id)
      }
      if (change.p_participant_ids) {
        resolved.p_participant_ids = change.p_participant_ids.map((k) =>
          member(k!),
        )
      }
      await leavesNothing(apt.groupId, async () => {
        const res = await saveExpense(alice, { ...args, ...resolved })
        expect(res.status).toBe(409)
        expect(pgError(res)).toMatchObject({
          code: '23505',
          message: 'IDEMPOTENCY_CONFLICT',
        })
      })
    })

    it('another member reusing your key gets a conflict, not your result', async () => {
      const perm = await permanentUser()
      const { rows } = await pool.query<{ id: string }>(
        `insert into public.members (group_id, user_id, display_name, avatar_color, sort_order)
         values ($1, $2, 'Other', '#654321', 98) returning id`,
        [japan.groupId, perm.id],
      )
      try {
        const args = await validArgs(japan)
        expect((await saveExpense(alice, args)).status).toBe(200)
        await leavesNothing(japan.groupId, async () => {
          const res = await saveExpense(perm, args)
          expect(res.status).toBe(409)
          expect(pgError(res).message).toBe('IDEMPOTENCY_CONFLICT')
        })
      } finally {
        await pool.query(
          `update public.members set removed_at = now() where id = $1`,
          [rows[0]!.id],
        )
      }
    })

    it('keys are scoped to a group', async () => {
      const key = randomUUID()
      const inApt = await saveExpense(
        alice,
        await validArgs(apt, { p_request_id: key }),
      )
      const inJapan = await saveExpense(
        alice,
        await validArgs(japan, { p_request_id: key }),
      )
      expect(inApt.status).toBe(200)
      expect(inJapan.status).toBe(200)
      expect((inJapan.body as SaveResult).replayed).toBe(false)
    })

    it('a replay after the expense was changed or deleted returns the original result', async () => {
      const args = await validArgs(apt)
      const first = (await saveExpense(alice, args)).body as SaveResult
      // Stand-ins for #11's edit and delete (owner SQL, same transaction).
      await pool.query(
        `update public.expenses set description = 'Edited' where id = $1`,
        [first.expense_id],
      )
      const afterEdit = await saveExpense(alice, args)
      expect(afterEdit.body).toEqual({ ...first, replayed: true })

      await pool.query(`delete from public.expenses where id = $1`, [
        first.expense_id,
      ])
      await leavesNothing(apt.groupId, async () => {
        const afterDelete = await saveExpense(alice, args)
        expect(afterDelete.status).toBe(200)
        // Not re-created: the receipt outlives the expense.
        expect(afterDelete.body).toEqual({ ...first, replayed: true })
      })
    })
  })

  describe('the group lock and the limit', () => {
    it('concurrent saves with different keys: all land, revisions are distinct and gapless', async () => {
      const before = await ledgerState(japan.groupId)
      const results = await Promise.all(
        Array.from({ length: 8 }, async () =>
          saveExpense(alice, await validArgs(japan)),
        ),
      )
      expect(results.map((r) => r.status)).toEqual(Array(8).fill(200))
      const revisions = results
        .map((r) => BigInt((r.body as SaveResult).ledger_revision))
        .sort((a, b) => (a < b ? -1 : 1))
      const base = BigInt(before.revision)
      expect(revisions).toEqual(
        Array.from({ length: 8 }, (_, i) => base + BigInt(i + 1)),
      )
      expect((await ledgerState(japan.groupId)).expenses).toBe(
        before.expenses + 8,
      )
    })

    it('1,000 expenses a group: concurrent saves at 999 let exactly one through', async () => {
      const dave = await anonymousUser()
      const g = await seededGroup(dave, 'grp_birthday')
      const category = await otherCategory()
      // Fill to 999 as the owner: one-member expenses, splits in the same
      // transaction (the deferred trigger checks them at commit).
      const client = await pool.connect()
      try {
        await client.query('begin')
        await client.query(
          `with filler as (
             insert into public.expenses
               (group_id, payer_member_id, description, category_id,
                occurred_on, amount_minor, currency, fx_rate, fx_quote_ccy,
                fx_source, group_amount_minor, split_type)
             select $1, $2, 'filler', $3, current_date, 1, 'USD', 1, 'USD',
                    'seed', 1, 'equal'
               from generate_series(1, 999 - (select count(*) from public.expenses
                                                where group_id = $1))
             returning id)
           insert into public.expense_splits
             (expense_id, group_id, member_id, share_minor, owed_minor)
           select id, $1, $2, 1, 1 from filler`,
          [g.groupId, g.me.id, category],
        )
        await client.query('commit')
      } catch (e) {
        await client.query('rollback')
        throw e
      } finally {
        client.release()
      }
      const before = await ledgerState(g.groupId)
      expect(before.expenses).toBe(999)

      const results = await Promise.all(
        Array.from({ length: 4 }, async () =>
          saveExpense(dave, await validArgs(g)),
        ),
      )
      const ok = results.filter((r) => r.status === 200)
      const limited = results.filter(
        (r) => pgError(r).message === 'EXPENSE_LIMIT',
      )
      expect(ok).toHaveLength(1)
      expect(limited).toHaveLength(3)
      expect(pgError(limited[0]!).code).toBe('P0001')
      expect(await ledgerState(g.groupId)).toEqual({
        ...before,
        expenses: 1000,
        splits: before.splits + g.members.length,
        receipts: before.receipts + 1,
        revision: String(BigInt(before.revision) + 1n),
      })
    })
  })

  describe('the deferred split-sum check, through the API', () => {
    // A sabotage trigger, scoped to one throwaway group, corrupts one share
    // after save_expense computed it. The deferred trigger must catch it at
    // commit, even though the caller can't see the rows through RLS
    // directly (it runs as the function owner), and roll everything back.
    let erin: User
    let g: Fixture

    beforeAll(async () => {
      erin = await anonymousUser()
      g = await seededGroup(erin, 'grp_office_lunch')
      await pool.query(`
        create function public.test_corrupt_split() returns trigger
        language plpgsql set search_path = '' as $f$
        begin
          new.share_minor := new.share_minor + 1;
          return new;
        end $f$`)
      await pool.query(
        `create trigger test_corrupt_split before insert on public.expense_splits
           for each row when (new.group_id = '${g.groupId}'::uuid)
           execute function public.test_corrupt_split()`,
      )
    })

    afterAll(async () => {
      await pool.query(
        `drop trigger if exists test_corrupt_split on public.expense_splits`,
      )
      await pool.query(`drop function if exists public.test_corrupt_split()`)
    })

    it('SPLIT_SUM_MISMATCH, and nothing is written', async () => {
      await leavesNothing(g.groupId, async () => {
        const res = await saveExpense(erin, await validArgs(g))
        expectError(res, '23514', 'SPLIT_SUM_MISMATCH')
      })
    })
  })

  describe('beyond 2^53', () => {
    it('amounts and balances stay exact as strings', async () => {
      const frank = await anonymousUser()
      const g = await seededGroup(frank, 'grp_camping')
      const max = 999_999_999_999_999n
      const others = g.members.filter((m) => m.id !== g.me.id)
      // frank pays 10 max-size expenses shared by the others: frank's paid
      // total passes 2^53 (9,007,199,254,740,992).
      for (let i = 0; i < 10; i++) {
        const res = await saveExpense(
          frank,
          await validArgs(g, {
            p_amount_minor: max.toString(),
            p_participant_ids: others.map((m) => m.id),
          }),
        )
        expect(res.status).toBe(200)
        const r = res.body as SaveResult
        expect(r.amount_minor).toBe(max.toString())
        expect(
          r.shares.reduce((sum, s) => sum + BigInt(s.share_minor), 0n),
        ).toBe(max)
      }
      const { rows } = await pool.query<{ paid: string; seeded: string }>(
        `select b.paid_minor::text as paid,
                (select coalesce(sum(e.group_amount_minor), 0)::text
                   from public.expenses e
                  where e.group_id = $1 and e.payer_member_id = $2
                    and e.fx_source = 'seed') as seeded
           from public.group_balances b where b.member_id = $2`,
        [g.groupId, g.me.id],
      )
      const paid = BigInt(rows[0]!.paid)
      expect(paid).toBe(BigInt(rows[0]!.seeded) + 10n * max)
      expect(paid > BigInt(Number.MAX_SAFE_INTEGER)).toBe(true)
    })
  })
})
