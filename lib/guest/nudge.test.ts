import {
  countGuestChange,
  dismissNudge,
  NUDGE_AFTER,
  noteLedgerChange,
  nudgeDue,
  nudgeKey,
  onLedgerChange,
  readNudge,
  subscribeNudge,
} from './nudge'

const ME = '00000000-0000-4000-8000-000000000001'
const OTHER = '00000000-0000-4000-8000-000000000002'

beforeEach(() => localStorage.clear())

describe('readNudge: stored state merged with the defaults', () => {
  it('is the defaults with nothing stored', () => {
    expect(readNudge(ME)).toEqual({ changes: 0, dismissed: false })
  })

  it.each([
    ['not JSON', '{'],
    ['an array', '[1]'],
    ['a string', '"x"'],
    ['bad fields', '{"changes":-2,"dismissed":"yes"}'],
    ['a fractional count', '{"changes":1.5}'],
    ['a huge count', '{"changes":1e300}'],
  ])('falls back field by field for %s', (_, raw) => {
    localStorage.setItem(nudgeKey(ME), raw)
    expect(readNudge(ME)).toEqual({ changes: 0, dismissed: false })
  })

  it('keeps a valid field when another is missing (an older shape)', () => {
    localStorage.setItem(nudgeKey(ME), '{"dismissed":true}')
    expect(readNudge(ME)).toEqual({ changes: 0, dismissed: true })
    localStorage.setItem(nudgeKey(ME), '{"changes":2,"extra":1}')
    expect(readNudge(ME)).toEqual({ changes: 2, dismissed: false })
  })
})

describe('counting and dismissing', () => {
  it(`is due from the ${NUDGE_AFTER}rd change until dismissed`, () => {
    for (let i = 1; i < NUDGE_AFTER; i++) {
      countGuestChange(ME)
      expect(nudgeDue(readNudge(ME))).toBe(false)
    }
    countGuestChange(ME)
    expect(nudgeDue(readNudge(ME))).toBe(true)
    dismissNudge(ME)
    expect(nudgeDue(readNudge(ME))).toBe(false)
    // The dismissal persists: more changes don't bring it back.
    countGuestChange(ME)
    expect(readNudge(ME)).toEqual({ changes: NUDGE_AFTER, dismissed: true })
  })

  it('is per user', () => {
    for (let i = 0; i < NUDGE_AFTER; i++) countGuestChange(ME)
    expect(nudgeDue(readNudge(OTHER))).toBe(false)
  })

  it('survives storage that throws (private mode): nothing breaks', () => {
    const spy = vi
      .spyOn(Storage.prototype, 'setItem')
      .mockImplementation(() => {
        throw new Error('QuotaExceededError')
      })
    expect(() => countGuestChange(ME)).not.toThrow()
    expect(() => dismissNudge(ME)).not.toThrow()
    spy.mockRestore()
  })

  it('tells this tab and other tabs (storage event) about this user only', () => {
    const heard = vi.fn()
    const stop = subscribeNudge(ME, heard)
    countGuestChange(ME)
    countGuestChange(OTHER)
    expect(heard).toHaveBeenCalledTimes(1)
    window.dispatchEvent(new StorageEvent('storage', { key: nudgeKey(ME) }))
    window.dispatchEvent(new StorageEvent('storage', { key: nudgeKey(OTHER) }))
    expect(heard).toHaveBeenCalledTimes(2)
    stop()
    countGuestChange(ME)
    expect(heard).toHaveBeenCalledTimes(2)
  })
})

describe('ledger changes', () => {
  it('reach a listener for the same user only', () => {
    const heard = vi.fn()
    const stop = onLedgerChange(ME, heard)
    noteLedgerChange(ME)
    noteLedgerChange(OTHER)
    expect(heard).toHaveBeenCalledTimes(1)
    stop()
    noteLedgerChange(ME)
    expect(heard).toHaveBeenCalledTimes(1)
  })

  it('store nothing by themselves (an account has no counter)', () => {
    noteLedgerChange(ME)
    expect(localStorage.getItem(nudgeKey(ME))).toBeNull()
  })
})
