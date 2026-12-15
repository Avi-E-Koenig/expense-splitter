import { describe, expect, it } from 'vitest'
import { describeDeployEnv } from './deploy-env'

describe('describeDeployEnv', () => {
  it('reads the project ref from a hosted Supabase URL', () => {
    expect(
      describeDeployEnv({
        NEXT_PUBLIC_SUPABASE_URL: 'https://abcdefghijklmnopqrst.supabase.co',
      }).supabaseRef,
    ).toBe('abcdefghijklmnopqrst')
  })

  it('reports a local stack as "local"', () => {
    expect(
      describeDeployEnv({ NEXT_PUBLIC_SUPABASE_URL: 'http://127.0.0.1:54321' })
        .supabaseRef,
    ).toBe('local')
  })

  it('reports a missing or malformed URL as null', () => {
    expect(describeDeployEnv({}).supabaseRef).toBeNull()
    expect(
      describeDeployEnv({ NEXT_PUBLIC_SUPABASE_URL: 'not a url' }).supabaseRef,
    ).toBeNull()
    expect(
      describeDeployEnv({ NEXT_PUBLIC_SUPABASE_URL: 'https://example.com' })
        .supabaseRef,
    ).toBeNull()
  })

  it('passes through the Vercel environment, or "local" outside Vercel', () => {
    expect(describeDeployEnv({ VERCEL_ENV: 'preview' }).vercelEnv).toBe(
      'preview',
    )
    expect(describeDeployEnv({}).vercelEnv).toBe('local')
  })

  it.each([
    'SUPABASE_SECRET_KEY',
    'SUPABASE_DB_PASSWORD',
    'CRON_SECRET',
    'CURRENCY_API_KEY',
  ])('flags %s as privileged without exposing its value', (name) => {
    const result = describeDeployEnv({ [name]: 'value-that-must-not-leak' })
    expect(result.privileged).toBe(true)
    expect(JSON.stringify(result)).not.toContain('value-that-must-not-leak')
  })

  it('is not privileged when only public variables are set', () => {
    expect(
      describeDeployEnv({
        NEXT_PUBLIC_SUPABASE_URL: 'https://abcdefghijklmnopqrst.supabase.co',
        NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_x',
        SUPABASE_SECRET_KEY: '',
      }).privileged,
    ).toBe(false)
  })
})
