/**
 * Where to send a user after sign-in, and which routes need one (#17).
 * Pure functions, shared by the proxy, the auth callback and the forms.
 */

import { vercelEnvOf } from '@/lib/deploy-env'

/**
 * Production's only origin. The *.vercel.app domains 301 to it (#3), and
 * it is the one URL on Supabase's redirect allow-list (#4).
 */
export const PRODUCTION_ORIGIN = 'https://split.avi-koenig.dev'

// A dummy origin: a value that resolves to any other origin is rejected.
const BASE = 'https://next.invalid'
const MAX_LENGTH = 2048
// Backslashes (browsers read "/\host" as "//host"), control characters
// and whitespace that URL parsing strips or rewrites.
const UNSAFE = /[\\\u0000- \u007f]/

/**
 * Route prefixes that need a signed-in user (an account or a guest). A
 * new signed-in-only route adds its prefix here.
 */
export const PROTECTED_PREFIXES: readonly string[] = [
  '/groups',
  '/settings',
  '/update-password',
]

/** An account's home (#130): app/groups/route.ts sends it on to a group. */
export const GROUPS_PATH = '/groups'

/**
 * Whether a page load of "/" goes to GROUPS_PATH instead (#130): only
 * for a permanent account. A guest keeps the landing page, and so does a
 * visitor or a session Auth couldn't verify. `is_anonymous` must be
 * present and false (a missing flag isn't proof); never read `amr` for
 * this: a converted guest keeps its `anonymous` entry.
 */
export function homeGoesToGroups(
  request: { method: string; nextUrl: { pathname: string } },
  claims: { is_anonymous?: unknown } | null | undefined,
): boolean {
  return (
    (request.method === 'GET' || request.method === 'HEAD') &&
    request.nextUrl.pathname === '/' &&
    claims?.is_anonymous === false
  )
}

/**
 * Where a sign-in with no `next` lands: the account's home (#51, #130),
 * see groupsHome. Server only; imported lazily so the proxy and the forms
 * don't load it.
 */
export async function landingPath(): Promise<string> {
  const { groupsHome } = await import('./last-group')
  return groupsHome()
}

/**
 * Where a Server Action sends a permanent account that should land on
 * `path`: the landing page ("/" by its normalized pathname, whatever its
 * query or fragment) becomes landingPath() (#130). An action's redirect
 * renders its target in the same response, without the proxy, so the
 * proxy's "/" → /groups would never run for it.
 */
export async function accountDestination(path: string): Promise<string> {
  const landing =
    URL.canParse(path, BASE) && new URL(path, BASE).pathname === '/'
  return landing ? landingPath() : path
}

/**
 * A same-origin path to redirect to, or the fallback. Only a path that
 * starts with one "/" passes; anything that could leave the site (a
 * scheme, "//host", "/\host") or loop back into the auth routes does not.
 */
export function safeNext(raw: string | null | undefined, fallback = '/') {
  if (typeof raw !== 'string' || raw.length > MAX_LENGTH) return fallback
  if (!raw.startsWith('/') || raw.startsWith('//') || UNSAFE.test(raw)) {
    return fallback
  }
  if (!URL.canParse(raw, BASE)) return fallback
  const url = new URL(raw, BASE)
  const out = url.pathname + url.search + url.hash
  // Check the normalized result too: dot segments can turn a safe-looking
  // input into "//host" ("/a/..//evil.example", also as %2e%2e).
  if (
    url.origin !== BASE ||
    out.startsWith('//') ||
    UNSAFE.test(out) ||
    url.pathname.startsWith('/auth/')
  ) {
    return fallback
  }
  return out
}

/** True for a prefix itself and anything below it, not "/groupsx". */
export function isProtected(
  path: string,
  prefixes: readonly string[] = PROTECTED_PREFIXES,
) {
  return prefixes.some((p) => path === p || path.startsWith(`${p}/`))
}

/**
 * Origin for redirects we build. Production uses the fixed canonical
 * origin instead of trusting the request's Host. Elsewhere (previews,
 * local) the request's origin: on Vercel that is the deployment's own
 * domain, which Vercel's edge sets from the routed host, not from a
 * client-supplied X-Forwarded-Host.
 */
export function siteOrigin(
  requested: URL,
  env: Record<string, string | undefined>,
) {
  return vercelEnvOf(env) === 'production'
    ? PRODUCTION_ORIGIN
    : requested.origin
}

/** /sign-in on `origin`, with the requested path as `next`. */
export function signInUrl(requested: URL, origin = requested.origin) {
  const url = new URL('/sign-in', origin)
  url.searchParams.set('next', requested.pathname + requested.search)
  return url
}
