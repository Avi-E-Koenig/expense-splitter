import { assertLocalHttpOrigin } from './local-stack'

describe('assertLocalHttpOrigin', () => {
  it.each([
    'http://127.0.0.1:54321',
    'http://localhost:54621/',
    'http://[::1]:54324',
  ])('accepts %s', (raw) => {
    expect(assertLocalHttpOrigin(raw, 'X')).toBe(new URL(raw).origin)
  })

  it.each([
    undefined,
    '',
    'https://xzgnpsbtdyifmckzbkjz.supabase.co',
    'http://127.0.0.1:3000',
    'http://127.0.0.1:55000',
    'http://127.0.0.1',
    'https://127.0.0.1:54321',
    'http://127.0.0.1.evil.example:54321',
    'http://user:pw@127.0.0.1:54321',
    'http://127.0.0.1:54321/path',
    'http://127.0.0.1:54321?x=1',
    'http://127.0.0.1:54321#x',
  ])('refuses %s without echoing it', (raw) => {
    expect(() => assertLocalHttpOrigin(raw, 'MAILPIT_URL')).toThrow(
      /^MAILPIT_URL must be a local stack origin/,
    )
    try {
      assertLocalHttpOrigin(raw, 'MAILPIT_URL')
    } catch (e) {
      if (raw) expect((e as Error).message).not.toContain(raw)
    }
  })
})
