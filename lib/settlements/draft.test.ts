import fc from 'fast-check'
import {
  defaultSettleDraft,
  firstSettleError,
  paymentCap,
  settleAmountMinor,
  settleCap,
  settleDraftFromRequest,
  settleFingerprint,
  settleShortcuts,
  suggestedAmount,
  toSettleRequest,
  validateSettleDraft,
} from './draft'
import { rateView } from '@/lib/fx/quote'
import type { SettleContext, SettleMember } from './types'

const id = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const ME = id(1)
const ALEX = id(2)
const SAM = id(3)
const JO = id(4)

const member = (
  n: number,
  name: string,
  net: bigint,
  removed = false,
): SettleMember => ({ id: id(n), name, order: n, removed, net })

// You owe 45.00; Alex is owed 30.00, Sam 25.00; Jo owes 10.00.
const ctx: SettleContext = {
  userId: 'user-1',
  groupId: id(99),
  currency: 'USD',
  meId: ME,
  today: '2024-03-20',
  members: [
    member(1, 'You', -4500n),
    member(2, 'Alex', 3000n),
    member(3, 'Sam', 2500n),
    member(4, 'Jo', -1000n),
  ],
}

describe('settleCap', () => {
  it('is the smaller of what the payer owes and the recipient is owed', () => {
    expect(settleCap(ctx, ME, ALEX)).toBe(3000n)
    expect(settleCap(ctx, JO, SAM)).toBe(1000n)
  })

  it('is zero when the payer does not owe or the recipient is not owed', () => {
    expect(settleCap(ctx, ALEX, ME)).toBe(0n)
    expect(settleCap(ctx, ME, JO)).toBe(0n)
    expect(settleCap(ctx, ME, ME)).toBe(0n)
    expect(settleCap(ctx, ME, 'nobody')).toBe(0n)
  })
})

describe('suggestedAmount (the settleAmount URL param)', () => {
  it('takes a plain positive integer within the live cap', () => {
    expect(suggestedAmount(ctx, ME, ALEX, '2000')).toBe(2000n)
    expect(suggestedAmount(ctx, ME, ALEX, '3000')).toBe(3000n)
  })
  it.each([
    ['over the cap (stale)', '3001'],
    ['zero', '0'],
    ['negative', '-5'],
    ['a decimal', '20.00'],
    ['leading zero', '0200'],
    ['spaces', ' 200'],
    ['exponent', '1e3'],
    ['too long', '1'.repeat(19)],
    ['absent', null],
  ])('drops it silently when %s', (_, raw) => {
    expect(suggestedAmount(ctx, ME, ALEX, raw)).toBeNull()
  })
  it('drops it for a pair that cannot settle', () => {
    expect(suggestedAmount(ctx, ALEX, ME, '100')).toBeNull()
  })
  it('prefills the draft with it, else the cap', () => {
    expect(defaultSettleDraft(ctx, ME, ALEX, 2000n).amount).toBe('20.00')
    expect(defaultSettleDraft(ctx, ME, ALEX, null).amount).toBe('30.00')
  })
})

describe('defaultSettleDraft', () => {
  it('prefills the cap, exactly, as an amount', () => {
    expect(defaultSettleDraft(ctx, ME, ALEX)).toEqual({
      fromId: ME,
      toId: ALEX,
      amount: '30.00',
      occurredOn: '2024-03-20',
      note: '',
    })
  })

  it('leaves the amount empty when the pair cannot settle', () => {
    expect(defaultSettleDraft(ctx, ALEX, ME).amount).toBe('')
  })

  it('keeps every digit of a total beyond 2^53', () => {
    const big: SettleContext = {
      ...ctx,
      members: [
        member(1, 'You', -999_999_999_999_999n),
        member(2, 'Alex', 999_999_999_999_999n),
      ],
    }
    expect(defaultSettleDraft(big, ME, ALEX).amount).toBe('9999999999999.99')
  })

  it('never prefills more than one payment can carry', () => {
    // Balances aggregate many expenses: they can pass the RPC's 15 digits.
    const huge: SettleContext = {
      ...ctx,
      members: [
        member(1, 'You', -5_000_000_000_000_000n),
        member(2, 'Alex', 5_000_000_000_000_000n),
      ],
    }
    expect(settleCap(huge, ME, ALEX)).toBe(5_000_000_000_000_000n)
    expect(paymentCap(huge, ME, ALEX)).toBe(999_999_999_999_999n)
    const draft = defaultSettleDraft(huge, ME, ALEX)
    expect(draft.amount).toBe('9999999999999.99')
    expect(validateSettleDraft(draft, huge)).toEqual({})
    expect(
      validateSettleDraft({ ...draft, amount: '10000000000000' }, huge).amount,
    ).toBe(
      'At most $9,999,999,999,999.99 in one payment: record a larger balance as several payments.',
    )
  })
})

