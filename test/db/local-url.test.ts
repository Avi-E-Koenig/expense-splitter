import { assertLocalDbUrl } from './local-url'

describe('assertLocalDbUrl: the DB tests refuse anything but a local stack', () => {
  it.each([
    'postgresql://postgres@127.0.0.1:54322/postgres',
    'postgres://postgres@localhost:54422/postgres',
    'postgresql://postgres@[::1]:54300/postgres',
    'postgresql://postgres@127.0.0.1:54999/postgres',
  ])('accepts %s', (url) => {
    expect(assertLocalDbUrl(url)).toBe(url)
  })

  it.each([
    ['unset', undefined],
    ['empty', ''],
    ['not a URL', 'nope'],
    [
      'a hosted pooler',
      'postgresql://postgres.abc@aws-0-eu-west-1.pooler.supabase.com:5432/postgres',
    ],
    [
      'a hosted db host',
      'postgresql://postgres@db.abcdefghijklmnopqrst.supabase.co:5432/postgres',
    ],
    ['a LAN host', 'postgresql://postgres@192.168.1.10:54322/postgres'],
    [
      'a local host on another port',
      'postgresql://postgres@127.0.0.1:5432/postgres',
    ],
    ['no port', 'postgresql://postgres@127.0.0.1/postgres'],
    [
      'a look-alike host',
      'postgresql://postgres@127.0.0.1.evil.example:54322/postgres',
    ],
    ['another scheme', 'mysql://root@127.0.0.1:54322/db'],
  ])('refuses %s', (_, url) => {
    expect(() => assertLocalDbUrl(url)).toThrow()
  })

  it('never echoes the URL (it may hold a password)', () => {
    const url = 'postgresql://u:s3cret@example.com:5432/db'
    expect(() => assertLocalDbUrl(url)).toThrow(/^(?!.*s3cret)/)
  })
})
