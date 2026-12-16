// record_settlement (#9) as real users through the API: the net-position
// cap (the single settlement rule), input rejection, authorization,
// idempotency, concurrent settlements against one balance, the remaining
// amount after a partial settlement, and the property that every accepted
// settlement cuts the group's total |net| by twice its amount.
import { randomUUID } from 'node:crypto'
import fc from 'fast-check'
import { anonymousUser, permanentUser, rest, type User } from './api'
import {
  ledgerState,
  nets,
  saveExpense,
  validArgs,
  pgError,
  recordSettlement,
  seededGroup,
  snapshot,
  waitsOnAdvisoryLock,
  userTransaction,
  type Fixture,
  type SettleArgs,
  type SettleResult,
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

const abs = (x: bigint) => (x < 0n ? -x : x)
const min = (a: bigint, b: bigint) => (a < b ? a : b)

type Pair = { from: string; to: string; cap: bigint }

/** The group's biggest debtor and biggest creditor, and their cap. */
async function biggestPair(groupId: string): Promise<Pair> {
  const n = [...(await nets(groupId))].sort((a, b) =>
    a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0,
  )
  const [from, fromNet] = n[0]!
  const [to, toNet] = n.at(-1)!
  if (fromNet >= 0n || toNet <= 0n) throw new Error('group is settled')
  return { from, to, cap: min(-fromNet, toNet) }
}

function args(f: Fixture, p: Pair, over: Partial<SettleArgs> = {}): SettleArgs {
  return {
    p_group_id: f.groupId,
    p_request_id: randomUUID(),
    p_from_member: p.from,
    p_to_member: p.to,
    p_amount_minor: '1',
    p_currency: f.currency,
    p_occurred_on: utcDate(0),
    p_note: null,
    ...over,
  }
}

describe('record_settlement', () => {
  let alice: User
  let bob: User
  let stranger: User
  let japan: Fixture // alice's Trip to Japan, USD
  let bobJapan: Fixture
  let pair: Pair // japan's biggest debtor → biggest creditor

  beforeAll(async () => {
    ;[alice, bob, stranger] = await Promise.all([
      anonymousUser(),
      anonymousUser(),
      permanentUser(),
    ])
    japan = await seededGroup(alice, 'grp_japan_2024')
    bobJapan = await seededGroup(bob, 'grp_japan_2024')
    pair = await biggestPair(japan.groupId)
    // Room for every partial settlement below.
    expect(pair.cap).toBeGreaterThan(1000n)
  })

  describe('the authoritative result', () => {
    it('records a partial settlement and reports what is left', async () => {
      const a = args(japan, pair, {
        p_amount_minor: '100',
        p_note: '  cash  ',
      })
      const before = await ledgerState(japan.groupId)
      const netsBefore = await nets(japan.groupId)
      const res = await recordSettlement(alice, a)
      expect(res.status).toBe(200)
      const r = res.body as SettleResult
      const fromNet = netsBefore.get(pair.from)! + 100n
      const toNet = netsBefore.get(pair.to)! - 100n
      expect(r).toEqual({
        settlement_id: expect.any(String),
        replayed: false,
        ledger_revision: String(BigInt(before.revision) + 1n),
        currency: 'USD',
        amount_minor: '100',
        group_amount_minor: '100',
        // The identity rate (#12): no provider, never stale.
        fx_rate: '1',
        fx_source: 'market',
        fx_provider_ts: null,
        fx_stale_at_save: false,
        from_member: pair.from,
        to_member: pair.to,
        from_net_minor: String(fromNet),
        to_net_minor: String(toNet),
        remaining_minor: String(min(-fromNet, toNet)),
      })
      expect(BigInt(r.remaining_minor)).toBe(pair.cap - 100n)
      pair = { ...pair, cap: pair.cap - 100n }

      // The view agrees with the returned nets; nobody else moved.
      const netsAfter = await nets(japan.groupId)
      expect(netsAfter.get(pair.from)).toBe(fromNet)
      expect(netsAfter.get(pair.to)).toBe(toNet)
      for (const [id, net] of netsBefore) {
        if (id !== pair.from && id !== pair.to) {
          expect(netsAfter.get(id)).toBe(net)
        }
      }
      expect(await ledgerState(japan.groupId)).toEqual({
        ...before,
        settlements: before.settlements + 1,
        receipts: before.receipts + 1,
        revision: r.ledger_revision,
      })

      // Stored with the snapshot and the request's identity.
      const { rows } = await pool.query(
        `select t.amount_minor::text, t.group_amount_minor::text,
                t.fx_rate::text, t.fx_quote_ccy, t.fx_source, t.note,
                t.client_request_id, t.created_by,
                t.request_hash ~ '^[0-9a-f]{64}$' as hashed
           from public.settlements t where t.id = $1`,
        [r.settlement_id],
      )
      expect(rows[0]).toEqual({
        amount_minor: '100',
        group_amount_minor: '100',
        fx_rate: '1',
        fx_quote_ccy: 'USD',
        fx_source: 'market',
        note: 'cash',
        client_request_id: a.p_request_id,
        created_by: alice.id,
        hashed: true,
      })

      // It shows in the snapshot the dashboard reads.
      const snap = (await snapshot(alice, japan.groupId)).body as {
        settlements: { id: string; amount_minor: string }[]
      }
      expect(snap.settlements).toContainEqual(
        expect.objectContaining({ id: r.settlement_id, amount_minor: '100' }),
      )
    })

    it('any member may record a settlement between two others', async () => {
      const n = [...(await nets(japan.groupId))].filter(
        ([id]) => id !== japan.me.id,
      )
      const from = n.find(([, v]) => v < 0n)
      const to = n.find(([, v]) => v > 0n)
      expect(from && to).toBeTruthy()
      const res = await recordSettlement(
        alice,
        args(japan, { from: from![0], to: to![0], cap: 0n }),
      )
      expect(res.status).toBe(200)
      // It may have touched the main pair too.
      pair = await biggestPair(japan.groupId)
    })
  })

  describe('the net-position cap', () => {
    let carol: User
    let g: Fixture
    let p: Pair

    beforeAll(async () => {
      carol = await anonymousUser()
      g = await seededGroup(carol, 'grp_apt_4b')
      p = await biggestPair(g.groupId)
    })

    it('AMOUNT_EXCEEDS_BALANCE one minor unit over the cap, with the cap', async () => {
      await leavesNothing(g.groupId, async () => {
        const res = await recordSettlement(
          carol,
          args(g, p, { p_amount_minor: String(p.cap + 1n) }),
        )
        expectError(res, '22023', 'AMOUNT_EXCEEDS_BALANCE')
        expect(pgError(res)).toMatchObject({ details: String(p.cap) })
      })
    })

    it('PAYER_NOT_OWING: paying from a creditor (the wrong way round)', async () => {
      await leavesNothing(g.groupId, async () => {
        const res = await recordSettlement(
          carol,
          args(g, { ...p, from: p.to, to: p.from }),
        )
        expectError(res, '22023', 'PAYER_NOT_OWING')
      })
    })

    it('exactly the cap settles the pair: remaining 0, then nothing more', async () => {
      const res = await recordSettlement(
        carol,
        args(g, p, { p_amount_minor: String(p.cap) }),
      )
      expect(res.status).toBe(200)
      const r = res.body as SettleResult
      expect(r.remaining_minor).toBe('0')
      // One side is square now: a second payment is refused.
      const square = BigInt(r.from_net_minor) === 0n
      await leavesNothing(g.groupId, async () => {
        const again = await recordSettlement(
          carol,
          args(g, p, { p_amount_minor: '1' }),
        )
        expectError(
          again,
          '22023',
          square ? 'PAYER_NOT_OWING' : 'RECIPIENT_NOT_OWED',
        )
      })
    })

    it('RECIPIENT_NOT_OWED: paying someone who owes too', async () => {
      const n = await nets(g.groupId)
      const debtors = [...n].filter(([, v]) => v < 0n).map(([id]) => id)
      const square = [...n].filter(([, v]) => v === 0n).map(([id]) => id)
      // A debtor paying another debtor, or a square member.
      const from = debtors[0]!
      const to = debtors[1] ?? square.find((id) => id !== from)!
      await leavesNothing(g.groupId, async () => {
        const res = await recordSettlement(
          carol,
          args(g, { from, to, cap: 0n }),
        )
        expectError(res, '22023', 'RECIPIENT_NOT_OWED')
      })
    })
  })

  describe('NULL_INPUT for every required argument', () => {
    it.each([
      'p_group_id',
      'p_request_id',
      'p_from_member',
      'p_to_member',
      'p_amount_minor',
      'p_currency',
      'p_occurred_on',
    ] as const)('%s', async (field) => {
      await leavesNothing(japan.groupId, async () => {
        const res = await recordSettlement(
          alice,
          args(japan, pair, { [field]: null }),
        )
        expectError(res, '22004', 'NULL_INPUT')
      })
    })
  })

  describe('field checks', () => {
    it.each<[string, Partial<SettleArgs>, string]>([
      ['zero', { p_amount_minor: '0' }, 'INVALID_AMOUNT'],
      ['a negative amount', { p_amount_minor: '-5' }, 'INVALID_AMOUNT'],
      ['a leading zero', { p_amount_minor: '05' }, 'INVALID_AMOUNT'],
      ['a decimal', { p_amount_minor: '1.5' }, 'INVALID_AMOUNT'],
      ['16 digits', { p_amount_minor: '1'.repeat(16) }, 'INVALID_AMOUNT'],
      [
        'a foreign currency with no cached rate',
        { p_currency: 'JPY' },
        'FX_RATE_REQUIRED',
      ],
      ['an unknown currency', { p_currency: 'XYZ' }, 'UNSUPPORTED_CURRENCY'],
      ['a lowercase code', { p_currency: 'usd' }, 'UNSUPPORTED_CURRENCY'],
      ['a 501-char note', { p_note: 'x'.repeat(501) }, 'NOTE_INVALID'],
      [
        'the day after tomorrow (UTC)',
        { p_occurred_on: utcDate(2) },
        'DATE_OUT_OF_RANGE',
      ],
      ['infinity', { p_occurred_on: 'infinity' }, 'DATE_OUT_OF_RANGE'],
      ['a BC date', { p_occurred_on: '0001-12-31 BC' }, 'DATE_OUT_OF_RANGE'],
    ])('rejects %s', async (_label, over, message) => {
      await leavesNothing(japan.groupId, async () => {
        expectError(
          await recordSettlement(alice, args(japan, pair, over)),
          '22023',
          message,
        )
      })
    })

    // #71: the note is trimmed like every text (public.trim_ws).
    it('a whitespace-only note is null; a padded one is stored trimmed', async () => {
      const blank = await recordSettlement(
        alice,
        args(japan, pair, { p_note: '\t\u00a0\ufeff\n' }),
      )
      expect(blank.status).toBe(200)
      const padded = await recordSettlement(
        alice,
        args(japan, pair, { p_note: '\u3000cash\tback\t' }),
      )
      expect(padded.status).toBe(200)
      pair = { ...pair, cap: pair.cap - 2n }
      const { rows } = await pool.query(
        `select id, note from public.settlements where id = any ($1)`,
        [
          [
            (blank.body as SettleResult).settlement_id,
            (padded.body as SettleResult).settlement_id,
          ],
        ],
      )
      expect(new Map(rows.map((r) => [r.id, r.note]))).toEqual(
        new Map([
          [(blank.body as SettleResult).settlement_id, null],
          [(padded.body as SettleResult).settlement_id, 'cash\tback'],
        ]),
      )
    })

    it('a space-padded note hashes exactly as the pre-#71 btrim form', async () => {
      const a = args(japan, pair, { p_note: '  cash  ' })
      const res = await recordSettlement(alice, a)
      expect(res.status).toBe(200)
      pair = { ...pair, cap: pair.cap - 1n }
      const { rows } = await pool.query<{ stored: string; old: string }>(
        `select t.request_hash as stored,
                encode(sha256(convert_to(jsonb_build_object(
                  'op', 'record_settlement', 'v', 1, 'actor', $2::uuid,
                  'group', $3::uuid, 'from', $4::uuid, 'to', $5::uuid,
                  'amount', $6::text, 'currency', $7::text,
                  'occurred_on', to_char($8::date, 'YYYY-MM-DD'),
                  'note', nullif(btrim($9::text), ''))::text, 'UTF8')), 'hex') as old
           from public.settlements t where t.id = $1`,
        [
          (res.body as SettleResult).settlement_id,
          alice.id,
          a.p_group_id,
          a.p_from_member,
          a.p_to_member,
          a.p_amount_minor,
          a.p_currency,
          a.p_occurred_on,
          a.p_note,
        ],
      )
      expect(rows[0]!.stored).toBe(rows[0]!.old)
    })

    it('a tab-padded note on retry is the same request: it replays', async () => {
      const a = args(japan, pair, { p_note: 'cash' })
      const first = await recordSettlement(alice, a)
      expect(first.status).toBe(200)
      pair = { ...pair, cap: pair.cap - 1n }
      const again = await recordSettlement(alice, { ...a, p_note: '\tcash\n' })
      expect(again.body).toEqual({ ...(first.body as object), replayed: true })
    })

    it('SAME_MEMBER: paying yourself', async () => {
      await leavesNothing(japan.groupId, async () => {
        expectError(
          await recordSettlement(
            alice,
            args(japan, { ...pair, to: pair.from }),
          ),
          '22023',
          'SAME_MEMBER',
        )
      })
    })

    it("SETTLEMENT_MEMBER_INVALID: another group's member, or nobody", async () => {
      await leavesNothing(japan.groupId, async () => {
        const cases: [Partial<Pair>, string][] = [
          [{ from: bobJapan.me.id }, 'from'],
          [{ to: bobJapan.me.id }, 'to'],
          [{ from: randomUUID() }, 'from'],
          [{ to: randomUUID() }, 'to'],
        ]
        for (const [over, detail] of cases) {
          const res = await recordSettlement(
            alice,
            args(japan, { ...pair, ...over }),
          )
          expectError(res, '22023', 'SETTLEMENT_MEMBER_INVALID')
          expect(pgError(res)).toMatchObject({ details: detail })
        }
      })
    })

    it.each([
      ['a removed payer', 'from'],
      ['a removed recipient', 'to'],
    ] as const)(
      '%s can still settle, under the same cap',
      async (_label, side) => {
        const p = await biggestPair(japan.groupId)
        const removed = side === 'from' ? p.from : p.to
        await pool.query(
          `update public.members set removed_at = now() where id = $1`,
          [removed],
        )
        try {
          await leavesNothing(japan.groupId, async () => {
            expectError(
              await recordSettlement(
                alice,
                args(japan, p, { p_amount_minor: String(p.cap + 1n) }),
              ),
              '22023',
              'AMOUNT_EXCEEDS_BALANCE',
            )
          })
          const res = await recordSettlement(alice, args(japan, p))
          expect(res.status).toBe(200)
        } finally {
          await pool.query(
            `update public.members set removed_at = null where id = $1`,
            [removed],
          )
        }
        pair = await biggestPair(japan.groupId)
      },
    )

    it('a removed caller is NOT_A_MEMBER', async () => {
      await pool.query(
        `update public.members set removed_at = now() where id = $1`,
        [japan.me.id],
      )
      try {
        await leavesNothing(japan.groupId, async () => {
          expectError(
            await recordSettlement(alice, args(japan, pair)),
            '42501',
            'NOT_A_MEMBER',
          )
        })
      } finally {
        await pool.query(
          `update public.members set removed_at = null where id = $1`,
          [japan.me.id],
        )
      }
    })
  })

  describe('authorization', () => {
    it('no session: no access to the function at all', async () => {
      const res = await recordSettlement(null, args(japan, pair))
      expect([401, 403]).toContain(res.status)
      expect(pgError(res).code).toBe('42501')
    })

    it.each([
      ['a permanent user with no groups', () => stranger],
      ["another guest, in alice's group", () => bob],
    ])('NOT_A_MEMBER: %s', async (_label, who) => {
      await leavesNothing(japan.groupId, async () => {
        expectError(
          await recordSettlement(who(), args(japan, pair)),
          '42501',
          'NOT_A_MEMBER',
        )
      })
    })

    it('NOT_A_MEMBER for a group that does not exist (no probing)', async () => {
      expectError(
        await recordSettlement(
          alice,
          args(japan, pair, { p_group_id: randomUUID() }),
        ),
        '42501',
        'NOT_A_MEMBER',
      )
    })

    it('no direct writes: inserting a settlement row is denied', async () => {
      const res = await rest(alice, 'settlements', {
        method: 'POST',
        body: { group_id: japan.groupId },
      })
      expect(res.status).toBe(403)
      expect(pgError(res).code).toBe('42501')
    })
  })

  describe('idempotency', () => {
    it('a double submit settles once and replays the first result', async () => {
      const a = args(japan, pair, { p_amount_minor: '7' })
      const before = await ledgerState(japan.groupId)
      const first = await recordSettlement(alice, a)
      const second = await recordSettlement(alice, a)
      expect(first.status).toBe(200)
      expect(second.body).toEqual({
        ...(first.body as SettleResult),
        replayed: true,
      })
      expect(await ledgerState(japan.groupId)).toEqual({
        ...before,
        settlements: before.settlements + 1,
        receipts: before.receipts + 1,
        revision: (first.body as SettleResult).ledger_revision,
      })
      pair = { ...pair, cap: pair.cap - 7n }
    })

    it('the same key with another amount is IDEMPOTENCY_CONFLICT', async () => {
      const a = args(japan, pair, { p_amount_minor: '3' })
      expect((await recordSettlement(alice, a)).status).toBe(200)
      pair = { ...pair, cap: pair.cap - 3n }
      await leavesNothing(japan.groupId, async () => {
        expectError(
          await recordSettlement(alice, { ...a, p_amount_minor: '4' }),
          '23505',
          'IDEMPOTENCY_CONFLICT',
        )
      })
    })

    it("an expense's key can't be reused for a settlement", async () => {
      const key = randomUUID()
      await pool.query(
        `insert into public.ledger_receipts
           (group_id, request_id, operation, request_hash, result, created_by)
         values ($1, $2, 'save_expense', repeat('0', 64), '{}', $3)`,
        [japan.groupId, key, alice.id],
      )
      await leavesNothing(japan.groupId, async () => {
        expectError(
          await recordSettlement(
            alice,
            args(japan, pair, { p_request_id: key }),
          ),
          '23505',
          'IDEMPOTENCY_CONFLICT',
        )
      })
    })

    it('a replay survives the settlement being deleted', async () => {
      const a = args(japan, pair, { p_amount_minor: '2' })
      const first = (await recordSettlement(alice, a)).body as SettleResult
      await pool.query(`delete from public.settlements where id = $1`, [
        first.settlement_id,
      ])
      await leavesNothing(japan.groupId, async () => {
        const again = await recordSettlement(alice, a)
        expect(again.body).toEqual({ ...first, replayed: true })
      })
    })
  })

  describe('concurrent settlements against one balance', () => {
    let dave: User
    let g: Fixture
    let p: Pair

    beforeEach(async () => {
      dave = await anonymousUser()
      g = await seededGroup(dave, 'grp_japan_2024')
      p = await biggestPair(g.groupId)
      expect(g.members).toHaveLength(4)
    })

    /** The two members outside the biggest pair. */
    function others(): [string, string] {
      const [x, y] = g.members
        .map((m) => m.id)
        .filter((id) => id !== p.from && id !== p.to)
      return [x!, y!]
    }

    /** `payer` pays a big expense that only `owes` shares. */
    async function debt(payer: string, owes: string) {
      const res = await saveExpense(
        dave,
        await validArgs(g, {
          p_amount_minor: '100000000000',
          p_payer_member_id: payer,
          p_participant_ids: [owes],
        }),
      )
      expect(res.status).toBe(200)
    }

    /**
     * Two settlements, each valid alone but not together, made to overlap
     * deterministically: A writes and holds its transaction open, B starts
     * and Postgres shows it waiting on the group's advisory lock
     * (pg_locks), A commits, B then sees A's write and is refused with
     * `refusal`. Afterwards: exactly one settlement, one revision bump, one
     * receipt, and none for B's request. Both transactions end whatever
     * fails, A first (see the finally).
     */
    async function race(a: SettleArgs, b: SettleArgs, refusal: string) {
      expect(b.p_request_id).not.toBe(a.p_request_id)
      const before = await ledgerState(g.groupId)
      const ta = await userTransaction(dave)
      let aOpen = true
      let tb: Awaited<ReturnType<typeof userTransaction>> | undefined
      try {
        tb = await userTransaction(dave)
        await ta.settle(a)
        const second = tb.settle(b)
        second.catch(() => {}) // awaited below; never unhandled
        expect(await waitsOnAdvisoryLock(tb.pid)).toBe(true)
        aOpen = false
        await ta.done('commit')
        await expect(second).rejects.toThrow(refusal)
      } finally {
        // A first: B's rollback queues behind its settle, which may be
        // blocked on a lock A holds. Ending A lets B finish, then end.
        try {
          if (aOpen) await ta.done('rollback')
        } finally {
          await tb?.done('rollback')
        }
      }
      expect(await ledgerState(g.groupId)).toEqual({
        ...before,
        settlements: before.settlements + 1,
        receipts: before.receipts + 1,
        revision: String(BigInt(before.revision) + 1n),
      })
      const { rows } = await pool.query(
        `select 1 from public.ledger_receipts
          where group_id = $1 and request_id = $2`,
        [g.groupId, b.p_request_id],
      )
      expect(rows).toHaveLength(0)
    }

    it('one debtor, two creditors: paying each in full lands once', async () => {
      // Both creditors are owed far more than the debtor owes, so either
      // payment of the debtor's whole debt is valid alone.
      const debtor = p.from
      const [c2, sink] = others()
      await debt(p.to, sink)
      await debt(c2, sink)
      const full = String(-(await nets(g.groupId)).get(debtor)!)
      await race(
        args(g, { from: debtor, to: p.to, cap: 0n }, { p_amount_minor: full }),
        args(g, { from: debtor, to: c2, cap: 0n }, { p_amount_minor: full }),
        'PAYER_NOT_OWING',
      )
      expect((await nets(g.groupId)).get(debtor)).toBe(0n)
    })

    it('one creditor, two debtors: paying them in full lands once', async () => {
      const creditor = p.to
      const [d2, source] = others()
      await debt(source, p.from)
      await debt(source, d2)
      const full = String((await nets(g.groupId)).get(creditor)!)
      await race(
        args(
          g,
          { from: p.from, to: creditor, cap: 0n },
          { p_amount_minor: full },
        ),
        args(g, { from: d2, to: creditor, cap: 0n }, { p_amount_minor: full }),
        'RECIPIENT_NOT_OWED',
      )
      expect((await nets(g.groupId)).get(creditor)).toBe(0n)
    })

    it('one pair, twice in full: the second waits on the lock and is refused', async () => {
      const n = await nets(g.groupId)
      // Whichever side the cap came from is square after the first; the
      // payer is checked first.
      const refusal =
        -n.get(p.from)! <= n.get(p.to)!
          ? 'PAYER_NOT_OWING'
          : 'RECIPIENT_NOT_OWED'
      const full = args(g, p, { p_amount_minor: String(p.cap) })
      await race(full, { ...full, p_request_id: randomUUID() }, refusal)
    })

    it('eight half-cap settlements at once: never over the cap', async () => {
      const half = p.cap / 2n
      expect(half).toBeGreaterThan(0n)
      const before = await ledgerState(g.groupId)
      const results = await Promise.all(
        Array.from({ length: 8 }, () =>
          recordSettlement(dave, args(g, p, { p_amount_minor: String(half) })),
        ),
      )
      expect(results.filter((r) => r.status === 200)).toHaveLength(2)
      expect((await ledgerState(g.groupId)).receipts).toBe(before.receipts + 2)
      const n = await nets(g.groupId)
      expect(n.get(p.from)!).toBeLessThanOrEqual(0n)
      expect(n.get(p.to)!).toBeGreaterThanOrEqual(0n)
    })
  })

  it('property: each accepted settlement cuts total |net| by 2x its amount', async () => {
    const erin = await anonymousUser()
    const g = await seededGroup(erin, 'grp_japan_2024')
    const ids = g.members.map((m) => m.id)
    const total = (n: Map<string, bigint>) =>
      [...n.values()].reduce((s, v) => s + abs(v), 0n)

    await fc.assert(
      fc.asyncProperty(
        fc.array(
          fc.record({
            from: fc.nat({ max: ids.length - 1 }),
            to: fc.nat({ max: ids.length - 1 }),
            // Per mille of the pair's cap; > 1000 overshoots on purpose.
            permille: fc.integer({ min: 1, max: 1200 }),
            // Or exactly at the boundary: cap - 1, cap, cap + 1.
            edge: fc.option(fc.integer({ min: -1, max: 1 })),
          }),
          { minLength: 1, maxLength: 6 },
        ),
        async (steps) => {
          // Each run in its own transaction as erin, rolled back: the
          // group starts from the same ledger every time.
          const tx = await userTransaction(erin)
          try {
            const read = async () => {
              const { rows } = await tx.query<{ id: string; net: string }>(
                `select member_id as id, net_minor::text as net
                   from public.group_balances where group_id = $1`,
                [g.groupId],
              )
              return new Map(rows.map((r) => [r.id, BigInt(r.net)]))
            }
            for (const s of steps) {
              if (s.from === s.to) continue
              const from = ids[s.from]!
              const to = ids[s.to]!
              const before = await read()
              const cap = min(-before.get(from)!, before.get(to)!)
              const amount =
                cap <= 0n
                  ? BigInt(s.permille)
                  : s.edge !== null && cap + BigInt(s.edge) > 0n
                    ? cap + BigInt(s.edge)
                    : (cap * BigInt(s.permille)) / 1000n || 1n
              await tx.query('savepoint step')
              let accepted = true
              try {
                await tx.settle(
                  args(
                    g,
                    { from, to, cap },
                    {
                      p_amount_minor: String(amount),
                    },
                  ),
                )
              } catch (e) {
                accepted = false
                await tx.query('rollback to savepoint step')
                expect(String(e)).toMatch(
                  /PAYER_NOT_OWING|RECIPIENT_NOT_OWED|AMOUNT_EXCEEDS_BALANCE/,
                )
              }
              const after = await read()
              // Accepted exactly when the cap allows it.
              expect(accepted).toBe(cap > 0n && amount <= cap)
              expect(total(after)).toBe(
                total(before) - (accepted ? 2n * amount : 0n),
              )
              expect([...after.values()].reduce((s, v) => s + v, 0n)).toBe(0n)
            }
          } finally {
            await tx.done('rollback')
          }
        },
      ),
      { numRuns: 40 },
    )
  })
})
