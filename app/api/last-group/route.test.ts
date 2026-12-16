import { LAST_GROUP_COOKIE } from '@/lib/auth/last-group'

const { POST } = await import('./route')

const GROUP = '00000000-0000-4000-8000-000000000800'
const post = (body: string, type = 'application/json') =>
  POST(
    new Request('http://localhost/api/last-group', {
      method: 'POST',
      headers: { 'content-type': type },
      body,
    }),
  )

describe('POST /api/last-group (#51)', () => {
  it('remembers the group in an httpOnly, same-site cookie on this device', async () => {
    const res = await post(JSON.stringify({ groupId: GROUP }))
    expect(res.status).toBe(204)
    const cookie = res.headers.get('set-cookie') ?? ''
    expect(cookie).toContain(`${LAST_GROUP_COOKIE}=${GROUP}`)
    expect(cookie).toMatch(/HttpOnly/i)
    expect(cookie).toMatch(/SameSite=lax/i)
    expect(cookie).toMatch(/Path=\//)
    expect(cookie).toMatch(/Max-Age=\d+/)
    expect(res.headers.get('cache-control')).toBe('no-store')
  })

  it.each([
    ['not a UUID', JSON.stringify({ groupId: 'abc' })],
    [
      'an upper-case UUID',
      JSON.stringify({ groupId: 'ABCDEF00-0000-4000-8000-000000000800' }),
    ],
    ['no groupId', JSON.stringify({})],
    ['malformed JSON', '{'],
  ])('refuses %s, setting nothing', async (_, body) => {
    const res = await post(body)
    expect(res.status).toBe(400)
    expect(res.headers.get('set-cookie')).toBeNull()
  })

  it('refuses anything but JSON (no cross-site form post), setting nothing', async () => {
    const res = await post(
      `groupId=${GROUP}`,
      'application/x-www-form-urlencoded',
    )
    expect(res.status).toBe(415)
    expect(res.headers.get('set-cookie')).toBeNull()
  })
})
