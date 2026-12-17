import {
  avatarTextColor,
  formatDay,
  formatFullDay,
  localToday,
  previousDay,
  relativeDay,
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

describe('relativeDay (#88)', () => {
  it('reads today and yesterday; other days keep the short form', () => {
    expect(relativeDay('2026-12-17', '2026-12-17')).toBe('Today')
    expect(relativeDay('2026-12-16', '2026-12-17')).toBe('Yesterday')
    expect(relativeDay('2026-12-15', '2026-12-17')).toBeNull()
    // A future date (the database allows tomorrow in UTC) isn't "Today".
    expect(relativeDay('2026-12-18', '2026-12-17')).toBeNull()
  })

  it('crosses a month, a year and a leap day', () => {
    expect(relativeDay('2026-11-30', '2026-12-01')).toBe('Yesterday')
    expect(relativeDay('2025-12-31', '2026-01-01')).toBe('Yesterday')
    expect(relativeDay('2028-02-29', '2028-03-01')).toBe('Yesterday')
    expect(relativeDay('2026-02-28', '2026-03-01')).toBe('Yesterday')
    expect(relativeDay('2025-12-30', '2026-01-01')).toBeNull()
  })

  it('previousDay is calendar arithmetic', () => {
    expect(previousDay('2026-01-01')).toBe('2025-12-31')
    expect(previousDay('2024-03-01')).toBe('2024-02-29')
  })
})

describe('localToday across local midnight (#88)', () => {
  const zone = process.env.TZ
  afterEach(() => {
    process.env.TZ = zone
  })

  // The viewer's calendar date decides "Today", never the UTC date: a
  // date-only value is compared as YYYY-MM-DD, with no Date parse.
  it.each([
    // UTC−8: local midnight of Dec 17 is 08:00Z.
    ['America/Los_Angeles', '2026-12-17T07:59:59Z', '2026-12-16'],
    ['America/Los_Angeles', '2026-12-17T08:00:00Z', '2026-12-17'],
    // UTC+14: local midnight of Dec 17 is 10:00Z the day before.
    ['Pacific/Kiritimati', '2026-12-16T09:59:59Z', '2026-12-16'],
    ['Pacific/Kiritimati', '2026-12-16T10:00:00Z', '2026-12-17'],
  ])('%s at %s is %s', (tz, instant, day) => {
    process.env.TZ = tz
    const today = localToday(new Date(instant))
    expect(today).toBe(day)
    expect(relativeDay('2026-12-17', today)).toBe(
      day === '2026-12-17' ? 'Today' : null,
    )
    expect(relativeDay('2026-12-16', today)).toBe(
      day === '2026-12-17' ? 'Yesterday' : 'Today',
    )
  })
})

describe('formatFullDay', () => {
  it('spells out the weekday and month, without a time-zone shift', () => {
    expect(formatFullDay('2026-12-17')).toBe('Thursday, December 17, 2026')
    expect(formatFullDay('2024-01-01')).toBe('Monday, January 1, 2024')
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
