import {
  amountMinor,
  defaultDraft,
  draftFromRequest,
  fingerprint,
  firstErrorField,
  toRequest,
  validateDraft,
} from './draft'
import { rateView, type QuoteState } from '@/lib/fx/quote'
import { equalPreview, previewDifferences } from './preview'
import type { Draft, EntryContext, SavedExpense } from './types'

const id = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const ALEX = id(1)
const BEN = id(2)
const CARA = id(3)
const GONE = id(4)
const OTHER = id(100)
const FOOD = id(101)

const ctx: EntryContext = {
  userId: id(900),
  groupId: id(800),
  currency: 'USD',
  meId: ALEX,
  today: '2026-12-15',
  members: [
    { id: CARA, name: 'Cara', order: 2, active: true },
    { id: ALEX, name: 'Alex', order: 0, active: true },
    { id: BEN, name: 'Ben', order: 1, active: true },
    { id: GONE, name: 'Gone', order: 3, active: false },
  ],
  categories: [
    { id: FOOD, name: 'Food & Drink' },
    { id: OTHER, name: 'Other' },
  ],
}

const draft = (over: Partial<Draft> = {}): Draft => ({
  ...defaultDraft(ctx, null),
  amount: '100',
  description: 'Dinner',
  ...over,
})

describe('defaultDraft', () => {
  it('leaves a deleted account unticked, still choosable and valid (#28)', () => {
    const withDeleted: EntryContext = {
      ...ctx,
      members: ctx.members.map((m) =>
        m.id === BEN ? { ...m, accountDeleted: true } : m,
      ),
    }
    const d = defaultDraft(withDeleted, null)
    expect(d.participantIds).toEqual([CARA, ALEX])
    expect(
      validateDraft(
        { ...d, amount: '100', description: 'x', participantIds: [ALEX, BEN] },
        withDeleted,
      ),
    ).toEqual({})
  })

  it('you paid, every active member, today, Other', () => {
    expect(defaultDraft(ctx, null)).toEqual({
      amount: '',
      description: '',
      payerId: ALEX,
      participantIds: [CARA, ALEX, BEN],
      occurredOn: '2026-12-15',
      categoryId: OTHER,
      notes: '',
      splitType: 'equal',
      splitInputs: {},
    })
  })

  it('the last category when given', () => {
    expect(defaultDraft(ctx, FOOD).categoryId).toBe(FOOD)
  })

  it('Other when the last category is gone from the group', () => {
    expect(defaultDraft(ctx, id(199)).categoryId).toBe(OTHER)
  })
})

describe('validateDraft', () => {
  it('a valid draft has no errors', () => {
    expect(validateDraft(draft(), ctx)).toEqual({})
  })

  it.each([
    ['', 'Enter an amount.'],
    ['0', 'The amount must be more than zero.'],
    ['-5', 'The amount must be more than zero.'],
    ['12.345', 'Too many decimal places.'],
    ['1e3', 'Enter an amount like 12.50.'],
    ['1000000000000000', 'That amount is too large.'],
  ])('amount %j: %s', (amount, message) => {
    expect(validateDraft(draft({ amount }), ctx).amount).toBe(message)
  })

  // #121: the example is one the currency accepts.
  it.each([
    ['JPY', 'Enter an amount like 1250.'],
    ['USD', 'Enter an amount like 12.50.'],
    ['KWD', 'Enter an amount like 12.500.'],
  ] as const)('an unreadable %s amount: %s', (currency, message) => {
    const groupCtx = { ...ctx, currency }
    expect(
      validateDraft({ ...draft({ amount: '1e3' }), currency }, groupCtx).amount,
    ).toBe(message)
  })

  it('JPY has no decimals', () => {
    expect(
      validateDraft(draft({ amount: '1.5' }), { ...ctx, currency: 'JPY' })
        .amount,
    ).toBe('JPY has no decimals.')
  })

  it('tells an empty selection from a stale one', () => {
    expect(
      validateDraft(draft({ participantIds: [] }), ctx).participantIds,
    ).toBe('Pick at least one person to split with.')
    expect(
      validateDraft(draft({ participantIds: [ALEX, GONE] }), ctx)
        .participantIds,
    ).toBe('Someone you picked is no longer in the group.')
  })

  it('checks description, payer, date, category and notes', () => {
    const errors = validateDraft(
      draft({
        description: '  ',
        payerId: GONE,
        occurredOn: '2026-12-16',
        categoryId: id(555),
        notes: 'x'.repeat(1001),
      }),
      ctx,
    )
    expect(Object.keys(errors).sort()).toEqual(
      ['categoryId', 'description', 'notes', 'occurredOn', 'payerId'].sort(),
    )
    expect(firstErrorField(errors)).toBe('description')
  })
})