describe('settleShortcuts', () => {
  it('offers you a payment to each creditor, and each debtor paying you', () => {
    const owed: SettleContext = {
      ...ctx,
      members: [
        member(1, 'You', 3500n),
        member(2, 'Alex', -2500n),
        member(3, 'Sam', 0n),
        member(4, 'Jo', -1000n),
      ],
    }
    expect(settleShortcuts(owed)).toEqual(
      new Map([
        [ALEX, { fromId: ALEX, toId: ME, label: 'Alex paid you' }],
        [JO, { fromId: JO, toId: ME, label: 'Jo paid you' }],
      ]),
    )
    expect(settleShortcuts(ctx)).toEqual(
      new Map([
        [ALEX, { fromId: ME, toId: ALEX, label: 'Pay Alex' }],
        [SAM, { fromId: ME, toId: SAM, label: 'Pay Sam' }],
      ]),
    )
  })

  it('without a member of your own, pairs each row with the largest opposite', () => {
    const none = { ...ctx, meId: null, members: ctx.members.slice(1) }
    // Alex and Sam are owed; Jo owes. Jo is the only debtor.
    expect(settleShortcuts(none)).toEqual(
      new Map([
        [ALEX, { fromId: JO, toId: ALEX, label: 'Record payment' }],
        [SAM, { fromId: JO, toId: SAM, label: 'Record payment' }],
        // Alex is owed the most.
        [JO, { fromId: JO, toId: ALEX, label: 'Record payment' }],
      ]),
    )
  })

  it('offers nothing when everyone is settled', () => {
    const settled = {
      ...ctx,
      members: ctx.members.map((m) => ({ ...m, net: 0n })),
    }
    expect(settleShortcuts(settled).size).toBe(0)
  })
})

describe('validateSettleDraft', () => {
  const draft = defaultSettleDraft(ctx, ME, ALEX)

  it('accepts the prefilled draft and a partial payment', () => {
    expect(validateSettleDraft(draft, ctx)).toEqual({})
    expect(validateSettleDraft({ ...draft, amount: '0.01' }, ctx)).toEqual({})
  })

  it('explains the net cap, in words for you and for others', () => {
    expect(validateSettleDraft({ ...draft, amount: '30.01' }, ctx)).toEqual({
      amount: 'At most $30.00: what Alex is owed.',
    })
    expect(
      validateSettleDraft({ ...draft, toId: SAM, amount: '45' }, ctx).amount,
    ).toBe('At most $25.00: what Sam is owed.')
    const bigCreditor: SettleContext = {
      ...ctx,
      members: [member(1, 'You', -1000n), member(2, 'Alex', 1000n)],
    }
    expect(
      validateSettleDraft({ ...draft, amount: '10.01' }, bigCreditor).amount,
    ).toBe('At most $10.00: what you owe.')
    expect(
      validateSettleDraft(
        { ...draft, fromId: JO, toId: ALEX, amount: '20' },
        ctx,
      ).amount,
    ).toBe('At most $10.00: what Jo owes.')
  })

  it('blocks paying someone who is not owed, or from someone who owes nothing', () => {
    expect(validateSettleDraft({ ...draft, toId: JO }, ctx).toId).toBe(
      "Jo isn't owed anything.",
    )
    expect(
      validateSettleDraft({ ...draft, fromId: ALEX, toId: SAM }, ctx).fromId,
    ).toBe("Alex doesn't owe anything.")
    const owed = {
      ...ctx,
      members: [member(1, 'You', 100n), member(2, 'Alex', -100n)],
    }
    expect(validateSettleDraft(draft, owed).fromId).toBe(
      "You don't owe anything.",
    )
    expect(
      validateSettleDraft({ ...draft, fromId: ALEX, toId: ME }, ctx).toId,
    ).toBe("You aren't owed anything.")
  })

  it('needs two different members of the group', () => {
    expect(validateSettleDraft({ ...draft, fromId: '' }, ctx).fromId).toBe(
      'Choose who paid.',
    )
    expect(validateSettleDraft({ ...draft, toId: '' }, ctx).toId).toBe(
      'Choose who was paid.',
    )
    expect(validateSettleDraft({ ...draft, toId: ME }, ctx).toId).toBe(
      'Choose someone other than the payer.',
    )
  })

  it('checks the amount, date and note', () => {
    expect(validateSettleDraft({ ...draft, amount: '' }, ctx).amount).toBe(
      'Enter an amount.',
    )
    expect(validateSettleDraft({ ...draft, amount: '0' }, ctx).amount).toBe(
      'The amount must be more than zero.',
    )
    expect(validateSettleDraft({ ...draft, amount: '1.234' }, ctx).amount).toBe(
      'Too many decimal places.',
    )
    expect(
      validateSettleDraft({ ...draft, occurredOn: '2024-03-21' }, ctx)
        .occurredOn,
    ).toBe("The date can't be in the future.")
    expect(
      validateSettleDraft({ ...draft, note: 'x'.repeat(501) }, ctx).note,
    ).toBe('Keep the note under 501 characters.')
  })

  // #121: the example is one the currency accepts.
  it.each([
    ['JPY', 'Enter an amount like 1250.'],
    ['USD', 'Enter an amount like 12.50.'],
    ['KWD', 'Enter an amount like 12.500.'],
  ] as const)('an unreadable %s amount: %s', (currency, message) => {
    const groupCtx = { ...ctx, currency }
    expect(
      validateSettleDraft({ ...draft, amount: '1e3', currency }, groupCtx)
        .amount,
    ).toBe(message)
  })

  it('lets a removed member with a balance settle', () => {
    const removed = {
      ...ctx,
      members: [member(1, 'You', -100n), member(2, 'Alex', 100n, true)],
    }
    expect(
      validateSettleDraft(defaultSettleDraft(removed, ME, ALEX), removed),
    ).toEqual({})
  })

  it('focuses the first problem in form order', () => {
    expect(firstSettleError({ note: 'x', amount: 'y' })).toBe('amount')
    expect(firstSettleError({})).toBeNull()
  })
})

