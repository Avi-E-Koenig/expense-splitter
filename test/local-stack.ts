/**
 * What counts as the local Supabase stack, shared by every test helper
 * that talks to it (the DB tests' DB_URL check, the auth e2e helpers): a
 * loopback host and a port in 54300–54999 (the default stack's 543xx and
 * side-by-side stacks with offset ports, e.g. +100). A misconfigured run
 * is refused before any request, so it can never reach a hosted project.
 */
export const LOCAL_HOSTS: ReadonlySet<string> = new Set([
  '127.0.0.1',
  'localhost',
  '[::1]',
])
export const MIN_PORT = 54300
export const MAX_PORT = 54999

export function isLocalStackPort(port: string) {
  const n = Number(port)
  return Number.isInteger(n) && n >= MIN_PORT && n <= MAX_PORT
}

/**
 * An http origin on the local stack (Supabase API, Mailpit), or throws.
 * Names the variable, never echoes the value.
 */
export function assertLocalHttpOrigin(raw: string | undefined, name: string) {
  const ok =
    !!raw &&
    URL.canParse(raw) &&
    (() => {
      const url = new URL(raw)
      return (
        url.protocol === 'http:' &&
        LOCAL_HOSTS.has(url.hostname) &&
        isLocalStackPort(url.port) &&
        !url.username &&
        !url.password &&
        url.pathname === '/' &&
        !raw.includes('?') &&
        !raw.includes('#')
      )
    })()
  if (!ok) {
    throw new Error(
      `${name} must be a local stack origin (http, loopback host, port ${MIN_PORT}–${MAX_PORT}); refusing to send requests`,
    )
  }
  return new URL(raw!).origin
}
