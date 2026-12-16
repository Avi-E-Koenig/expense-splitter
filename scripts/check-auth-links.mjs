#!/usr/bin/env node
// Read-only checks of a hosted project's email-link redirects (#75): no
// key, no user, no write. A verify call with a bogus token makes Auth
// redirect without verifying anything, which shows where real links go:
//   - a forged redirect_to falls back to the site URL (the allow-list holds)
//   - <site>/auth/callback, the app's only link target, is allow-listed
//   - an https site sends HSTS (a year or more)
// Usage: node scripts/check-auth-links.mjs <production|staging> <site-origin>
// The project comes from supabase/targets.json, never from the env.
import { readFileSync } from 'node:fs'
import { fileURLToPath, pathToFileURL } from 'node:url'

/** A failure whose message is safe to print. */
export class LinkCheckError extends Error {}

const fail = (msg) => {
  throw new LinkCheckError(msg)
}

/**
 * Returns one line per check passed; throws LinkCheckError on the first
 * failure.
 * @param {{
 *   target: string,
 *   site: string,
 *   targets: Record<string, string>,
 *   fetch: typeof globalThis.fetch,
 * }} opts
 */
export async function checkAuthLinks({ target, site, targets, fetch }) {
  const ref = Object.hasOwn(targets, target) ? targets[target] : undefined
  if (!ref || target.startsWith('$')) fail(`unknown target ${target}`)
  let origin
  try {
    origin = new URL(site).origin
  } catch {
    fail('site is not a URL')
  }
  if (origin !== site) fail('site must be an origin (no path)')
  const get = async (url, init) => {
    try {
      return await fetch(url, { ...init, signal: AbortSignal.timeout(20_000) })
    } catch {
      fail(`${new URL(url).host}: request failed`)
    }
  }

  /** Where a link carrying redirect_to=`to` lands (origin + path). */
  const landing = async (to) => {
    const q = new URLSearchParams({
      token: 'bogus-link-check',
      type: 'signup',
      redirect_to: to,
    })
    const res = await get(`https://${ref}.supabase.co/auth/v1/verify?${q}`, {
      redirect: 'manual',
    })
    const location = res.headers.get('location')
    if (res.status < 300 || res.status > 399 || !location)
      fail(`verify answered HTTP ${res.status}, not a redirect`)
    const u = new URL(location)
    return `${u.origin}${u.pathname}`
  }

  const lines = []
  if ((await landing('https://evil.example/')) !== `${site}/`)
    fail('a forged redirect_to does not fall back to the site URL')
  lines.push('forged redirect_to falls back to the site')
  const callback = `${site}/auth/callback`
  if ((await landing(callback)) !== callback)
    fail(`${callback} is not on the redirect allow-list`)
  lines.push('allow-listed callback kept')

  if (site.startsWith('https:')) {
    const res = await get(`${site}/`, { redirect: 'manual' })
    const hsts = res.headers.get('strict-transport-security') ?? ''
    const age = Number(/max-age=(\d+)/.exec(hsts)?.[1] ?? 0)
    if (age < 31_536_000)
      fail(`HSTS missing or under a year (${hsts || 'none'})`)
    lines.push(`HSTS max-age=${age}`)
  }
  return lines
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const [target, site] = process.argv.slice(2)
  const file = fileURLToPath(
    new URL('../supabase/targets.json', import.meta.url),
  )
  try {
    const lines = await checkAuthLinks({
      target: target ?? '',
      site: site ?? '',
      targets: JSON.parse(readFileSync(file, 'utf8')),
      fetch: globalThis.fetch,
    })
    for (const l of lines) console.log(`auth links (${target}): OK ${l}`)
  } catch (e) {
    console.error(
      `auth links (${target}): FAIL: ${e instanceof LinkCheckError ? e.message : 'unexpected error'}`,
    )
    process.exit(1)
  }
}
