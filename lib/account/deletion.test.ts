import {
  CONFIRM_WORD,
  SIGN_IN_METHODS,
  RECENT_SIGN_IN_SECONDS,
  isConfirmed,
  isRecentSignIn,
  parseAffectedGroups,
  parsePreview,
  rpcFailure,
  signedInAt,
} from './deletion'

const NOW = 1_800_000_000

describe('signedInAt', () => {
  it('is the latest amr timestamp', () => {
    expect(
      signedInAt({
        amr: [
          { method: 'password', timestamp: NOW - 900 },
          { method: 'otp', timestamp: NOW - 30 },
        ],
      }),
    ).toBe(NOW - 30)
  })

  it('is null without timestamps (RFC 8176 strings, missing, junk)', () => {
    expect(signedInAt({ amr: ['password'] })).toBeNull()
    expect(signedInAt({})).toBeNull()
    expect(signedInAt({ amr: 'password' })).toBeNull()
    expect(
      signedInAt({ amr: [{ method: 'password', timestamp: '1' }, null] }),
    ).toBeNull()
    expect(
      signedInAt({ amr: [{ method: 'password', timestamp: Number.NaN }] }),
    ).toBeNull()
  })
})

describe('signedInAt: sign-in methods only (GPT round 2, #1)', () => {
  it('lists exactly the methods the SQL check accepts', () => {
    expect([...SIGN_IN_METHODS].sort()).toEqual([
      'oauth',
      'otp',
      'password',
      'recovery',
    ])
  })

  it('ignores anonymous (a converted guest keeps it), unknown and method-less entries', () => {
    expect(
      signedInAt({ amr: [{ method: 'anonymous', timestamp: NOW }] }),
    ).toBeNull()
    expect(signedInAt({ amr: [{ method: 'totp', timestamp: NOW }] })).toBeNull()
    expect(signedInAt({ amr: [{ timestamp: NOW }] })).toBeNull()
    expect(signedInAt({ amr: [{ method: 1, timestamp: NOW }] })).toBeNull()
  })

  it('a stale sign-in next to a recent non-sign-in entry is stale', () => {
    const claims = {
      amr: [
        { method: 'password', timestamp: NOW - 3600 },
        { method: 'anonymous', timestamp: NOW - 5 },
      ],
    }
    expect(signedInAt(claims)).toBe(NOW - 3600)
    expect(isRecentSignIn(claims, NOW)).toBe(false)
  })
})

describe('isRecentSignIn', () => {
  const at = (t: number) => ({ amr: [{ method: 'oauth', timestamp: t }] })

  it('accepts a sign-in up to 10 minutes old', () => {
    expect(RECENT_SIGN_IN_SECONDS).toBe(600)
    expect(isRecentSignIn(at(NOW), NOW)).toBe(true)
    expect(isRecentSignIn(at(NOW - 600), NOW)).toBe(true)
  })

  it('refuses an older one, or none', () => {
    expect(isRecentSignIn(at(NOW - 601), NOW)).toBe(false)
    expect(isRecentSignIn({}, NOW)).toBe(false)
  })

  it('tolerates a minute of clock skew, not a future sign-in', () => {
    expect(isRecentSignIn(at(NOW + 60), NOW)).toBe(true)
    expect(isRecentSignIn(at(NOW + 61), NOW)).toBe(false)
  })
})

describe('isConfirmed', () => {
  it('needs the exact word, surrounding spaces allowed', () => {
    expect(CONFIRM_WORD).toBe('DELETE')
    expect(isConfirmed('DELETE')).toBe(true)
    expect(isConfirmed('  DELETE ')).toBe(true)
    expect(isConfirmed('delete')).toBe(false)
    expect(isConfirmed('DELETE ME')).toBe(false)
    expect(isConfirmed('')).toBe(false)
  })
})

describe('parseAffectedGroups', () => {
  const row = {
    group_id: '7b0c8f0e-0000-4000-8000-000000000001',
    name: 'Trip to Japan',
    outcome: 'transfer',
    successor_display_name: 'Jordan',
    unsettled: false,
  }

  it('maps the RPC rows', () => {
    expect(
      parseAffectedGroups([
        row,
        {
          ...row,
          name: 'Camping',
          outcome: 'delete',
          successor_display_name: null,
          unsettled: true,
        },
      ]),
    ).toEqual([
      {
        groupId: row.group_id,
        name: 'Trip to Japan',
        outcome: 'transfer',
        successor: 'Jordan',
        unsettled: false,
      },
      {
        groupId: row.group_id,
        name: 'Camping',
        outcome: 'delete',
        successor: null,
        unsettled: true,
      },
    ])
  })

  it('is an empty list for no owned groups', () => {
    expect(parseAffectedGroups([])).toEqual([])
  })

  it('is null for anything off-contract', () => {
    expect(parseAffectedGroups(null)).toBeNull()
    expect(parseAffectedGroups({})).toBeNull()
    expect(parseAffectedGroups([{ ...row, outcome: 'keep' }])).toBeNull()
    expect(
      parseAffectedGroups([{ ...row, successor_display_name: null }]),
    ).toBeNull()
    expect(
      parseAffectedGroups([
        { ...row, outcome: 'delete', successor_display_name: 'Jordan' },
      ]),
    ).toBeNull()
    expect(parseAffectedGroups([{ ...row, unsettled: 'no' }])).toBeNull()
    expect(parseAffectedGroups([{ ...row, name: 3 }])).toBeNull()
    expect(parseAffectedGroups([{ ...row, group_id: 'x' }])).toBeNull()
  })
})

describe('rpcFailure', () => {
  it('is refused when the database answered with a code (rolled back)', () => {
    expect(rpcFailure({ code: '42501', message: 'NOT_AUTHENTICATED' })).toBe(
      'refused',
    )
    expect(rpcFailure({ code: '22023', message: 'PLAN_CHANGED' })).toBe(
      'refused',
    )
    expect(rpcFailure({ code: '57014', message: 'canceling statement' })).toBe(
      'refused',
    )
    // PostgREST refused before running it (missing function, bad JWT).
    expect(rpcFailure({ code: 'PGRST202', message: '' })).toBe('refused')
    expect(rpcFailure({ code: 'PGRST301', message: '' })).toBe('refused')
  })

  it('is unknown when the answer was lost or the connection broke', () => {
    expect(rpcFailure({ code: '', message: 'TypeError: fetch failed' })).toBe(
      'unknown',
    )
    expect(rpcFailure({ message: 'x' })).toBe('unknown')
    expect(rpcFailure({ code: '502', message: 'Bad Gateway' })).toBe('unknown')
    // Connection exceptions: the commit may have happened.
    expect(rpcFailure({ code: '08006', message: '' })).toBe('unknown')
    expect(rpcFailure({ code: 'PGRST001', message: '' })).toBe('unknown')
  })
})

describe('parsePreview', () => {
  const PLAN = 'a'.repeat(64)
  it('reads {plan, groups}', () => {
    expect(parsePreview({ plan: PLAN, groups: [] })).toEqual({
      plan: PLAN,
      groups: [],
    })
  })

  it('is null without a well-formed plan or groups', () => {
    expect(parsePreview([])).toBeNull()
    expect(parsePreview({ plan: null, groups: [] })).toBeNull()
    expect(parsePreview({ plan: 'A'.repeat(64), groups: [] })).toBeNull()
    expect(parsePreview({ plan: PLAN, groups: [{}] })).toBeNull()
    expect(parsePreview({ plan: PLAN })).toBeNull()
  })
})
