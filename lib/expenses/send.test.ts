import { defaultDraft, toRequest } from './draft'
import { outcomeOfError } from './outcome'
import {
  clearUnconfirmed,
  readLastCategory,
  readUnconfirmed,
  writeLastCategory,
  writeUnconfirmed,
} from './storage'
import { planNew, planSend, settles } from './submission'
import type { Draft, EntryContext } from './types'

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

describe('outcomeOfError', () => {
  it.each([
    [0, 'no response'],
    [502, 'a bad gateway'],
    [500, 'a server error'],
  ])('status %i (%s) is unknown: it may have committed', (status) => {
    expect(outcomeOfError({ message: 'whatever' }, status)).toEqual({
      status: 'unknown',
    })
  })

  it('a known refusal names its field', () => {
    expect(outcomeOfError({ message: 'DATE_OUT_OF_RANGE' }, 400)).toMatchObject(
      {
        status: 'rejected',
        field: 'occurredOn',
      },
    )
  })

  it('PARTICIPANTS_INVALID: empty vs stale membership vs other', () => {
    expect(
      outcomeOfError(
        { message: 'PARTICIPANTS_INVALID', details: 'count' },
        400,
      ),
    ).toMatchObject({ message: 'Pick at least one person to split with.' })
    const stale = outcomeOfError(
      { message: 'PARTICIPANTS_INVALID', details: 'not an active member' },
      400,
    )
    expect(stale).toMatchObject({ stale: true, field: 'participantIds' })
    expect(
      outcomeOfError(
        { message: 'PARTICIPANTS_INVALID', details: 'duplicate' },
        400,
      ),
    ).not.toHaveProperty('stale')
  })

  it('removed payer and deleted category are stale', () => {
    expect(outcomeOfError({ message: 'PAYER_NOT_MEMBER' }, 400)).toMatchObject({
      stale: true,
    })
    expect(
      outcomeOfError({ message: 'CATEGORY_NOT_IN_GROUP' }, 400),
    ).toMatchObject({
      stale: true,
    })
  })

  it('split refusals point at the split, in plain words (#10)', () => {
    expect(
      outcomeOfError({ message: 'PERCENT_NOT_100', details: '9500' }, 400),
    ).toEqual({
      status: 'rejected',
      code: 'PERCENT_NOT_100',
      field: 'split',
      message: 'Percentages must add up to 100%. Currently: 95%.',
    })
    expect(
      outcomeOfError(
        { message: 'SPLIT_VALUES_INVALID', details: 'length' },
        400,
      ),
    ).toMatchObject({
      field: 'split',
      message: 'Check how the expense is split.',
    })
    expect(outcomeOfError({ message: 'ZERO_TOTAL_WEIGHT' }, 400)).toMatchObject(
      { field: 'split', message: 'Give at least one person a share.' },
    )
  })

  it('an unrecognised 4xx is a plain rejection', () => {
    expect(outcomeOfError({ message: 'PGRST999' }, 404)).toMatchObject({
      status: 'rejected',
      code: 'PGRST999',
    })
  })
})

describe('planSend', () => {
  const ids = () => {
    let n = 10
    return () => id(n++)
  }
  const build = (d: Draft) => (requestId: string) =>
    toRequest(d, ctx, requestId)

  it('a fresh draft gets a fresh id', () => {
    const plan = planSend(build(draft()), null, ids())
    expect(plan).toMatchObject({ kind: 'send', retry: false })
    expect(plan.kind === 'send' && plan.args.p_request_id).toBe(id(10))
  })

  it('an unchanged draft after an unknown outcome retries the same request', () => {
    const first = toRequest(draft(), ctx, id(5))
    const plan = planSend(build(draft()), first, ids())
    expect(plan).toEqual({ kind: 'send', args: first, retry: true })
  })

  it('a changed draft after an unknown outcome needs confirmation', () => {
    const first = toRequest(draft(), ctx, id(5))
    expect(planSend(build(draft({ amount: '101' })), first, ids())).toEqual({
      kind: 'confirm-new',
      unconfirmed: first,
    })
    const plan = planNew(build(draft({ amount: '101' })), ids())
    expect(plan.kind === 'send' && plan.args.p_request_id).toBe(id(10))
  })

  it('a first send settles on any definite answer, never on unknown', () => {
    const rejected = { status: 'rejected', code: 'X', message: 'x' } as const
    expect(settles({ status: 'unknown' }, false)).toBe(false)
    expect(settles(rejected, false)).toBe(true)
  })

  it.each([
    ['SESSION_CHANGED', undefined, false],
    ['HTTP_429', undefined, false],
    ['NOT_A_MEMBER', undefined, false],
    ['PARTICIPANTS_INVALID', undefined, false],
    ['PARTICIPANTS_INVALID', true, true],
    ['PAYER_NOT_MEMBER', true, true],
    ['EXPENSE_LIMIT', undefined, true],
  ])('a retry refused with %s (stale %s) settles: %s', (code, stale, ok) => {
    expect(
      settles({ status: 'rejected', code, message: 'x', stale }, true),
    ).toBe(ok)
  })
})

