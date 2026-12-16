import {
  avatarTextColor,
  formatDay,
  initials,
  memberLabel,
  memberName,
  money,
  position,
} from './present'

describe('money', () => {
  it('uses each currency’s own decimals', () => {
    expect(money(8340n, 'JPY')).toBe('¥8,340')
    expect(money(21647n, 'USD')).toBe('$216.47')
    expect(money(9600n, 'EUR')).toBe('€96.00')
  })

  it('keeps every digit of a huge amount', () => {
    expect(money(9223372036854775807n, 'USD')).toBe(
      '$92,233,720,368,547,758.07',
    )
  })

  it('formats the magnitude only; the sign is position()’s job', () => {
    expect(money(-500n, 'USD')).toBe('$5.00')
  })
})

describe('position', () => {
  it('owed: plus sign, owed tone', () => {
    expect(position(21647n, 'USD')).toEqual({
      tone: 'owed',
      sign: '+',
      amount: '$216.47',
    })
  })

  it('owe: a real minus sign (U+2212), owe tone', () => {
    expect(position(-31510n, 'USD')).toEqual({
      tone: 'owe',
      sign: '−',
      amount: '$315.10',
    })
  })

  it('zero: settled, no sign', () => {
    expect(position(0n, 'JPY')).toEqual({
      tone: 'settled',
      sign: '',
      amount: '¥0',
    })
  })
})

describe('formatDay', () => {
  it('formats a date column without shifting it by time zone', () => {
    expect(formatDay('2024-03-27')).toBe('Mar 27, 2024')
    expect(formatDay('2024-01-01')).toBe('Jan 1, 2024')
  })
})

describe('initials', () => {
  it('takes the first letters of the first two words', () => {
    expect(initials('Alex Chen')).toBe('AC')
    expect(initials('Dev')).toBe('D')
    expect(initials('  mia  van torres ')).toBe('MV')
  })
})

describe('avatarTextColor', () => {
  it('picks whichever of black/white contrasts more', () => {
    // Indigo: black 4.7:1 beats white 4.47:1.
    expect(avatarTextColor('#6366F1')).toBe('#000000')
    expect(avatarTextColor('#1E3A8A')).toBe('#FFFFFF')
    expect(avatarTextColor('#F59E0B')).toBe('#000000')
    expect(avatarTextColor('#14B8A6')).toBe('#000000')
  })
})

describe('memberName (#28)', () => {
  it('marks a deleted account in words, keeping the stored name', () => {
    expect(memberName({ name: 'Lee', accountDeleted: true })).toBe(
      'Lee (deleted account)',
    )
    expect(memberName({ name: 'Lee', accountDeleted: false })).toBe('Lee')
    expect(memberName({ name: 'Lee' })).toBe('Lee')
  })
})

describe('memberLabel (the filters, #28)', () => {
  const m = { name: 'Lee', isYou: false, removed: false, accountDeleted: true }
  it('marks a deleted account, removed or not', () => {
    expect(memberLabel(m)).toBe('Lee (deleted account)')
    expect(memberLabel({ ...m, removed: true })).toBe(
      'Lee (deleted account) (removed)',
    )
    expect(memberLabel({ ...m, accountDeleted: false })).toBe('Lee')
    expect(memberLabel({ ...m, accountDeleted: false, isYou: true })).toBe(
      'Lee (you)',
    )
  })
})
