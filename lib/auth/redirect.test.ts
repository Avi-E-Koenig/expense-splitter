import fc from 'fast-check'
import { isProtected, safeNext, signInUrl } from './redirect'

describe('safeNext', () => {
  it.each([
    ['/groups/abc', '/groups/abc'],
    ['/groups/abc?tab=expenses#x', '/groups/abc?tab=expenses#x'],
    ['/', '/'],
    ['/a/../b', '/b'],
  ])('keeps the same-origin path %s', (raw, expected) => {
    expect(safeNext(raw)).toBe(expected)
  })

  it.each([
    [null],
    [undefined],
    [''],
    ['groups'],
    ['//evil.example'],
    ['//evil.example/path'],
    ['/\\evil.example'],
    ['\\\\evil.example'],
    ['/path\\..\\..'],
    ['https://evil.example'],
    ['javascript:alert(1)'],
    [' /groups'],
    ['/\t/evil.example'],
    ['/\n/evil.example'],
    ['/%0a'.replace('%0a', '\n')],
    ['/auth/callback?code=x'],
    ['/auth/confirm'],
    ['/' + 'a'.repeat(2048)],
    // Dot segments that normalize to "//host" (GPT review on #47).
    ['/a/..//evil.example'],
    ['/a/%2e%2e//evil.example'],
    ['/a/%2E%2E//evil.example'],
    ['/%2e%2e//evil.example'],
    ['/.//evil.example'],
    ['/a/./..//evil.example'],
    ['/a/b/../..//evil.example'],
    ['/a/..%2f/evil.example'.replace('%2f', '/')],
    ['/x/..//auth/callback'],
  ])('falls back for %j', (raw) => {
    expect(safeNext(raw)).toBe('/')
  })

  it('uses the given fallback', () => {
    expect(safeNext('//evil.example', '/groups')).toBe('/groups')
  })

  it('always returns a same-origin path, whatever the input', () => {
    fc.assert(
      fc.property(
        fc.oneof(
          fc.string({ unit: 'binary' }),
          // Paths built from segments that tend to normalize badly.
          fc
            .array(
              fc.constantFrom(
                '',
                '.',
                '..',
                '%2e',
                '%2e%2e',
                '%2E.',
                '%2f',
                '%5c',
                'evil.example',
                'a',
                '\\',
                '@',
                ':',
              ),
              { maxLength: 8 },
            )
            .map((parts) => '/' + parts.join('/')),
        ),
        (raw) => {
          const out = safeNext(raw)
          const base = 'https://split.example'
          expect(out.startsWith('/')).toBe(true)
          expect(out.startsWith('//')).toBe(false)
          expect(new URL(out, base).origin).toBe(base)
        },
      ),
    )
  })
})

describe('isProtected', () => {
  const prefixes = ['/groups', '/account']

  it.each([
    ['/groups', true],
    ['/groups/', true],
    ['/groups/abc', true],
    ['/account', true],
    ['/groupsx', false],
    ['/', false],
    ['/sign-in', false],
  ])('%s → %s', (path, expected) => {
    expect(isProtected(path, prefixes)).toBe(expected)
  })

  it('protects nothing by default until group routes exist', () => {
    expect(isProtected('/groups/abc')).toBe(false)
  })
})

describe('signInUrl', () => {
  it('sends the path and query back through next', () => {
    const url = signInUrl(new URL('https://split.example/groups/abc?tab=x'))
    expect(url.origin).toBe('https://split.example')
    expect(url.pathname).toBe('/sign-in')
    expect(url.searchParams.get('next')).toBe('/groups/abc?tab=x')
  })

  it('drops the hash and any other query', () => {
    const url = signInUrl(new URL('https://split.example/groups#frag'))
    expect([...url.searchParams.keys()]).toEqual(['next'])
    expect(url.hash).toBe('')
  })
})