describe('storage', () => {
  beforeEach(() => localStorage.clear())

  it('last category: per user and group, validated', () => {
    writeLastCategory(ctx.userId, ctx.groupId, FOOD)
    expect(readLastCategory(ctx.userId, ctx.groupId, ctx.categories)).toBe(FOOD)
    expect(readLastCategory(id(901), ctx.groupId, ctx.categories)).toBeNull()
    expect(
      readLastCategory(ctx.userId, ctx.groupId, [ctx.categories[1]!]),
    ).toBeNull()
  })

  const save = (requestId: string, sentAt: string) => ({
    userId: ctx.userId,
    args: toRequest(draft(), ctx, requestId),
    sentAt,
  })

  it('an unconfirmed save is scoped to its user and group', () => {
    const one = save(id(5), '2026-12-15T10:00:00Z')
    writeUnconfirmed(one)
    expect(readUnconfirmed(ctx.userId, ctx.groupId)?.args).toEqual(one.args)
    expect(readUnconfirmed(id(901), ctx.groupId)).toBeNull()
    expect(readUnconfirmed(ctx.userId, id(801))).toBeNull()
    clearUnconfirmed(ctx.userId, ctx.groupId, id(5))
    expect(readUnconfirmed(ctx.userId, ctx.groupId)).toBeNull()
  })

  it('two tabs keep separate records; clearing one keeps the other', () => {
    writeUnconfirmed(save(id(5), '2026-12-15T10:00:00Z'))
    writeUnconfirmed(save(id(6), '2026-12-15T10:05:00Z'))
    expect(readUnconfirmed(ctx.userId, ctx.groupId)?.args.p_request_id).toBe(
      id(6),
    )
    clearUnconfirmed(ctx.userId, ctx.groupId, id(6))
    expect(readUnconfirmed(ctx.userId, ctx.groupId)?.args.p_request_id).toBe(
      id(5),
    )
  })

  it('drops a malformed or tampered entry', () => {
    const k = `expense-splitter:unconfirmed:${ctx.userId}:${ctx.groupId}:${id(5)}`
    localStorage.setItem(k, '{not json')
    expect(readUnconfirmed(ctx.userId, ctx.groupId)).toBeNull()
    expect(localStorage.getItem(k)).toBeNull()
    const good = save(id(5), 'x')
    localStorage.setItem(
      k,
      JSON.stringify({
        ...good,
        args: { ...good.args, p_amount_minor: 100 },
      }),
    )
    expect(readUnconfirmed(ctx.userId, ctx.groupId)).toBeNull()
    expect(localStorage.getItem(k)).toBeNull()
    // A record filed under another request's id.
    localStorage.setItem(k, JSON.stringify(save(id(6), 'x')))
    expect(readUnconfirmed(ctx.userId, ctx.groupId)).toBeNull()
  })

  it('survives a storage that throws', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('quota')
    })
    expect(() => writeLastCategory(ctx.userId, ctx.groupId, FOOD)).not.toThrow()
  })
})

describe('#12’s rate refusals', () => {
  // #121: INVALID_AMOUNT's example is in the request's currency.
  it.each([
    ['JPY', 'Enter an amount like 1250.'],
    ['USD', 'Enter an amount like 12.50.'],
    ['KWD', 'Enter an amount like 12.500.'],
    [undefined, 'Enter an amount like 12.50.'],
  ])('INVALID_AMOUNT in %s: %s', (currency, message) => {
    expect(
      outcomeOfError({ message: 'INVALID_AMOUNT' }, 400, currency),
    ).toEqual({
      status: 'rejected',
      code: 'INVALID_AMOUNT',
      field: 'amount',
      message,
    })
  })

  it.each([
    ['FX_RATE_REQUIRED', 'rate', /no market rate/],
    ['FX_RATE_NOT_ALLOWED', 'currency', /own currency takes no rate/],
    ['AMOUNT_CONVERTS_TO_ZERO', 'amount', /smallest amount/],
  ])('%s points at the %s field', (code, field, message) => {
    expect(outcomeOfError({ message: code }, 400)).toMatchObject({
      status: 'rejected',
      code,
      field,
      message: expect.stringMatching(message),
    })
  })

  it.each([
    ['TOO_MANY_DECIMALS', /12 decimal places/],
    ['TOO_LONG', /9 digits/],
    ['RATE_NOT_POSITIVE', /more than zero/],
    ['INVALID_DECIMAL', /like 0\.0067/],
    [undefined, /like 0\.0067/],
  ])('MANUAL_RATE_INVALID (%s) says why, on the rate', (details, message) => {
    expect(
      outcomeOfError({ message: 'MANUAL_RATE_INVALID', details }, 400),
    ).toMatchObject({
      field: 'rate',
      message: expect.stringMatching(message),
    })
  })

  it('a retry refused after the replay lookup is settled; a parse refusal is not', () => {
    const refused = (code: string) =>
      outcomeOfError({ message: code }, 400) as Parameters<typeof settles>[0]
    for (const code of [
      'FX_RATE_REQUIRED',
      'FX_RATE_NOT_ALLOWED',
      'AMOUNT_CONVERTS_TO_ZERO',
    ]) {
      expect(settles(refused(code), true)).toBe(true)
    }
    expect(settles(refused('MANUAL_RATE_INVALID'), true)).toBe(false)
  })
})
