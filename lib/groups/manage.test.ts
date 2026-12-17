// @vitest-environment node
import { readFileSync } from 'node:fs'
import {
  manageOutcomeOfError,
  RPC_REFUSALS,
  nextSwatch,
  settlesRequest,
  SWATCHES,
} from './manage'
import { MEMBER_EMAIL_REFUSALS } from './member-email'

describe('manageOutcomeOfError', () => {
  it('is unknown without a response, on 5xx or with no error', () => {
    expect(manageOutcomeOfError({ message: 'NAME_INVALID' }, 0)).toEqual({
      status: 'unknown',
    })
    expect(manageOutcomeOfError({ message: 'NAME_INVALID' }, 503)).toEqual({
      status: 'unknown',
    })
    expect(manageOutcomeOfError(null, 400)).toEqual({ status: 'unknown' })
  })

  it('is unknown on a rate limit or a timeout (it says nothing yet)', () => {
    for (const status of [429, 408]) {
      expect(manageOutcomeOfError({ message: '' }, status)).toEqual({
        status: 'unknown',
      })
    }
  })

  it.each([
    ['NAME_INVALID', 'name'],
    ['DUPLICATE_NAME', 'name'],
    ['DESCRIPTION_INVALID', 'description'],
    ['UNSUPPORTED_CURRENCY', 'currency'],
    ['CURRENCY_LOCKED', 'currency'],
    ['AVATAR_INVALID', 'color'],
  ])('points %s at the %s field', (code, field) => {
    expect(manageOutcomeOfError({ message: code }, 400)).toMatchObject({
      status: 'rejected',
      code,
      field,
    })
  })

  it.each([
    'NOT_AUTHENTICATED',
    'NOT_OWNER',
    'NOT_A_MEMBER',
    'GROUP_LIMIT',
    'MEMBER_LIMIT',
    'MEMBER_NOT_FOUND',
    'MEMBER_NOT_REMOVED',
    'OWNER_MEMBER',
    'GROUP_NOT_SETTLED',
    'STALE_REVISION',
    'INVALID_REVISION',
    'IDEMPOTENCY_CONFLICT',
    'NULL_INPUT',
    'BALANCE_NOT_ZERO',
  ])('words %s as a form-level refusal', (code) => {
    const outcome = manageOutcomeOfError({ message: code }, 400)
    expect(outcome).toMatchObject({ status: 'rejected', code })
    expect(outcome).not.toHaveProperty('field')
    expect(outcome.status === 'rejected' && outcome.message).toBeTruthy()
  })

  it('carries the removed member’s id for RESTORE_REQUIRES_ID', () => {
    const id = '2da28a3b-c27e-4449-bbba-da2a466114f7'
    expect(
      manageOutcomeOfError(
        { message: 'RESTORE_REQUIRES_ID', details: id },
        400,
      ),
    ).toMatchObject({
      code: 'RESTORE_REQUIRES_ID',
      field: 'name',
      memberId: id,
    })
    expect(
      manageOutcomeOfError(
        { message: 'RESTORE_REQUIRES_ID', details: 'nope' },
        400,
      ),
    ).not.toHaveProperty('memberId')
  })

  it('says a plain refusal for an unrecognised 4xx', () => {
    expect(manageOutcomeOfError({ message: '' }, 404)).toMatchObject({
      status: 'rejected',
      code: 'HTTP_404',
    })
  })
})

describe('SWATCHES', () => {
  it('are named, distinct, #RRGGBB upper case', () => {
    const hexes = SWATCHES.map((s) => s.hex)
    expect(new Set(hexes).size).toBe(SWATCHES.length)
    for (const s of SWATCHES) {
      expect(s.hex).toMatch(/^#[0-9A-F]{6}$/)
      expect(s.name).toMatch(/^[A-Z][a-z]+$/)
    }
  })

  it('nextSwatch picks the first unused colour, case-insensitively', () => {
    expect(nextSwatch([])).toBe(SWATCHES[0].hex)
    expect(nextSwatch([SWATCHES[0].hex.toLowerCase()])).toBe(SWATCHES[1].hex)
    expect(nextSwatch(SWATCHES.map((s) => s.hex))).toBe(SWATCHES[0].hex)
  })
})

describe('settlesRequest', () => {
  const rejected = (code: string) =>
    ({ status: 'rejected', code, message: 'x' }) as const

  it('a save or a refusal from the RPC settles the request', () => {
    expect(
      settlesRequest({
        status: 'saved',
        result: {},
      }),
    ).toBe(true)
    for (const code of [
      'GROUP_LIMIT',
      'NAME_INVALID',
      'DUPLICATE_NAME',
      'IDEMPOTENCY_CONFLICT',
      'STALE_REVISION',
    ]) {
      expect(settlesRequest(rejected(code))).toBe(true)
    }
  })

  it('unknown, or a refusal that never reached the RPC, keeps it open', () => {
    expect(settlesRequest({ status: 'unknown' })).toBe(false)
    for (const code of [
      'NOT_AUTHENTICATED',
      'SESSION_CHANGED',
      'BAD_REQUEST',
      'HTTP_404',
      'JWT expired',
      'PGRST301',
    ]) {
      expect(settlesRequest(rejected(code))).toBe(false)
    }
  })

  it('a PostgREST 401 "JWT expired" keeps the request open', () => {
    const outcome = manageOutcomeOfError({ message: 'JWT expired' }, 401)
    expect(outcome.status).toBe('rejected')
    expect(settlesRequest(outcome)).toBe(false)
  })

  it('allows exactly the codes the group-write RPCs raise, less NOT_AUTHENTICATED', () => {
    // The group writes, #19's (add_member replaced, set_member_email) and
    // #117's leave_group.
    const sql = [
      'supabase/migrations/20261215200005_group_writes.sql',
      'supabase/migrations/20261215200012_members_email.sql',
      'supabase/migrations/20261217120000_leave_group.sql',
    ]
      .map((f) => readFileSync(f, 'utf8'))
      .join('\n')
    // seed_guest's own refusal lives in this file too, but no form calls it.
    const raised = new Set(
      [...sql.matchAll(/raise exception '([A-Z_]+)'/g)].map((m) => m[1]!),
    )
    raised.delete('NOT_AUTHENTICATED')
    raised.delete('NOT_ANONYMOUS')
    // Raised by helpers the RPCs call (clean_name, authorize_group …) too.
    expect([...RPC_REFUSALS].sort()).toEqual([...raised].sort())
  })

  it('includes every #19 refusal the contract lists', () => {
    for (const code of MEMBER_EMAIL_REFUSALS) {
      expect(RPC_REFUSALS.has(code), code).toBe(true)
      expect(settlesRequest(rejected(code)), code).toBe(true)
    }
  })
})
