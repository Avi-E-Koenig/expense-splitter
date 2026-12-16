import { settledMessage, settledRateNote } from './announce'
import type { RecordedSettlement, SettleContext } from './types'

const id = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const ctx: SettleContext = {
  userId: 'u',
  groupId: id(99),
  currency: 'USD',
  meId: id(1),
  today: '2024-03-20',
  members: [
    { id: id(1), name: 'Avi', order: 1, removed: false, net: -4500n },
    { id: id(2), name: 'Alex', order: 2, removed: false, net: 3000n },
    { id: id(3), name: 'Jo', order: 3, removed: false, net: 1500n },
  ],
}

const result = (
  from: number,
  to: number,
  amount: string,
  fromNet: string,
  toNet: string,
  remaining: string,
): RecordedSettlement => ({
  settlement_id: id(70),
  replayed: false,
  ledger_revision: '9',
  currency: 'USD',
  amount_minor: amount,
  group_amount_minor: amount,
  from_member: id(from),
  to_member: id(to),
  from_net_minor: fromNet,
  to_net_minor: toNet,
  remaining_minor: remaining,
})

describe('settledMessage', () => {
  it('says who paid whom, in words for you', () => {
    expect(
      settledMessage(result(1, 2, '1000', '-3500', '2000', '2000'), ctx),
    ).toBe(
      'Settlement recorded: you paid Alex $10.00. Up to $20.00 more can be settled between you and Alex.',
    )
    expect(settledMessage(result(2, 1, '1000', '0', '500', '0'), ctx)).toBe(
      'Settlement recorded: Alex paid you $10.00. Alex is settled up.',
    )
    expect(settledMessage(result(3, 2, '1500', '0', '0', '0'), ctx)).toBe(
      'Settlement recorded: Jo paid Alex $15.00. Jo and Alex are settled up.',
    )
  })

  it('says when you are square, or the recipient is', () => {
    expect(settledMessage(result(1, 2, '4500', '0', '-1500', '0'), ctx)).toBe(
      "Settlement recorded: you paid Alex $45.00. You're settled up.",
    )
    expect(settledMessage(result(1, 2, '3000', '-1500', '0', '0'), ctx)).toBe(
      'Settlement recorded: you paid Alex $30.00. Alex is settled up.',
    )
  })

  it('a replay confirms the payment, with no claim about balances now', () => {
    // A replay returns the nets the first call left, not today's.
    const replay = {
      ...result(1, 2, '4500', '0', '-1500', '0'),
      replayed: true,
    }
    expect(settledMessage(replay, ctx)).toBe(
      'Settlement recorded: you paid Alex $45.00. It had already gone through; the balances show where things stand now.',
    )
  })

  it('works without a member of your own', () => {
    expect(
      settledMessage(result(1, 2, '1000', '-3500', '2000', '2000'), {
        ...ctx,
        meId: null,
      }),
    ).toBe(
      'Settlement recorded: Avi paid Alex $10.00. Up to $20.00 more can be settled between Avi and Alex.',
    )
  })
})

describe('a payment in another currency (#12)', () => {
  it('says what was paid and about what it came to', () => {
    expect(
      settledMessage(
        {
          ...result(1, 2, '1608', '-2892', '1392', '1392'),
          currency: 'JPY',
          amount_minor: '2400',
        },
        ctx,
      ),
    ).toBe(
      'Settlement recorded: you paid Alex ¥2,400 (about $16.08). Up to $13.92 more can be settled between you and Alex.',
    )
  })
})

describe('settledRateNote (the preview vs the confirmed conversion)', () => {
  const jpy = {
    ...result(1, 2, '1610', '-2890', '1390', '1390'),
    currency: 'JPY',
    amount_minor: '2400',
  }

  it('says both when the rate moved between the preview and the save', () => {
    expect(settledRateNote(jpy, ctx, 1608n)).toBe(
      'Recorded at the current rate: $16.10 (the preview said $16.08).',
    )
  })

  it('says nothing when they agree, or with nothing previewed', () => {
    expect(settledRateNote(jpy, ctx, 1610n)).toBeNull()
    expect(settledRateNote(jpy, ctx, null)).toBeNull()
  })
})
