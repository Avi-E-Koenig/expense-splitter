// @vitest-environment node
import { DEFAULT_PREFERENCES } from '@/lib/preferences/contract'
import { isSetPreferencesArgs, saveOutcome } from './save'

const args = (over: Record<string, unknown> = {}) => ({
  p_default_currency: null,
  p_number_format: null,
  p_theme: 'dark',
  ...over,
})

describe('isSetPreferencesArgs', () => {
  it('accepts a partial save, and the currency clear', () => {
    expect(isSetPreferencesArgs(args())).toBe(true)
    expect(
      isSetPreferencesArgs(args({ p_default_currency: '', p_theme: null })),
    ).toBe(true)
    expect(
      isSetPreferencesArgs(
        args({ p_default_currency: 'EUR', p_number_format: "1'234.56" }),
      ),
    ).toBe(true)
  })

  it.each([
    ['nothing to change', args({ p_theme: null })],
    ['an unknown currency', args({ p_default_currency: 'XXX' })],
    ["'' for the format", args({ p_number_format: '' })],
    ["'' for the theme", args({ p_theme: '' })],
    ['a locale, not a style', args({ p_number_format: 'de-DE' })],
    ['an extra key', { ...args(), p_user_id: 'x' }],
    ['a missing key', { p_theme: 'dark', p_number_format: null }],
    ['not an object', 'dark'],
    ['an array', [null, null, 'dark']],
  ])('refuses %s', (_, v) => {
    expect(isSetPreferencesArgs(v)).toBe(false)
  })
})

describe('saveOutcome', () => {
  const row = {
    default_currency: 'EUR',
    number_format: '1.234,56',
    theme: 'dark',
    updated_at: '2026-12-16T00:00:00Z',
  }

  it('saved: the row as stored', () => {
    expect(saveOutcome(row, null, 200)).toEqual({
      status: 'saved',
      preferences: {
        defaultCurrency: 'EUR',
        numberFormat: '1.234,56',
        theme: 'dark',
      },
    })
  })

  it.each([0, 408, 429, 500, 503])('status %i: unknown', (status) => {
    expect(saveOutcome(null, { message: 'x' }, status).status).toBe('unknown')
  })

  it.each([
    'NOT_AUTHENTICATED',
    'UNSUPPORTED_CURRENCY',
    'NUMBER_FORMAT_INVALID',
    'THEME_INVALID',
  ])('%s: refused, with its message', (code) => {
    const outcome = saveOutcome(null, { message: code }, 400)
    expect(outcome).toMatchObject({ status: 'rejected', code })
    expect(outcome.status === 'rejected' && outcome.message).toBeTruthy()
  })

  it('no function yet (PGRST202): unavailable', () => {
    expect(saveOutcome(null, { code: 'PGRST202' }, 404)).toMatchObject({
      status: 'rejected',
      code: 'UNAVAILABLE',
    })
  })

  it('an error it does not know, or a body that is not a row: unknown', () => {
    expect(saveOutcome(null, { message: 'deadlock' }, 400).status).toBe(
      'unknown',
    )
    expect(saveOutcome(null, null, 200).status).toBe('unknown')
    expect(saveOutcome([row], null, 200).status).toBe('unknown')
  })

  it.each([
    ['an empty object', {}],
    ['an unknown theme', { ...row, theme: 'sepia' }],
    ['an unknown format', { ...row, number_format: 'de-DE' }],
    ['an unknown currency', { ...row, default_currency: 'XXX' }],
    ['a missing currency key', { number_format: 'auto', theme: 'dark' }],
  ])('%s is not a confirmed save (unknown)', (_, body) => {
    expect(saveOutcome(body, null, 200).status).toBe('unknown')
  })

  it('a null currency is a valid row (no preference)', () => {
    expect(saveOutcome({ ...row, default_currency: null }, null, 200)).toEqual({
      status: 'saved',
      preferences: {
        ...DEFAULT_PREFERENCES,
        numberFormat: '1.234,56',
        theme: 'dark',
      },
    })
  })
})
