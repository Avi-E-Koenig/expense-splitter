// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { browserCookieOptions, serverCookieOptions } from './cookie-options'

describe('session cookie options', () => {
  it.each([
    [{ VERCEL: '1', VERCEL_ENV: 'production' }, true],
    [{ VERCEL: '1', VERCEL_ENV: 'preview' }, true],
    [{ VERCEL_ENV: 'something-new' }, true],
    [{}, false],
  ])('server %j → secure %s', (env, secure) => {
    expect(serverCookieOptions(env)).toEqual({
      path: '/',
      sameSite: 'lax',
      secure,
    })
  })

  it('browser: secure on https only', () => {
    expect(browserCookieOptions('https:').secure).toBe(true)
    expect(browserCookieOptions('http:').secure).toBe(false)
  })
})
