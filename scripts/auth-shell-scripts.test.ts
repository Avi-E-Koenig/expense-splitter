// configure-prod-auth.sh and check-prod-auth.sh: the paths that stop before
// any network call (failed preflight, missing confirmation, wrong
// destination). Fake secrets must never reach the output.
import { spawnSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const SECRETS = [
  'FAKE-smtp-password-333',
  'FAKE-google-secret-222',
  '0x4FAKEturnstile111',
  'FAKE-token-444',
]
const good = {
  SMTP_HOST: 'smtp.forwardemail.net',
  SMTP_PORT: '465',
  SMTP_USER: 'noreply@avi-koenig.dev',
  SMTP_PASSWORD: SECRETS[0],
  GOOGLE_OAUTH_CLIENT_ID: 'client.apps.googleusercontent.com',
  GOOGLE_OAUTH_CLIENT_SECRET: SECRETS[1],
  TURNSTILE_SECRET_KEY: SECRETS[2],
}

// A throwaway HOME with a fake CLI token and a chmod-600 env file.
function sandbox(entries: Record<string, string>) {
  const home = mkdtempSync(join(tmpdir(), 'auth-scripts-'))
  mkdirSync(join(home, '.supabase'))
  writeFileSync(join(home, '.supabase/access-token'), SECRETS[3])
  const envFile = join(home, 'env')
  writeFileSync(
    envFile,
    Object.entries(entries)
      .map(([k, v]) => `${k}=${v}\n`)
      .join(''),
  )
  chmodSync(envFile, 0o600)
  return { home, envFile }
}

function runScript(
  script: string,
  args: string[],
  env: Record<string, string>,
) {
  // PATH without curl would also do; the asserted paths exit before it.
  const r = spawnSync('bash', [script, ...args], {
    env: {
      PATH: process.env.PATH ?? '',
      ...env,
    } as unknown as NodeJS.ProcessEnv,
    encoding: 'utf8',
    input: '',
  })
  const out = r.stdout + r.stderr
  for (const s of SECRETS) expect(out).not.toContain(s)
  return { status: r.status, out }
}

describe('configure-prod-auth.sh', () => {
  it('fails the preflight on a wrong SMTP host and changes nothing', () => {
    const { home, envFile } = sandbox({
      ...good,
      SMTP_HOST: 'smtp.evil.example',
    })
    const { status, out } = runScript(
      'scripts/configure-prod-auth.sh',
      ['A', envFile],
      { HOME: home },
    )
    expect(status).toBe(1)
    expect(out).toContain('SMTP_HOST is not smtp.forwardemail.net')
    expect(out).not.toContain('Preflight OK')
  })

  it('fails the preflight on a test-key Turnstile secret', () => {
    const { home, envFile } = sandbox({
      ...good,
      TURNSTILE_SECRET_KEY: '1x0000000000000000000000000000000AA',
    })
    const { status, out } = runScript(
      'scripts/configure-prod-auth.sh',
      ['C', envFile],
      { HOME: home },
    )
    expect(status).toBe(1)
    expect(out).toContain('TURNSTILE_SECRET_KEY is not a live Turnstile secret')
  })

  it('refuses an env file that is not chmod 600', () => {
    const { home, envFile } = sandbox(good)
    chmodSync(envFile, 0o644)
    const { status, out } = runScript(
      'scripts/configure-prod-auth.sh',
      ['B', envFile],
      { HOME: home },
    )
    expect(status).toBe(1)
    expect(out).toContain('must be chmod 600')
  })

  it.each(['A', 'B', 'C'])('batch %s stops without CONFIRM=<ref>', (batch) => {
    const { home, envFile } = sandbox(good)
    const { status, out } = runScript(
      'scripts/configure-prod-auth.sh',
      [batch, envFile],
      { HOME: home },
    )
    expect(status).toBe(1)
    expect(out).toContain('Preflight OK')
    expect(out).toContain('not confirmed; nothing changed')
  })

  it('stops on a CONFIRM for the wrong project', () => {
    const { home, envFile } = sandbox(good)
    const { status, out } = runScript(
      'scripts/configure-prod-auth.sh',
      ['A', envFile],
      {
        HOME: home,
        CONFIRM: 'yzpbphrkwbdfpdheoold',
      },
    )
    expect(status).toBe(1)
    expect(out).toContain('not confirmed; nothing changed')
  })
})

describe('check-prod-auth.sh', () => {
  it('refuses a URL that is not production before sending the key', () => {
    const { status, out } = runScript('scripts/check-prod-auth.sh', [], {
      NEXT_PUBLIC_SUPABASE_URL: 'https://evil.example',
      NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_FAKE',
    })
    expect(status).toBe(1)
    expect(out).toContain(
      "NEXT_PUBLIC_SUPABASE_URL is not production's API URL",
    )
  })

  it('refuses a key that is not a publishable key', () => {
    const { status, out } = runScript('scripts/check-prod-auth.sh', [], {
      NEXT_PUBLIC_SUPABASE_URL: 'https://xzgnpsbtdyifmckzbkjz.supabase.co',
      NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: SECRETS[3],
    })
    expect(status).toBe(1)
    expect(out).toContain('is not a publishable key')
  })
})