describe('toSettleRequest', () => {
  it('sends what was entered, as minor-unit strings', () => {
    expect(
      toSettleRequest(
        { ...defaultSettleDraft(ctx, ME, ALEX), amount: ' 12.5 ', note: '  ' },
        ctx,
        id(50),
      ),
    ).toEqual({
      p_group_id: id(99),
      p_request_id: id(50),
      p_from_member: ME,
      p_to_member: ALEX,
      p_amount_minor: '1250',
      p_currency: 'USD',
      p_occurred_on: '2024-03-20',
      p_note: null,
    })
  })

  it('fingerprints the payload without its request id', () => {
    const draft = defaultSettleDraft(ctx, ME, ALEX)
    expect(settleFingerprint(toSettleRequest(draft, ctx, id(50)))).toBe(
      settleFingerprint(toSettleRequest(draft, ctx, id(51))),
    )
    expect(settleFingerprint(toSettleRequest(draft, ctx, id(50)))).not.toBe(
      settleFingerprint(
        toSettleRequest({ ...draft, amount: '1' }, ctx, id(50)),
      ),
    )
  })
})

describe('the prefill, on any balanced group', () => {
  // Nets that sum to zero, as the ledger guarantees.
  const group = fc
    .array(fc.bigInt({ min: -(10n ** 17n), max: 10n ** 17n }), {
      minLength: 1,
      maxLength: 8,
    })
    .map((nets): SettleContext => {
      const sum = nets.reduce((a, b) => a + b, 0n)
      const all = [...nets, -sum]
      return {
        ...ctx,
        members: all.map((net, i) => member(i + 1, `M${i}`, net)),
      }
    })

  it('always passes the cap and moves both nets toward zero without crossing', () => {
    fc.assert(
      fc.property(group, fc.nat(), fc.nat(), (g, a, b) => {
        const from = g.members[a % g.members.length]
        const to = g.members[b % g.members.length]
        const cap = settleCap(g, from.id, to.id)
        if (cap === 0n) {
          expect(defaultSettleDraft(g, from.id, to.id).amount).toBe('')
          return
        }
        const draft = defaultSettleDraft(g, from.id, to.id)
        expect(validateSettleDraft(draft, g)).toEqual({})
        const sent = BigInt(toSettleRequest(draft, g, id(7)).p_amount_minor)
        // The cap, or the most one payment can carry.
        expect(sent).toBe(paymentCap(g, from.id, to.id))
        expect(sent <= cap && sent <= 999_999_999_999_999n).toBe(true)
        const fromAfter = from.net + sent
        const toAfter = to.net - sent
        expect(fromAfter <= 0n && fromAfter > from.net).toBe(true)
        expect(toAfter >= 0n && toAfter < to.net).toBe(true)
      }),
    )
  })
})

