/**
 * The DB tests run only against a local Supabase stack. Anything else is
 * refused before a connection is made, so a stray DB_URL (a hosted
 * project, a pooler) can never receive test queries.
 *
 * Local means: a postgres: URL, host 127.0.0.1, localhost or ::1, and a
 * port in 54300–54999 (the local stack's 54322, and side-by-side stacks
 * with offset ports, e.g. +100).
 */
const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]'])
const MIN_PORT = 54300
const MAX_PORT = 54999

export function assertLocalDbUrl(raw: string | undefined): string {
  if (!raw) {
    throw new Error(
      'DB_URL is not set: run `npm run test:db`, which reads it from `supabase status`',
    )
  }
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    throw new Error('DB_URL is not a URL')
  }
  // Never echo the URL: it may hold a password.
  const port = Number(url.port)
  if (
    !['postgres:', 'postgresql:'].includes(url.protocol) ||
    !LOCAL_HOSTS.has(url.hostname) ||
    !Number.isInteger(port) ||
    port < MIN_PORT ||
    port > MAX_PORT
  ) {
    throw new Error(
      `DB_URL must point at a local Supabase stack (127.0.0.1/localhost/::1, port ${MIN_PORT}–${MAX_PORT}); refusing to connect`,
    )
  }
  return raw
}
