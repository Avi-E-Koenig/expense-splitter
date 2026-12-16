// @vitest-environment node
import { DEFAULT_PREFERENCES } from './contract'
import { preferencesOfRead } from './read'

describe('preferencesOfRead', () => {
  it('a row: its preferences, merged with the defaults', () => {
    expect(
      preferencesOfRead({ theme: 'dark', number_format: 'nope' }, null),
    ).toEqual({
      status: 'ok',
      preferences: { ...DEFAULT_PREFERENCES, theme: 'dark' },
      saved: true,
    })
  })

  it('no row yet (never saved): the defaults, and saving is open', () => {
    expect(preferencesOfRead(null, null)).toEqual({
      status: 'ok',
      preferences: DEFAULT_PREFERENCES,
      saved: false,
    })
  })

  it.each(['PGRST205', '42P01'])(
    'no table (%s): unavailable, the defaults',
    (code) => {
      expect(preferencesOfRead(null, { code })).toEqual({
        status: 'unavailable',
        preferences: DEFAULT_PREFERENCES,
      })
    },
  )

  it('any other failure: an error, the defaults', () => {
    expect(preferencesOfRead(null, { code: '57014' })).toEqual({
      status: 'error',
      preferences: DEFAULT_PREFERENCES,
    })
  })
})
