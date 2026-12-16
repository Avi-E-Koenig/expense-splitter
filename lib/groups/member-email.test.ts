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

  it('folds only A–Z, whatever the locale', () => {
    expect(normalizeMemberEmail('IVAN@EXAMPLE.COM')).toBe('ivan@example.com')
  })

  it('refuses anything that is not printable ASCII', () => {
    const cp = (...points: number[]) => String.fromCodePoint(...points)
    for (const bad of [
      `${cp(0x130)}van@example.com`, // İ: lower() folds it by locale
      `stra${cp(0xdf)}e@example.de`, // ß
      `${cp(0x212a)}im@example.com`, // Kelvin sign: lower() makes it k
      `sam${cp(0x1f600)}@example.com`, // astral: 2 UTF-16 units, 1 code point
      `sam${cp(0xa0)}x@example.com`, // NBSP inside, not at an edge
      `sam${cp(0x2028)}x@example.com`,
      `sam${cp(0x7f)}@example.com`, // DEL
      `sam${cp(0x1)}@example.com`,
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
