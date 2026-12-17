import {
  readUnconfirmed,
  writeUnconfirmed as writeExpense,
} from '@/lib/expenses/storage'
import type { SaveExpenseArgs } from '@/lib/expenses/types'
import { settleOutcomeOfError, settleSettles } from './outcome'
import {
  clearUnconfirmedSettlement,
  readUnconfirmedSettlement,
  writeUnconfirmedSettlement,
} from './storage'
import type { RecordSettlementArgs } from './types'

const GROUP = '00000000-0000-4000-8000-000000000099'
const REQ = '00000000-0000-4000-8000-000000000050'
const ALEX = '00000000-0000-4000-8000-000000000002'
const ME = '00000000-0000-4000-8000-000000000001'

const settlement: RecordSettlementArgs = {
  p_group_id: GROUP,
  p_request_id: REQ,
  p_from_member: ME,
  p_to_member: ALEX,
  p_amount_minor: '4500',
  p_currency: 'USD',
  p_occurred_on: '2024-03-20',
  p_note: null,
}

const expense: SaveExpenseArgs = {
  p_group_id: GROUP,
  p_request_id: '00000000-0000-4000-8000-000000000051',
  p_amount_minor: '1200',
  p_currency: 'USD',
  p_payer_member_id: ME,
  p_participant_ids: [ME, ALEX],
  p_occurred_on: '2024-03-20',
  p_category_id: 'cat',
  p_description: 'Lunch',
  p_notes: null,
}

describe('settleOutcomeOfError', () => {
  // #121: INVALID_AMOUNT's example is in the payment's currency.
  it.each([
    ['JPY', 'Enter an amount like 1250.'],
    ['USD', 'Enter an amount like 12.50.'],
    ['KWD', 'Enter an amount like 12.500.'],
  ])('INVALID_AMOUNT in %s: %s', (currency, message) => {
    expect(
      settleOutcomeOfError({ message: 'INVALID_AMOUNT' }, 400, currency),
    ).toEqual({
      status: 'rejected',
      code: 'INVALID_AMOUNT',
      field: 'amount',
      message,
    })
  })

  it('points each net-cap refusal at its field, as stale', () => {
    expect(
      settleOutcomeOfError({ message: 'PAYER_NOT_OWING' }, 400, 'USD'),
    ).toMatchObject({ field: 'fromId', stale: true })
    expect(
      settleOutcomeOfError({ message: 'RECIPIENT_NOT_OWED' }, 400, 'USD'),
    ).toMatchObject({ field: 'toId', stale: true })
    expect(
      settleOutcomeOfError(
        { message: 'AMOUNT_EXCEEDS_BALANCE', details: '3000' },
        400,
        'USD',
      ),
    ).toEqual({
      status: 'rejected',
      code: 'AMOUNT_EXCEEDS_BALANCE',
      field: 'amount',
      stale: true,
      message:
        'Balances changed: at most $30.00 can be settled now. Refresh to see them.',
    })
    expect(
      settleOutcomeOfError(
        { message: 'SETTLEMENT_MEMBER_INVALID', details: 'to' },
        400,
        'USD',
      ),
    ).toMatchObject({ field: 'toId', stale: true })
  })

  it('maps the input checks and treats no answer as unknown', () => {
    expect(
      settleOutcomeOfError({ message: 'SAME_MEMBER' }, 400, 'USD'),
    ).toMatchObject({ field: 'toId' })
    expect(
      settleOutcomeOfError({ message: 'NOTE_INVALID' }, 400, 'USD'),
    ).toMatchObject({ field: 'note' })
    expect(settleOutcomeOfError(null, 0, 'USD')).toEqual({ status: 'unknown' })
    expect(settleOutcomeOfError({ message: 'x' }, 502, 'USD')).toEqual({
      status: 'unknown',
    })
    expect(settleOutcomeOfError({ message: 'WHAT' }, 400, 'USD')).toMatchObject(
      {
        status: 'rejected',
        code: 'WHAT',
      },
    )
  })
})

describe('settleSettles', () => {
  const refused = (code: string) =>
    settleOutcomeOfError({ message: code }, 400, 'USD')

  it('a refusal after the replay lookup settles a retry', () => {
    for (const code of [
      'PAYER_NOT_OWING',
      'RECIPIENT_NOT_OWED',
      'AMOUNT_EXCEEDS_BALANCE',
      'SETTLEMENT_MEMBER_INVALID',
      'FX_RATE_REQUIRED',
    ]) {
      expect(settleSettles(refused(code), true)).toBe(true)
    }
  })

  it('a refusal before it does not (the first send may have committed)', () => {
    for (const code of ['SAME_MEMBER', 'NOT_A_MEMBER', 'SESSION_CHANGED']) {
      expect(settleSettles(refused(code), true)).toBe(false)
      expect(settleSettles(refused(code), false)).toBe(true)
    }
    expect(settleSettles({ status: 'unknown' }, false)).toBe(false)
  })
})

