import { assertLocalApiUrl, assertLocalDbUrl } from './local-url'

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
    // pg reads query parameters over the URL's host and port.
    [
      'a host override',
      'postgresql://postgres@127.0.0.1:54322/postgres?host=db.example.com',
    ],
    [
      'a port override',
      'postgresql://postgres@127.0.0.1:54322/postgres?port=5432',
    ],
    [
      'a hostaddr override',
      'postgresql://postgres@127.0.0.1:54322/postgres?hostaddr=203.0.113.5',
    ],
    [
      'a percent-encoded host override',
      'postgresql://postgres@127.0.0.1:54322/postgres?%68ost=db.example.com',
    ],
    [
      'a percent-encoded port override',
      'postgresql://postgres@127.0.0.1:54322/postgres?p%6Frt=5432',
    ],
    ['an empty query', 'postgresql://postgres@127.0.0.1:54322/postgres?'],
    ['a fragment', 'postgresql://postgres@127.0.0.1:54322/postgres#x'],
  ])('refuses %s', (_, url) => {
    expect(() => assertLocalDbUrl(url)).toThrow()
  })

  it('never echoes the URL (it may hold a password)', () => {
    const url = 'postgresql://u:s3cret@example.com:5432/db'
    expect(() => assertLocalDbUrl(url)).toThrow(/^(?!.*s3cret)/)
  })
})

describe('assertLocalApiUrl: the RLS tests call only a local stack API', () => {
  it.each([
    ['http://127.0.0.1:54321', 'http://127.0.0.1:54321'],
    ['http://localhost:54521/', 'http://localhost:54521'],
    ['http://[::1]:54300', 'http://[::1]:54300'],
  ])('accepts %s', (url, origin) => {
    expect(assertLocalApiUrl(url)).toBe(origin)
  })

  it.each([
    ['unset', undefined],
    ['not a URL', 'nope'],
    ['hosted', 'https://abcdefghijklmnopqrst.supabase.co'],
    ['https locally', 'https://127.0.0.1:54321'],
    ['a LAN host', 'http://192.168.1.10:54321'],
    ['another port', 'http://127.0.0.1:8080'],
    ['no port', 'http://127.0.0.1'],
    ['a path', 'http://127.0.0.1:54321/rest/v1'],
    ['a query', 'http://127.0.0.1:54321?x=1'],
    ['an empty query', 'http://127.0.0.1:54321?'],
    ['a fragment', 'http://127.0.0.1:54321#x'],
    ['credentials', 'http://u:p@127.0.0.1:54321'],
  ])('refuses %s', (_label, url) => {
    expect(() => assertLocalApiUrl(url)).toThrow(/API_URL/)
  })
})