describe('toRequest', () => {
  it('minor units as a string, participants in member order, trimmed text', () => {
    const args = toRequest(
      draft({
        amount: '24.5',
        description: '  Taxi ',
        notes: '  ',
        participantIds: [CARA, ALEX],
      }),
      ctx,
      id(7),
    )
    expect(args).toEqual({
      p_group_id: ctx.groupId,
      p_request_id: id(7),
      p_amount_minor: '2450',
      p_currency: 'USD',
      p_payer_member_id: ALEX,
      p_participant_ids: [ALEX, CARA],
      p_occurred_on: '2026-12-15',
      p_category_id: OTHER,
      p_description: 'Taxi',
      p_notes: null,
    })
  })

  it('round-trips through draftFromRequest', () => {
    const d = draft({ amount: '24.50', participantIds: [ALEX, BEN] })
    const back = draftFromRequest(toRequest(d, ctx, id(7)), ctx)
    expect(back).toEqual({ ...d, notes: '' })
  })

  it('refuses a draft with no valid amount', () => {
    expect(() => toRequest(draft({ amount: 'x' }), ctx, id(7))).toThrow()
    expect(amountMinor(draft({ amount: 'x' }), ctx)).toBeNull()
  })

  it('fingerprint ignores the request id and participant order only', () => {
    const a = toRequest(draft(), ctx, id(7))
    const b = toRequest(draft(), ctx, id(8))
    expect(fingerprint(a)).toBe(fingerprint(b))
    expect(
      fingerprint({
        ...a,
        p_participant_ids: [...a.p_participant_ids].reverse(),
      }),
    ).toBe(fingerprint(a))
    expect(fingerprint({ ...a, p_amount_minor: '10001' })).not.toBe(
      fingerprint(a),
    )
  })
})

describe('equalPreview', () => {
  it('100.00 three ways: the leftover cent to the payer', () => {
    expect(equalPreview(draft({ payerId: BEN }), ctx)).toEqual([
      { memberId: ALEX, minor: 3333n },
      { memberId: BEN, minor: 3334n },
      { memberId: CARA, minor: 3333n },
    ])
  })

  it('a payer outside the split: the cent goes by member order', () => {
    expect(
      equalPreview(draft({ amount: '1.01', participantIds: [BEN, CARA] }), ctx),
    ).toEqual([
      { memberId: BEN, minor: 51n },
      { memberId: CARA, minor: 50n },
    ])
  })

  it('JPY splits whole yen', () => {
    expect(
      equalPreview(draft({ amount: '1000' }), { ...ctx, currency: 'JPY' })?.map(
        (s) => s.minor,
      ),
    ).toEqual([334n, 333n, 333n])
  })

  it('the largest amount stays exact', () => {
    const shares = equalPreview(draft({ amount: '9999999999999.99' }), ctx)!
    expect(shares.reduce((s, x) => s + x.minor, 0n)).toBe(999_999_999_999_999n)
  })

  it.each([
    ['no amount', { amount: '' }],
    ['nobody', { participantIds: [] }],
    ['a removed member', { participantIds: [ALEX, GONE] }],
    ['an unknown member', { participantIds: [ALEX, id(555)] }],
  ])('null for %s', (_label, over) => {
    expect(equalPreview(draft(over as Partial<Draft>), ctx)).toBeNull()
  })

  it('previewDifferences: empty when the server agrees, else each change', () => {
    const preview = equalPreview(draft(), ctx)
    const saved: SavedExpense = {
      expense_id: id(50),
      replayed: false,
      ledger_revision: '1',
      currency: 'USD',
      amount_minor: '10000',
      group_amount_minor: '10000',
      shares: [
        { member_id: ALEX, share_minor: '3334', owed_minor: '3334' },
        { member_id: BEN, share_minor: '3333', owed_minor: '3333' },
        { member_id: CARA, share_minor: '3333', owed_minor: '3333' },
      ],
    }
    expect(previewDifferences(preview, saved)).toEqual([])
    const moved = {
      ...saved,
      shares: [
        { member_id: ALEX, share_minor: '3333', owed_minor: '3333' },
        { member_id: BEN, share_minor: '3334', owed_minor: '3334' },
        { member_id: CARA, share_minor: '3333', owed_minor: '3333' },
      ],
    }
    expect(previewDifferences(preview, moved)).toEqual([
      { memberId: ALEX, previewed: 3334n, saved: 3333n },
      { memberId: BEN, previewed: 3333n, saved: 3334n },
    ])
  })
})