describe('unconfirmed settlements', () => {
  beforeEach(() => localStorage.clear())

  it('round-trip per user and group, and clear', () => {
    const save = { userId: 'u1', args: settlement, sentAt: '2024-03-20T10:00Z' }
    writeUnconfirmedSettlement(save)
    expect(readUnconfirmedSettlement('u1', GROUP)).toEqual(save)
    expect(readUnconfirmedSettlement('u2', GROUP)).toBeNull()
    clearUnconfirmedSettlement('u1', GROUP, REQ)
    expect(readUnconfirmedSettlement('u1', GROUP)).toBeNull()
  })

  it('never read an expense draft, nor the expense form a settlement', () => {
    writeExpense({ userId: 'u1', args: expense, sentAt: '2024-03-20T10:00Z' })
    writeUnconfirmedSettlement({
      userId: 'u1',
      args: settlement,
      sentAt: '2024-03-20T09:00Z',
    })
    // Separate key spaces…
    const keys = Object.keys(localStorage)
    expect(keys.filter((k) => k.includes(':unconfirmed:'))).toHaveLength(1)
    expect(
      keys.filter((k) => k.includes(':unconfirmed-settlement:')),
    ).toHaveLength(1)
    // …and each form reads only its own record, both of them intact.
    expect(readUnconfirmed('u1', GROUP)?.args).toEqual(expense)
    expect(readUnconfirmedSettlement('u1', GROUP)?.args).toEqual(settlement)
    expect(Object.keys(localStorage)).toHaveLength(2)
  })

  it('drops a malformed record', () => {
    localStorage.setItem(
      `expense-splitter:unconfirmed-settlement:u1:${GROUP}:${REQ}`,
      JSON.stringify({
        userId: 'u1',
        sentAt: 'x',
        args: { ...settlement, p_amount_minor: '1e9' },
      }),
    )
    expect(readUnconfirmedSettlement('u1', GROUP)).toBeNull()
    expect(localStorage.length).toBe(0)
  })
})

describe('#12’s settlement refusals', () => {
  it('NO_PAYMENT_FITS offers the group currency, on the currency', () => {
    expect(
      settleOutcomeOfError({ message: 'NO_PAYMENT_FITS' }, 400, 'JPY'),
    ).toMatchObject({
      field: 'currency',
      message:
        "No payment in JPY fits this balance at this rate. Record it in the group's currency instead.",
    })
  })

  it('AMOUNT_EXCEEDS_BALANCE states the cap in the payment currency', () => {
    expect(
      settleOutcomeOfError(
        { message: 'AMOUNT_EXCEEDS_BALANCE', details: '6716' },
        400,
        'JPY',
      ),
    ).toMatchObject({ message: expect.stringContaining('¥6,716') })
  })

  it.each([
    ['FX_RATE_REQUIRED', 'rate'],
    ['FX_RATE_NOT_ALLOWED', 'currency'],
    ['AMOUNT_CONVERTS_TO_ZERO', 'amount'],
  ])('%s points at %s', (code, field) => {
    expect(settleOutcomeOfError({ message: code }, 400, 'EUR')).toMatchObject({
      field,
    })
  })

  it('MANUAL_RATE_INVALID says why', () => {
    expect(
      settleOutcomeOfError(
        { message: 'MANUAL_RATE_INVALID', details: 'TOO_MANY_DECIMALS' },
        400,
        'EUR',
      ),
    ).toMatchObject({ field: 'rate', message: /12 decimal places/ })
  })

  it('retries refused after the replay lookup are settled', () => {
    for (const code of [
      'NO_PAYMENT_FITS',
      'AMOUNT_CONVERTS_TO_ZERO',
      'FX_RATE_NOT_ALLOWED',
    ]) {
      expect(
        settleSettles(
          settleOutcomeOfError({ message: code }, 400, 'EUR'),
          true,
        ),
      ).toBe(true)
    }
    expect(
      settleSettles(
        settleOutcomeOfError({ message: 'MANUAL_RATE_INVALID' }, 400, 'EUR'),
        true,
      ),
    ).toBe(false)
  })

  it('keeps a stored foreign request with its typed rate', () => {
    const foreign = {
      ...settlement,
      p_currency: 'EUR',
      p_manual_rate: '1.1',
    }
    writeUnconfirmedSettlement({
      userId: 'user-1',
      args: foreign,
      sentAt: '2024-03-20T00:00:00Z',
    })
    expect(readUnconfirmedSettlement('user-1', GROUP)?.args).toEqual(foreign)
    clearUnconfirmedSettlement('user-1', GROUP, REQ)
    writeUnconfirmedSettlement({
      userId: 'user-1',
      args: { ...foreign, p_manual_rate: 1.1 as unknown as string },
      sentAt: '2024-03-20T00:00:00Z',
    })
    expect(readUnconfirmedSettlement('user-1', GROUP)).toBeNull()
  })
})
