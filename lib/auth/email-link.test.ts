import { landingAfter, parseLinkQuery } from './email-link'

const HASH = 'pkce_' + 'a1'.repeat(28)
const parse = (q: string) => parseLinkQuery(new URLSearchParams(q))

describe('parseLinkQuery', () => {
  it('reads a PKCE code and ignores any type', () => {
    expect(parse('code=abc&type=recovery&next=%2Fgroups')).toEqual({
      kind: 'code',
      code: 'abc',
      next: '/groups',
    })
  })

  it.each(['signup', 'recovery', 'email_change'])(
    'reads a %s token_hash link',
    (type) => {
      expect(parse(`token_hash=${HASH}&type=${type}`)).toEqual({
        kind: 'token',
        tokenHash: HASH,
        type,
        next: '/',
      })
    },
  )

  it('makes next safe', () => {
    expect(parse('code=abc&next=%2Fa%2F..%2F%2Fevil.example')).toMatchObject({
      next: '/',
    })
  })

  it.each([
    ['nothing', ''],
    ['a Supabase error', 'error=access_denied&code=abc'],
    ['both a code and a token', `code=abc&token_hash=${HASH}&type=signup`],
    ['a repeated code', 'code=a&code=b'],
    ['a repeated token', `token_hash=${HASH}&token_hash=${HASH}&type=signup`],
    ['a repeated type', `token_hash=${HASH}&type=signup&type=recovery`],
    ['a repeated next', 'code=a&next=%2Fa&next=%2Fb'],
    ['a token without a type', `token_hash=${HASH}`],
    ['a type we never send (magiclink)', `token_hash=${HASH}&type=magiclink`],
    ['a type we never send (invite)', `token_hash=${HASH}&type=invite`],
    ['a malformed token', 'token_hash=..%2F..&type=signup'],
  ])('rejects %s', (_name, q) => {
    expect(parse(q)).toEqual({ kind: 'invalid' })
  })
})

describe('landingAfter', () => {
  it('sends a verified reset to /update-password, others to next', () => {
    expect(landingAfter('recovery', '/groups')).toBe('/update-password')
    expect(landingAfter('signup', '/groups')).toBe('/groups')
  })
})
