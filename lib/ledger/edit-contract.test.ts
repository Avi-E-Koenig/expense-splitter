// @vitest-environment node
import {
  editOutcomeOfError,
  isDeletedExpense,
  isDeletedSettlement,
  isUpdatedExpense,
  snapshotVersion,
} from './edit-contract'

const ID = '00000000-0000-4000-8000-000000000001'
const MEMBER = '00000000-0000-4000-8000-000000000002'

describe('editOutcomeOfError', () => {
  it.each([409, 400])(
    'reads VERSION_CONFLICT by its message (HTTP %i), with the current version',
    (status) => {
      expect(
        editOutcomeOfError(
          { message: 'VERSION_CONFLICT', details: '4' },
          status,
        ),
      ).toEqual({ status: 'conflict', currentVersion: 4 })
    },
  )

  it('keeps a conflict without a readable version', () => {
    expect(
      editOutcomeOfError({ message: 'VERSION_CONFLICT', details: 'x' }, 409),
    ).toEqual({ status: 'conflict', currentVersion: null })
  })

  it.each(['EXPENSE_NOT_FOUND', 'SETTLEMENT_NOT_FOUND'])(
    '%s is gone, whatever 4xx it comes as',
    (message) => {
      expect(editOutcomeOfError({ message }, 404)).toEqual({ status: 'gone' })
      expect(editOutcomeOfError({ message }, 400)).toEqual({ status: 'gone' })
    },
  )

  it("keeps save_expense's messages for the shared codes", () => {
    expect(
      editOutcomeOfError({ message: 'INVALID_AMOUNT' }, 400),
    ).toMatchObject({
      status: 'rejected',
      field: 'amount',
    })
  })

  it('treats no answer or a 5xx as unknown, even with a conflict code', () => {
    expect(editOutcomeOfError(null, 0)).toEqual({ status: 'unknown' })
    expect(editOutcomeOfError({ message: 'VERSION_CONFLICT' }, 502)).toEqual({
      status: 'unknown',
    })
  })

  it('words an unrecognised refusal for an edit, not a new save', () => {
    expect(editOutcomeOfError({ message: 'WHAT' }, 400)).toMatchObject({
      status: 'rejected',
      message: expect.stringMatching(/change couldn't be made/),
    })
  })
})

const updated = {
  expense_id: ID,
  replayed: false,
  ledger_revision: '12',
  currency: 'USD',
  amount_minor: '1000',
  group_amount_minor: '1000',
  version: 3,
  shares: [{ member_id: MEMBER, share_minor: '1000', owed_minor: '1000' }],
}

describe('result validators', () => {
  it('accepts well-formed results', () => {
    expect(isUpdatedExpense(updated)).toBe(true)
    expect(
      isDeletedExpense({
        expense_id: ID,
        replayed: true,
        ledger_revision: '9',
      }),
    ).toBe(true)
    expect(
      isDeletedSettlement({
        settlement_id: ID,
        replayed: false,
        ledger_revision: '9',
      }),
    ).toBe(true)
  })

  it.each([
    ['no version', { ...updated, version: undefined }],
    ['a zero version', { ...updated, version: 0 }],
    ['a string version', { ...updated, version: '3' }],
    ['no shares', { ...updated, shares: [] }],
    ['a bad revision', { ...updated, ledger_revision: '0' }],
  ])('rejects an update result with %s', (_, value) => {
    expect(isUpdatedExpense(value)).toBe(false)
  })

  it('rejects malformed deletes', () => {
    expect(
      isDeletedExpense({
        expense_id: 'x',
        replayed: false,
        ledger_revision: '1',
      }),
    ).toBe(false)
    expect(
      isDeletedSettlement({ settlement_id: ID, ledger_revision: '1' }),
    ).toBe(false)
    expect(isDeletedExpense(null)).toBe(false)
  })
})

describe('snapshotVersion', () => {
  it('is null while the snapshot has no version, and reads it once it does', () => {
    expect(snapshotVersion({})).toBeNull()
    expect(snapshotVersion({ version: 2 })).toBe(2)
  })

  it('throws on a malformed version', () => {
    expect(() => snapshotVersion({ version: '2' })).toThrow()
    expect(() => snapshotVersion({ version: 0 })).toThrow()
  })
})
