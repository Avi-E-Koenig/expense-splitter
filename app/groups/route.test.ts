// @vitest-environment node
import { NextRequest } from 'next/server'

const groupsHome = vi.fn()
vi.mock('@/lib/auth/last-group', () => ({ groupsHome: () => groupsHome() }))

const { GET } = await import('./route')

afterEach(() => vi.unstubAllEnvs())

describe('GET /groups (#130)', () => {
  it("redirects to the account's home, uncached", async () => {
    groupsHome.mockResolvedValue('/groups/new')
    const res = await GET(new NextRequest('https://split.example/groups'))
    expect(res.status).toBe(307)
    expect(res.headers.get('location')).toBe('https://split.example/groups/new')
    expect(res.headers.get('cache-control')).toBe('private, no-store')
  })

  it('uses the canonical origin in production', async () => {
    vi.stubEnv('VERCEL_ENV', 'production')
    groupsHome.mockResolvedValue('/groups/abc')
    const res = await GET(new NextRequest('https://evil.example/groups'))
    expect(res.headers.get('location')).toBe(
      'https://split.avi-koenig.dev/groups/abc',
    )
  })
})
