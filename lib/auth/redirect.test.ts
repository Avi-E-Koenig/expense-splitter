import fc from 'fast-check'

const groupsHome = vi.fn()
vi.mock('./last-group', () => ({ groupsHome: () => groupsHome() }))
import {
  PRODUCTION_ORIGIN,
  accountDestination,
  isProtected,
  landingPath,
  safeNext,
  signInUrl,
  siteOrigin,
} from './redirect'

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

  it('protects the group routes and /update-password by default', () => {
    expect(isProtected('/groups/abc')).toBe(true)
    expect(isProtected('/update-password')).toBe(true)
    expect(isProtected('/guest')).toBe(false)
    expect(isProtected('/sign-in')).toBe(false)
    expect(isProtected('/')).toBe(false)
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

describe('siteOrigin', () => {
  const requested = new URL('https://attacker-host.example/groups')

  it('uses the canonical origin in production, whatever the Host', () => {
    expect(siteOrigin(requested, { VERCEL_ENV: 'production' })).toBe(
      PRODUCTION_ORIGIN,
    )
  })

  it("uses the request's origin in previews and locally", () => {
    expect(siteOrigin(requested, { VERCEL_ENV: 'preview' })).toBe(
      requested.origin,
    )
    expect(siteOrigin(requested, {})).toBe(requested.origin)
  })

  it('builds the sign-in URL on that origin', () => {
    const url = signInUrl(requested, PRODUCTION_ORIGIN)
    expect(url.origin).toBe(PRODUCTION_ORIGIN)
    expect(url.searchParams.get('next')).toBe('/groups')
  })
})

describe('landingPath', () => {
  it("is the account's home: groupsHome (#51, #130)", async () => {
    groupsHome.mockResolvedValue('/groups/00000000-0000-4000-8000-000000000800')
    expect(await landingPath()).toBe(
      '/groups/00000000-0000-4000-8000-000000000800',
    )
  })
})

describe('accountDestination (#130)', () => {
  it.each(['/', '/?x=1', '/#features', '/?x=1#features', '/./', '/a/..'])(
    "sends %s (the landing page) to the account's home",
    async (path) => {
      groupsHome.mockResolvedValue('/groups/new')
      expect(await accountDestination(path)).toBe('/groups/new')
    },
  )

  it.each(['/settings', '/settings?tab=x', '/groups/abc#top', '/privacy'])(
    'keeps %s as given',
    async (path) => {
      groupsHome.mockResolvedValue('/groups/new')
      expect(await accountDestination(path)).toBe(path)
    },
  )
})