describe('a payment in another currency (#12)', () => {
  const quote = (rate: string) => ({
    kind: 'ready' as const,
    quote: {
      rate,
      providerUpdatedAt: new Date('2024-03-20T00:00:00Z'),
      nextUpdateAt: new Date('2024-03-21T00:00:00Z'),
    },
    checkedAt: new Date('2024-03-20T03:00:00Z'),
  })
  const pay = (amount: string, manualRate = '') => ({
    ...defaultSettleDraft(ctx, ME, ALEX),
    currency: 'EUR' as const,
    amount,
    manualRate,
  })
  const view = (d: ReturnType<typeof pay>, rate = '1.1') =>
    rateView({
      from: 'EUR',
      to: 'USD',
      minor: settleAmountMinor(d, ctx),
      manualText: d.manualRate,
      quote: quote(rate),
    })

  it('checks the cap once converted, in the group currency', () => {
    // You can pay Alex at most $30.00: €27.27 is $30.00, €27.28 is $30.01.
    expect(validateSettleDraft(pay('27.27'), ctx, view(pay('27.27')))).toEqual(
      {},
    )
    expect(
      validateSettleDraft(pay('27.28'), ctx, view(pay('27.28'))).amount,
    ).toBe("That's about $30.01 at this rate: at most $30.00 can be settled.")
  })

  it('points at the currency when no payment in it fits (§6 NO_PAYMENT_FITS)', () => {
    // A $0.01 balance at a manual 2 USD/EUR: even €0.01 is $0.02.
    const tiny: SettleContext = {
      ...ctx,
      members: [member(1, 'You', -1n), member(2, 'Alex', 1n)],
    }
    const d = pay('0.01', '2')
    const v = rateView({
      from: 'EUR',
      to: 'USD',
      minor: 1n,
      manualText: '2',
      quote: quote('1.1'),
    })
    const errors = validateSettleDraft(d, tiny, v)
    expect(errors.amount).toBeUndefined()
    expect(errors.currency).toBe(
      "No payment in EUR fits this balance at this rate. Record it in the group's currency instead.",
    )
    expect(firstSettleError(errors)).toBe('currency')
    // At 1.5, €0.01 is $0.015 → $0.02 (half-even): still none fits.
    // At 1.4, €0.01 is $0.014 → $0.01: that fits, so a larger one is an
    // amount problem.
    const d2 = pay('0.02', '1.4')
    const v2 = rateView({
      from: 'EUR',
      to: 'USD',
      minor: 2n,
      manualText: '1.4',
      quote: quote('1.1'),
    })
    const e2 = validateSettleDraft(d2, tiny, v2)
    expect(e2.currency).toBeUndefined()
    expect(e2.amount).toMatch(/at most \$0\.01 can be settled/)
  })

  it('refuses a payment that converts to nothing', () => {
    const d = pay('0.01', '0.4')
    expect(validateSettleDraft(d, ctx, view(d)).amount).toMatch(
      /less than the smallest amount in USD/,
    )
  })

  it('requires a rate when there is none, and reports a typed one’s problem', () => {
    const d = pay('10')
    const missing = rateView({
      from: 'EUR',
      to: 'USD',
      minor: 1000n,
      manualText: '',
      quote: { kind: 'missing' },
    })
    expect(validateSettleDraft(d, ctx, missing).rate).toMatch(/no market rate/)
    const bad = pay('10', '0')
    expect(validateSettleDraft(bad, ctx, view(bad)).rate).toMatch(
      /more than zero/,
    )
  })

  it('sends its currency and a canonical typed rate', () => {
    expect(toSettleRequest(pay('10', '1.10'), ctx, id(50))).toMatchObject({
      p_currency: 'EUR',
      p_amount_minor: '1000',
      p_manual_rate: '1.1',
    })
    expect(toSettleRequest(pay('10'), ctx, id(50))).not.toHaveProperty(
      'p_manual_rate',
    )
  })

  it('refuses a typed rate with spaces rather than trimming it (§3)', () => {
    const d = pay('10', ' 1.1 ')
    expect(validateSettleDraft(d, ctx, view(d)).rate).toMatch(/like 0\.0067/)
    expect(() => toSettleRequest(d, ctx, id(50))).toThrow()
  })

  it('round-trips a stored request', () => {
    const args = toSettleRequest(pay('10', '1.1'), ctx, id(50))
    expect(settleDraftFromRequest(args, ctx)).toMatchObject({
      currency: 'EUR',
      amount: '10.00',
      manualRate: '1.1',
    })
  })
})
