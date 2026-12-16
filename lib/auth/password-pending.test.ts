import { describe, expect, it } from 'vitest'
import {
  PASSWORD_PENDING_PATH,
  gatesPath,
  passwordPending,
} from './password-pending'

describe('passwordPending', () => {
  const account = { is_anonymous: false }
  it.each([
    [
      'an account with the flag',
      { ...account, user_metadata: { password_pending: true } },
      true,
    ],
    [
      'an account with the flag cleared',
      { ...account, user_metadata: { password_pending: null } },
      false,
    ],
    ['an account without metadata', account, false],
    [
      'a truthy non-true flag',
      { ...account, user_metadata: { password_pending: 'yes' } },
      false,
    ],
    [
      'a guest who asked for the email',
      { is_anonymous: true, user_metadata: { password_pending: true } },
      false,
    ],
    ['nobody', null, false],
  ])('%s', (_, claims, expected) => {
    expect(passwordPending(claims)).toBe(expected)
  })
})

describe('gatesPath', () => {
  it.each([
    '/',
    '/groups',
    '/groups/a',
    '/groups/new',
    '/sign-in',
    '/guest',
    '/update-passwords',
  ])('gates %s', (path) => expect(gatesPath('GET', path)).toBe(true))
  it.each([
    PASSWORD_PENDING_PATH,
    '/auth/confirm',
    '/auth/callback',
    '/privacy',
    '/api/health',
    '/api/last-group',
    '/api/fx/refresh',
  ])('lets %s through (no redirect loop, links, JSON APIs)', (path) =>
    expect(gatesPath('GET', path)).toBe(false),
  )
  it.each(['POST', 'PUT', 'DELETE'])(
    'lets a %s through: Server Actions such as sign-out',
    (method) => expect(gatesPath(method, '/groups/a')).toBe(false),
  )
  it('gates HEAD like GET', () => expect(gatesPath('HEAD', '/')).toBe(true))
})
