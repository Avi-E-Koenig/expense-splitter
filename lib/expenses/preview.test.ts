import { owedPreview } from './preview'
import type { Draft, EntryContext } from './types'

// What each participant owes of an amount converted to the group currency
// (#165): the same weights as the shares, allocated anew, as the write
// RPCs do (docs/fx.md §3 Allocation).

const A = '00000000-0000-4000-8000-000000000001'
const B = '00000000-0000-4000-8000-000000000002'
const C = '00000000-0000-4000-8000-000000000003'

const ctx: EntryContext = {
  userId: 'u',
  groupId: 'g',
  currency: 'USD',
  meId: A,
  today: '2026-12-17',
  members: [
    { id: A, name: 'Alex', order: 0, active: true },
    { id: B, name: 'Blair', order: 1, active: true },
    { id: C, name: 'Casey', order: 2, active: false },
  ],
  categories: [{ id: 'cat', name: 'Other' }],
}

const draft: Draft = {
  amount: '10.00',
  description: 'Museum',
  payerId: B,
  participantIds: [A, B],
  occurredOn: '2026-12-17',
  categoryId: 'cat',
  notes: '',
  splitType: 'equal',
  splitInputs: {},
  currency: 'EUR',
}

describe('owedPreview', () => {
  it('equal: the converted total split evenly, the remainder to the payer', () => {
    expect(owedPreview(draft, ctx, 1251n)).toEqual([
      { memberId: A, minor: 625n },
      { memberId: B, minor: 626n },
    ])
  })

  it('exact: weighted by the typed amounts, not derived from the shares', () => {
    const exact: Draft = {
      ...draft,
      splitType: 'exact',
      splitInputs: { [A]: '7.00', [B]: '3.00' },
    }
    // 1001 × 7/10 = 700.7, × 3/10 = 300.3: the largest remainder wins.
    expect(owedPreview(exact, ctx, 1001n)).toEqual([
      { memberId: A, minor: 701n },
      { memberId: B, minor: 300n },
    ])
  })

  it('null while the draft can’t be split', () => {
    expect(owedPreview({ ...draft, amount: '' }, ctx, 100n)).toBeNull()
    expect(owedPreview({ ...draft, participantIds: [] }, ctx, 100n)).toBeNull()
    expect(
      owedPreview({ ...draft, participantIds: [A, C] }, ctx, 100n),
    ).toBeNull()
    expect(
      owedPreview(
        { ...draft, splitType: 'exact', splitInputs: { [A]: 'x', [B]: '3' } },
        ctx,
        100n,
      ),
    ).toBeNull()
  })
})
