import { describe, expect, it } from 'vitest'
import {
  parseRebaseEntries,
  parseRebasePlan,
  rebaseOutcomeOfError,
  rebaseSettles,
  REBASE_CAP,
} from './rebase'

const A = '00000000-0000-4000-8000-00000000000a'
const B = '00000000-0000-4000-8000-00000000000b'

function plan(over: Record<string, unknown> = {}) {
  return {
    group_id: '00000000-0000-4000-8000-000000000001',
    ledger_revision: '7',
    epoch: 1,
    rebases_left: 9,
    from_currency: 'USD',
    to_currency: 'EUR',
    rate: '0.8',
    rate_source: 'market',
    snapshot_id: '42',
    provider_updated_at: '2026-12-17T00:00:00+00:00',
    stale: false,
    reopened: false,
    balances: [
      { member_id: A, old_net_minor: '0', new_net_minor: '1', reopened: true },
      {
        member_id: B,
        old_net_minor: '-5',
        new_net_minor: '-1',
        reopened: false,
      },
    ],
    ...over,
  }
}

describe('parseRebasePlan', () => {
  it('reads a market plan, nets as bigint', () => {
    const p = parseRebasePlan(plan())!
    expect(p).toMatchObject({
      ledgerRevision: '7',
      from: 'USD',
      to: 'EUR',
      rate: '0.8',
      source: 'market',
      snapshotId: '42',
    })
    expect(p.balances[0]).toEqual({
      memberId: A,
      oldNet: 0n,
      newNet: 1n,
      reopened: true,
    })
    expect(p.balances[1]!.oldNet).toBe(-5n)
  })

  it('reads a manual plan (no snapshot)', () => {
    const p = parseRebasePlan(
      plan({
        rate_source: 'manual',
        snapshot_id: null,
        provider_updated_at: null,
      }),
    )
    expect(p?.source).toBe('manual')
  })

  it.each([
    ['a market plan without a snapshot', { snapshot_id: null }],
    ['a manual plan with a snapshot', { rate_source: 'manual' }],
    ['the same currency', { to_currency: 'USD' }],
    ['an unknown currency', { to_currency: 'XXX' }],
    ['a rate with 13 decimals', { rate: '0.1234567890123' }],
    ['an epoch past the cap', { epoch: REBASE_CAP + 1 }],
    [
      'a numeric net',
      {
        balances: [
          {
            member_id: A,
            old_net_minor: 0,
            new_net_minor: '0',
            reopened: false,
          },
        ],
      },
    ],
    ['a revision that is not decimal', { ledger_revision: '1e3' }],
    ['not an object', null],
  ])('refuses %s', (_, over) => {
    expect(
      parseRebasePlan(
        over === null ? null : plan(over as Record<string, unknown>),
      ),
    ).toBeNull()
  })
})

describe('parseRebaseEntries', () => {
  const entry = {
    id: '1',
    epoch: 1,
    from_currency: 'USD',
    to_currency: 'EUR',
    rate: '0.8',
    rate_source: 'market',
    snapshot_id: 42,
    provider_updated_at: '2026-12-17T00:00:00+00:00',
    stale_at_rebase: false,
    created_by: null,
    created_at: '2026-12-17T01:00:00+00:00',
    balances: [],
  }
  it('absent = none (an older database)', () => {
    expect(parseRebaseEntries(undefined)).toEqual([])
  })
  it('reads an entry whose account was deleted', () => {
    expect(parseRebaseEntries([entry])[0]).toMatchObject({
      epoch: 1,
      createdBy: null,
      stale: false,
    })
  })
  it('throws on a malformed entry, never a partial list', () => {
    expect(() => parseRebaseEntries([{ ...entry, rate: 'x' }])).toThrow()
    expect(() => parseRebaseEntries({})).toThrow()
  })
})

describe('rebaseOutcomeOfError', () => {
  it('a stale preview keeps what moved', () => {
    expect(
      rebaseOutcomeOfError(
        { message: 'REBASE_PREVIEW_STALE', details: 'rate' },
        409,
      ),
    ).toMatchObject({ status: 'rejected', stale: 'rate' })
  })
  it('a rate refusal points at the rate field', () => {
    expect(
      rebaseOutcomeOfError({ message: 'FX_RATE_REQUIRED' }, 400),
    ).toMatchObject({ rateField: true })
  })
  it.each([0, 408, 429, 500, 503])('status %i is unknown', (status) => {
    expect(rebaseOutcomeOfError({ message: 'NOT_OWNER' }, status)).toEqual({
      status: 'unknown',
    })
  })
  it('an unlisted 4xx is a generic refusal', () => {
    expect(rebaseOutcomeOfError({ message: 'WHAT' }, 400)).toMatchObject({
      status: 'rejected',
      code: 'WHAT',
    })
  })
})

describe('rebaseSettles', () => {
  it('ok and the RPC refusals settle; unknown and session ones do not', () => {
    expect(rebaseSettles({ status: 'unknown' })).toBe(false)
    expect(
      rebaseSettles(rebaseOutcomeOfError({ message: 'REBASE_LIMIT' }, 400)),
    ).toBe(true)
    expect(
      rebaseSettles(
        rebaseOutcomeOfError({ message: 'NOT_AUTHENTICATED' }, 401),
      ),
    ).toBe(false)
  })
})
