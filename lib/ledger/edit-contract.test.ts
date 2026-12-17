// @vitest-environment node
import {
  editOutcomeOfError,
  isDeleteExpenseArgs,
  isDeleteSettlementArgs,
  isUpdateArgs,
  snapshotLedgerEdit,
  isDeletedExpense,
  isDeletedSettlement,
  isUpdatedExpense,
  saveArgsOf,
  snapshotVersion,
  updateArgs,
  updateOutcomeOfError,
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
      editOutcomeOfError({ message: 'INVALID_AMOUNT' }, 400, 'KWD'),
    ).toMatchObject({
      status: 'rejected',
      field: 'amount',
      message: 'Enter an amount like 12.500.',
    })
  })

  it('treats no answer or a 5xx as unknown, even with a conflict code', () => {
    expect(editOutcomeOfError(null, 0)).toEqual({ status: 'unknown' })
    expect(editOutcomeOfError({ message: 'VERSION_CONFLICT' }, 502)).toEqual({
      status: 'unknown',
    })
  })

  it('reads SPLIT_TYPE_NOT_EDITABLE (400) as a final refusal with its own words', () => {
    expect(
      editOutcomeOfError(
        { message: 'SPLIT_TYPE_NOT_EDITABLE', details: 'exact' },
        400,
      ),
    ).toEqual({
      status: 'rejected',
      code: 'SPLIT_TYPE_NOT_EDITABLE',
      message: "This expense's split can't be edited yet.",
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

describe('updateOutcomeOfError (#173)', () => {
  it('GROUP_CURRENCY_CHANGED: rebased, with the epoch and currency now', () => {
    expect(
      updateOutcomeOfError(
        { message: 'GROUP_CURRENCY_CHANGED', details: '2 JPY' },
        409,
      ),
    ).toEqual({ status: 'rebased', epoch: 2, currency: 'JPY' })
  })
  it('an unreadable detail or a 5xx is not taken as a rebase', () => {
    expect(
      updateOutcomeOfError(
        { message: 'GROUP_CURRENCY_CHANGED', details: 'x' },
        409,
      ).status,
    ).not.toBe('rebased')
    expect(
      updateOutcomeOfError(
        { message: 'GROUP_CURRENCY_CHANGED', details: '2 JPY' },
        503,
      ).status,
    ).toBe('unknown')
  })
  it('everything else as editOutcomeOfError', () => {
    expect(
      updateOutcomeOfError({ message: 'VERSION_CONFLICT', details: '3' }, 409),
    ).toEqual({ status: 'conflict', currentVersion: 3 })
  })
})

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
  it('reads the version', () => {
    expect(snapshotVersion({ version: 2 })).toBe(2)
  })

  it('throws on a missing or malformed version', () => {
    expect(() => snapshotVersion({})).toThrow()
    expect(() => snapshotVersion({ version: '2' })).toThrow()
    expect(() => snapshotVersion({ version: 0 })).toThrow()
  })
})

describe('snapshotLedgerEdit', () => {
  it.each([
    [{}, false],
    [{ capabilities: null }, false],
    [{ capabilities: {} }, false],
    [{ capabilities: { ledger_edit: false } }, false],
    [{ capabilities: { ledger_edit: true } }, true],
  ])('%j → %s', (snapshot, want) => {
    expect(snapshotLedgerEdit(snapshot)).toBe(want)
  })
  it.each([
    { capabilities: [] },
    { capabilities: 'yes' },
    { capabilities: { ledger_edit: 'true' } },
  ])('refuses a malformed %j', (snapshot) => {
    expect(() => snapshotLedgerEdit(snapshot)).toThrow(/capabilities/)
  })
})

describe('argument shapes', () => {
  const U = (n: number) =>
    `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
  const del = {
    p_group_id: U(1),
    p_expense_id: U(2),
    p_expected_version: 3,
    p_request_id: U(4),
  }
  it('accepts a delete and refuses extra keys or a bad version', () => {
    expect(isDeleteExpenseArgs(del)).toBe(true)
    expect(isDeleteExpenseArgs({ ...del, x: 1 })).toBe(false)
    expect(isDeleteExpenseArgs({ ...del, p_expected_version: -1 })).toBe(false)
    expect(isDeleteExpenseArgs({ ...del, p_expense_id: 'x' })).toBe(false)
  })
  it('accepts a settlement delete', () => {
    const s = { p_group_id: U(1), p_settlement_id: U(2), p_request_id: U(3) }
    expect(isDeleteSettlementArgs(s)).toBe(true)
    expect(isDeleteSettlementArgs({ ...s, p_expected_version: 1 })).toBe(false)
  })
  it('accepts an update: save_expense fields + id + version', () => {
    const save = {
      p_group_id: U(1),
      p_request_id: U(4),
      p_amount_minor: '100',
      p_currency: 'USD',
      p_payer_member_id: U(5),
      p_participant_ids: [U(5)],
      p_occurred_on: '2024-03-10',
      p_category_id: U(6),
      p_description: 'x',
      p_notes: null,
    }
    const update = {
      ...save,
      p_expense_id: U(2),
      p_expected_version: 1,
      p_split_type: 'equal',
    }
    expect(isUpdateArgs(update)).toBe(true)
    expect(isUpdateArgs({ ...update, p_expected_version: undefined })).toBe(
      false,
    )
    expect(isUpdateArgs(save)).toBe(false)
    // #173: the reviewed epoch, optional, 0 to 10.
    expect(isUpdateArgs({ ...update, p_expected_epoch: 0 })).toBe(true)
    expect(isUpdateArgs({ ...update, p_expected_epoch: 10 })).toBe(true)
    for (const bad of [-1, 11, 1.5, '1', null]) {
      expect(isUpdateArgs({ ...update, p_expected_epoch: bad })).toBe(false)
    }
    expect(
      saveArgsOf({ ...update, p_expected_epoch: 2 } as never),
    ).not.toHaveProperty('p_expected_epoch')
  })
  it('refuses an update without an explicit split type, or with a wrong split shape', () => {
    const update = {
      p_group_id: U(1),
      p_request_id: U(4),
      p_amount_minor: '100',
      p_currency: 'USD',
      p_payer_member_id: U(5),
      p_participant_ids: [U(5), U(7)],
      p_occurred_on: '2024-03-10',
      p_category_id: U(6),
      p_description: 'x',
      p_notes: null,
      p_expense_id: U(2),
      p_expected_version: 1,
    }
    const exact = {
      ...update,
      p_split_type: 'exact',
      p_split_values: ['40', '60'],
    }
    expect(isUpdateArgs(exact)).toBe(true)
    // update_expense reads a missing type as "keep equal".
    expect(isUpdateArgs(update)).toBe(false)
    expect(isUpdateArgs({ ...update, p_split_values: ['40', '60'] })).toBe(
      false,
    )
    expect(
      isUpdateArgs({ ...update, p_split_type: 'equal', p_split_values: [] }),
    ).toBe(false)
    expect(isUpdateArgs({ ...exact, p_split_values: ['100'] })).toBe(false)
    expect(isUpdateArgs({ ...exact, p_split_type: 'thirds' })).toBe(false)
    expect(isUpdateArgs({ ...exact, p_split_values: undefined })).toBe(false)
  })
})

describe('updateArgs', () => {
  const U = (n: number) =>
    `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
  const save = {
    p_group_id: U(1),
    p_request_id: U(4),
    p_amount_minor: '100',
    p_currency: 'USD',
    p_payer_member_id: U(5),
    p_participant_ids: [U(5), U(7)],
    p_occurred_on: '2024-03-10',
    p_category_id: U(6),
    p_description: 'x',
    p_notes: null,
  }
  it("sends 'equal' explicitly for an equal split", () => {
    const got = updateArgs(save, U(2), 3)
    expect(got).toEqual({
      ...save,
      p_split_type: 'equal',
      p_expense_id: U(2),
      p_expected_version: 3,
    })
    expect(isUpdateArgs(got)).toBe(true)
    expect(saveArgsOf(got)).toEqual(save)
  })
  it('keeps a non-equal split as editSplitArgs builds it', () => {
    const split = {
      p_split_type: 'shares' as const,
      p_split_values: ['2', '1'],
    }
    const got = updateArgs({ ...save, ...split }, U(2), 3)
    expect(got).toMatchObject(split)
    expect(isUpdateArgs(got)).toBe(true)
    expect(saveArgsOf(got)).toEqual({ ...save, ...split })
  })
})
