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
const REQ = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const OTHER = '00000000-0000-4000-8000-000000000002'

beforeEach(() => localStorage.clear())

describe('readNudge: stored state merged with the defaults', () => {
  it('is the defaults with nothing stored', () => {
    expect(readNudge(ME)).toMatchObject({ changes: 0, dismissed: false })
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
    expect(readNudge(ME)).toMatchObject({ changes: 0, dismissed: false })
  })

  it('keeps only well-formed request ids, at most NUDGE_AFTER of them', () => {
    localStorage.setItem(
      nudgeKey(ME),
      JSON.stringify({
        changes: 2,
        counted: [REQ(1), 'nope', 7, REQ(2), REQ(3), REQ(4)],
      }),
    )
    expect(readNudge(ME).counted).toEqual([REQ(1), REQ(2), REQ(3)])
    localStorage.setItem(nudgeKey(ME), '{"changes":1,"counted":"x"}')
    expect(readNudge(ME).counted).toEqual([])
  })

  it('keeps a valid field when another is missing (an older shape)', () => {
    localStorage.setItem(nudgeKey(ME), '{"dismissed":true}')
    expect(readNudge(ME)).toMatchObject({ changes: 0, dismissed: true })
    localStorage.setItem(nudgeKey(ME), '{"changes":2,"extra":1}')
    expect(readNudge(ME)).toMatchObject({ changes: 2, dismissed: false })
  })
})

describe('counting and dismissing', () => {
  it(`is due from the ${NUDGE_AFTER}rd change until dismissed`, () => {
    for (let i = 1; i < NUDGE_AFTER; i++) {
      countGuestChange(ME, REQ(i))
      expect(nudgeDue(readNudge(ME))).toBe(false)
    }
    countGuestChange(ME, REQ(NUDGE_AFTER))
    expect(nudgeDue(readNudge(ME))).toBe(true)
    dismissNudge(ME)
    expect(nudgeDue(readNudge(ME))).toBe(false)
    // The dismissal persists: more changes don't bring it back.
    countGuestChange(ME, REQ(99))
    expect(readNudge(ME)).toMatchObject({
      changes: NUDGE_AFTER,
      dismissed: true,
    })
  })

  // GPT review on #145: a retried request confirmed twice (the original
  // and its replay, e.g. from two tabs) is one change.
  it('counts a request once, however often it is confirmed', () => {
    countGuestChange(ME, REQ(1))
    countGuestChange(ME, REQ(1))
    countGuestChange(ME, REQ(2))
    countGuestChange(ME, REQ(2))
    expect(readNudge(ME).changes).toBe(2)
    expect(nudgeDue(readNudge(ME))).toBe(false)
    countGuestChange(ME, REQ(3))
    expect(nudgeDue(readNudge(ME))).toBe(true)
  })

  it('ignores a confirmation without a well-formed request id', () => {
    countGuestChange(ME, 'not-a-uuid')
    expect(readNudge(ME).changes).toBe(0)
  })

  it('is per user', () => {
    for (let i = 0; i < NUDGE_AFTER; i++) countGuestChange(ME, REQ(i))
    expect(nudgeDue(readNudge(OTHER))).toBe(false)
  })

  it('survives storage that throws (private mode): nothing breaks', () => {
    const spy = vi
      .spyOn(Storage.prototype, 'setItem')
      .mockImplementation(() => {
        throw new Error('QuotaExceededError')
      })
    expect(() => countGuestChange(ME, REQ(1))).not.toThrow()
    expect(() => dismissNudge(ME)).not.toThrow()
    spy.mockRestore()
  })

  it('tells this tab and other tabs (storage event) about this user only', () => {
    const heard = vi.fn()
    const stop = subscribeNudge(ME, heard)
    countGuestChange(ME, REQ(1))
    countGuestChange(OTHER, REQ(1))
    expect(heard).toHaveBeenCalledTimes(1)
    window.dispatchEvent(new StorageEvent('storage', { key: nudgeKey(ME) }))
    window.dispatchEvent(new StorageEvent('storage', { key: nudgeKey(OTHER) }))
    expect(heard).toHaveBeenCalledTimes(2)
    stop()
    countGuestChange(ME, REQ(2))
    expect(heard).toHaveBeenCalledTimes(2)
  })
})

describe('ledger changes', () => {
  it('reach a listener for the same user only, with the request id', () => {
    const heard = vi.fn()
    const stop = onLedgerChange(ME, heard)
    noteLedgerChange(ME, REQ(1))
    noteLedgerChange(OTHER, REQ(2))
    expect(heard).toHaveBeenCalledTimes(1)
    expect(heard).toHaveBeenCalledWith(REQ(1))
    stop()
    noteLedgerChange(ME, REQ(3))
    expect(heard).toHaveBeenCalledTimes(1)
  })

  it('store nothing by themselves (an account has no counter)', () => {
    noteLedgerChange(ME, REQ(1))
    expect(localStorage.getItem(nudgeKey(ME))).toBeNull()
  })
})
