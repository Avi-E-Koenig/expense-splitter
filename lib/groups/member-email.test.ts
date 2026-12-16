import { describe, expect, it } from 'vitest'

import { MEMBER_EMAIL_MAX, normalizeMemberEmail } from './member-email'

describe('normalizeMemberEmail', () => {
  it('trims (as trim_ws does) and lower-cases', () => {
    expect(normalizeMemberEmail('  Sam@Example.COM\t')).toBe('sam@example.com')
    expect(normalizeMemberEmail(' sam@example.com ')).toBe('sam@example.com')
  })

  it('refuses what the RPCs refuse as EMAIL_INVALID', () => {
    for (const bad of [
      '',
      '   ',
      'sam',
      '@example.com',
      'sam@',
      'sam@@example.com',
      'sam@exa@mple.com',
      'sam smith@example.com',
    ]) {
      expect(normalizeMemberEmail(bad)).toBeNull()
    }
  })

  it('allows up to members.email’s 320 characters', () => {
    const at = (n: number) => `${'a'.repeat(n - 12)}@example.com`
    expect(normalizeMemberEmail(at(MEMBER_EMAIL_MAX))).toHaveLength(320)
    expect(normalizeMemberEmail(at(MEMBER_EMAIL_MAX + 1))).toBeNull()
  })
})