describe('a foreign currency (#12)', () => {
  const quote = {
    kind: 'ready' as const,
    quote: {
      rate: '0.0067',
      providerUpdatedAt: new Date('2026-12-15T00:00:00Z'),
      nextUpdateAt: new Date('2026-12-16T00:00:00Z'),
    },
    checkedAt: new Date('2026-12-15T03:00:00Z'),
  }
  const view = (d: Draft, q: QuoteState = quote) =>
    rateView({
      from: d.currency ?? 'USD',
      to: 'USD',
      minor: amountMinor(d, ctx),
      manualText: d.manualRate ?? '',
      quote: q,
    })

  it('a typed rate is bound to the group currency it was typed against (#173 A)', () => {
    const jpy = draft({
      currency: 'JPY',
      amount: '3000',
      manualRate: '0.008',
      manualRateTo: 'USD',
    })
    const typed = rateView({
      from: 'JPY',
      to: 'EUR',
      minor: 3000n,
      manualText: '0.008',
      quote: { kind: 'error' },
    })
    const eur = { ...ctx, currency: 'EUR' as const }
    expect(validateDraft(jpy, eur, typed).rate).toBe(
      'The group’s currency is now EUR. Enter the rate in EUR again.',
    )
    expect(() => toRequest(jpy, eur, id(7))).toThrow()
    // Against its own target, it stands.
    expect(validateDraft(jpy, ctx, view(jpy)).rate).toBeUndefined()
    expect(toRequest(jpy, ctx, id(7)).p_manual_rate).toBe('0.008')
  })

  it('parses the amount in the expense’s currency', () => {
    expect(amountMinor(draft({ currency: 'JPY', amount: '2400' }), ctx)).toBe(
      2400n,
    )
    expect(
      validateDraft(draft({ currency: 'JPY', amount: '24.5' }), ctx).amount,
    ).toBe('JPY has no decimals.')
  })

  it('sends the currency, and a typed rate only for a foreign one, canonical', () => {
    const jpy = draft({ currency: 'JPY', amount: '2400' })
    expect(toRequest(jpy, ctx, id(7))).toMatchObject({
      p_currency: 'JPY',
      p_amount_minor: '2400',
    })
    expect(toRequest(jpy, ctx, id(7))).not.toHaveProperty('p_manual_rate')
    expect(
      toRequest({ ...jpy, manualRate: '0.00700' }, ctx, id(7)).p_manual_rate,
    ).toBe('0.007')
    // Validated as typed, never trimmed (§3): spaces are no rate.
    expect(() =>
      toRequest({ ...jpy, manualRate: ' 0.007 ' }, ctx, id(7)),
    ).toThrow()
    // The group's own currency never sends one (FX_RATE_NOT_ALLOWED).
    expect(
      toRequest(draft({ manualRate: '1.1' }), ctx, id(7)),
    ).not.toHaveProperty('p_manual_rate')
  })

  it('round-trips a stored foreign request, rate included', () => {
    const args = toRequest(
      draft({ currency: 'KWD', amount: '1.5', manualRate: '3.25' }),
      ctx,
      id(7),
    )
    const back = draftFromRequest(args, ctx)
    expect(back).toMatchObject({
      currency: 'KWD',
      amount: '1.500',
      manualRate: '3.25',
    })
    expect(fingerprint(toRequest(back, ctx, id(8)))).toBe(fingerprint(args))
  })

  it('treats "0.50" and "0.5" as the same save', () => {
    const a = toRequest(
      draft({ currency: 'EUR', manualRate: '0.50' }),
      ctx,
      id(7),
    )
    const b = toRequest(
      draft({ currency: 'EUR', manualRate: '0.5' }),
      ctx,
      id(8),
    )
    expect(fingerprint(a)).toBe(fingerprint(b))
  })

  it('requires a rate when the market has none, and checks a typed one', () => {
    const jpy = draft({ currency: 'JPY', amount: '2400' })
    expect(
      validateDraft(jpy, ctx, view(jpy, { kind: 'missing' })).rate,
    ).toMatch(/no market rate/)
    const typed = { ...jpy, manualRate: '.5' }
    expect(validateDraft(typed, ctx, view(typed)).rate).toMatch(/like 0\.0067/)
    expect(firstErrorField(validateDraft(typed, ctx, view(typed)))).toBe('rate')
    expect(validateDraft(jpy, ctx, view(jpy))).toEqual({})
  })

  it('refuses an amount that converts to nothing', () => {
    const tiny = draft({ currency: 'JPY', amount: '1', manualRate: '0.004' })
    expect(validateDraft(tiny, ctx, view(tiny)).amount).toMatch(
      /less than the smallest amount in USD/,
    )
  })

  it('lets a stale market rate save', () => {
    const jpy = draft({ currency: 'JPY', amount: '2400' })
    const stale = { ...quote, checkedAt: new Date('2026-12-20T00:00:00Z') }
    expect(validateDraft(jpy, ctx, view(jpy, stale))).toEqual({})
  })
})
