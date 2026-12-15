/**
 * The DB tests run only against a local Supabase stack. Anything else is
 * refused before a connection is made, so a stray DB_URL (a hosted
 * project, a pooler) can never receive test queries.
 *
 * Local means: a postgres: URL, host 127.0.0.1, localhost or ::1, and a
 * port in 54300–54999 (the local stack's 54322, and side-by-side stacks
 * with offset ports, e.g. +100), with no query string or fragment: pg's
 * connection-string parser lets query parameters (host=, port=,
 * hostaddr=…, also percent-encoded like %68ost=) override the host and
 * port read here.
 *
 * Scope: this stops accidental remote configuration (a hosted URL left in
 * DB_URL). It does not stop deliberate forwarding, e.g. an SSH tunnel or
 * port-forward on 127.0.0.1:54322 to a remote database.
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
  // Any "?" or "#": query parameters can redirect pg (see above), and the
  // local stack's URL never needs one.
  if (/[?#]/.test(raw)) {
    throw new Error(
      'DB_URL must not carry a query string or fragment; refusing to connect',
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

/**
 * The same rule for the local stack's HTTP API (GoTrue + PostgREST), which
 * the RLS tests call as real users: http: on a local host, a port in the
 * local range, and nothing after the origin. Returns the origin.
 */
export function assertLocalApiUrl(raw: string | undefined): string {
  if (!raw) {
    throw new Error(
      'API_URL is not set: run `npm run test:db`, which reads it from `supabase status`',
    )
  }
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    throw new Error('API_URL is not a URL')
  }
  const port = Number(url.port)
  if (
    url.protocol !== 'http:' ||
    !LOCAL_HOSTS.has(url.hostname) ||
    !Number.isInteger(port) ||
    port < MIN_PORT ||
    port > MAX_PORT ||
    url.username !== '' ||
    url.password !== '' ||
    !['', '/'].includes(url.pathname) ||
    url.search !== '' ||
    url.hash !== '' ||
    /[?#]/.test(raw)
  ) {
    throw new Error(
      `API_URL must be a local Supabase stack's origin (http://127.0.0.1|localhost|[::1]:${MIN_PORT}–${MAX_PORT}); refusing to call it`,
    )
  }
  return url.origin
}
