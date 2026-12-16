import {
  deleteExpenseStore,
  deleteSettlementStore,
  deleteSettles,
  updateSettles,
} from './edit-requests'

const U = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const USER = U(90)
const GROUP = U(1)
const args = (expenseId: string, requestId: string) => ({
  p_group_id: GROUP,
  p_expense_id: expenseId,
  p_expected_version: 2,
  p_request_id: requestId,
})

beforeEach(() => localStorage.clear())

describe('unconfirmed edit/delete requests', () => {
  it('keep the original id and payload across reads, per target', () => {
    const a = deleteExpenseStore(U(10))
    a.write({ userId: USER, args: args(U(10), U(50)), sentAt: '2024-01-01' })
    // A fresh store (a reload) reads it back unchanged.
    expect(deleteExpenseStore(U(10)).read(USER, GROUP)?.args).toEqual(
      args(U(10), U(50)),
    )
    // Another expense, operation, user or group sees nothing.
    expect(deleteExpenseStore(U(11)).read(USER, GROUP)).toBeNull()
    expect(deleteSettlementStore(U(10)).read(USER, GROUP)).toBeNull()
    expect(deleteExpenseStore(U(10)).read(U(91), GROUP)).toBeNull()
    expect(deleteExpenseStore(U(10)).read(USER, U(2))).toBeNull()
    a.clear(USER, GROUP, U(50))
    expect(a.read(USER, GROUP)).toBeNull()
  })

  it('drops a record whose payload names another target', () => {
    const key = `expense-splitter:delete-expense:${U(10)}:${USER}:${GROUP}:${U(50)}`
    localStorage.setItem(
      key,
      JSON.stringify({ userId: USER, args: args(U(11), U(50)), sentAt: 'x' }),
    )
    expect(deleteExpenseStore(U(10)).read(USER, GROUP)).toBeNull()
    expect(localStorage.getItem(key)).toBeNull()
  })
})

describe('which answers settle a request', () => {
  it.each([
    ['deleted', false, true],
    ['deleted', true, true],
    ['conflict', true, true],
    ['gone', true, true],
    ['unknown', false, false],
    ['rejected', false, true],
    // A session/shape refusal of a retry: the first send may have committed.
    ['rejected', true, false],
  ])('delete: %s (retry %s) → %s', (status, retry, want) => {
    expect(deleteSettles({ status }, retry)).toBe(want)
  })

  it('edit: conflict and gone settle a retry; unknown never does', () => {
    expect(updateSettles({ status: 'conflict', currentVersion: 3 }, true)).toBe(
      true,
    )
    expect(updateSettles({ status: 'gone' }, true)).toBe(true)
    expect(updateSettles({ status: 'unknown' }, false)).toBe(false)
    expect(
      updateSettles(
        { status: 'rejected', code: 'SESSION_CHANGED', message: 'x' },
        true,
      ),
    ).toBe(false)
    expect(
      updateSettles(
        { status: 'rejected', code: 'SESSION_CHANGED', message: 'x' },
        false,
      ),
    ).toBe(true)
  })

  it('edit: SPLIT_TYPE_NOT_EDITABLE is final, on a retry too', () => {
    const refusal = {
      status: 'rejected' as const,
      code: 'SPLIT_TYPE_NOT_EDITABLE',
      message: 'x',
    }
    expect(updateSettles(refusal, false)).toBe(true)
    expect(updateSettles(refusal, true)).toBe(true)
  })
})
