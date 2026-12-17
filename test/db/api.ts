import { randomUUID } from 'node:crypto'
import { obj, recordOf, str, unknownValue, valid, type Check } from '../body'
import { assertLocalApiUrl } from './local-url'

/**
 * Real users against the local stack's HTTP API: GoTrue issues the session,
 * PostgREST runs each query as that user (role `authenticated`, their JWT
 * claims), so RLS, grants and RPC checks are exercised exactly as the app
 * will hit them. Plain fetch, no client library.
 *
 * The stack enforces Turnstile CAPTCHA with Cloudflare's always-pass test
 * secret, so any non-empty token passes and a missing one is rejected.
 */
const API = assertLocalApiUrl(process.env.API_URL)
const KEY = required('PUBLISHABLE_KEY')
const SERVICE_KEY = required('SERVICE_ROLE_KEY')
const CAPTCHA = { gotrue_meta_security: { captcha_token: 'test-token' } }

function required(name: string): string {
  const value = process.env[name]
  if (!value) throw new Error(`${name} is not set: run \`npm run test:db\``)
  return value
}

export type User = { id: string; token: string; anonymous: boolean }

export type ApiResult = { status: number; body: unknown }

async function call(path: string, init: RequestInit): Promise<ApiResult> {
  const res = await fetch(`${API}${path}`, {
    ...init,
    // A local API never redirects; following one could send the token
    // elsewhere.
    redirect: 'error',
    signal: AbortSignal.timeout(15_000),
  })
  const text = await res.text()
  let body: unknown = text
  try {
    body = text ? JSON.parse(text) : null
  } catch {
    // keep the text
  }
  return { status: res.status, body }
}

/** Only the status and error code: an auth response can hold tokens. */
function describe(res: ApiResult): string {
  const b = res.body as { error_code?: unknown; code?: unknown } | null
  return `HTTP ${res.status}, ${String(b?.error_code ?? b?.code ?? 'no error code')}`
}

const isSession = obj({ access_token: str, user: obj({ id: str }) })

function session(res: ApiResult, anonymous: boolean): User {
  if (res.status !== 200) throw new Error(`no session: ${describe(res)}`)
  // valid() names the field, never its value: this body holds tokens.
  const b = valid('session', res.body, isSession)
  return { id: b.user.id, token: b.access_token, anonymous }
}

/** POST /auth/v1/signup with no email: an anonymous sign-in. */
export async function signUpAnonymously(captcha = true): Promise<ApiResult> {
  return call('/auth/v1/signup', {
    method: 'POST',
    headers: { apikey: KEY, 'content-type': 'application/json' },
    body: JSON.stringify(captcha ? CAPTCHA : {}),
  })
}

export async function anonymousUser(): Promise<User> {
  return session(await signUpAnonymously(), true)
}

/**
 * A confirmed email/password user (admin API), then a real sign-in. `email`
 * defaults to a fresh address (#19's tests pass their own).
 */
export async function permanentUser(
  email = `rls-${randomUUID()}@example.test`,
): Promise<User> {
  const password = randomUUID()
  const created = await call('/auth/v1/admin/users', {
    method: 'POST',
    headers: {
      apikey: SERVICE_KEY,
      authorization: `Bearer ${SERVICE_KEY}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({ email, password, email_confirm: true }),
  })
  if (created.status !== 200) {
    throw new Error(`admin create user: ${describe(created)}`)
  }
  const res = await call('/auth/v1/token?grant_type=password', {
    method: 'POST',
    headers: { apikey: KEY, 'content-type': 'application/json' },
    body: JSON.stringify({ email, password, ...CAPTCHA }),
  })
  return session(res, false)
}

/** A PostgREST request as `user`, or with no session at all (anon). */
export async function rest(
  user: User | null,
  path: string,
  init: { method?: string; body?: unknown; prefer?: string } = {},
): Promise<ApiResult> {
  const headers: Record<string, string> = {
    apikey: KEY,
    'content-type': 'application/json',
  }
  if (user) headers.authorization = `Bearer ${user.token}`
  if (init.prefer) headers.prefer = init.prefer
  return call(`/rest/v1/${path}`, {
    method: init.method ?? 'GET',
    headers,
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  })
}

export type SeededGroup = { group_id: string; sample_id: string }

export async function seedGuest(user: User | null): Promise<ApiResult> {
  return rest(user, 'rpc/seed_guest', { method: 'POST', body: {} })
}

/**
 * Rows of a successful GET, each checked against `row` (by default, only
 * that it is an object), or a thrown error with the response.
 */
export async function rows(
  user: User | null,
  path: string,
): Promise<Record<string, unknown>[]>
export async function rows<T>(
  user: User | null,
  path: string,
  row: Check<T>,
): Promise<T[]>
export async function rows(
  user: User | null,
  path: string,
  row: Check<unknown> = recordOf(unknownValue),
): Promise<unknown[]> {
  const res = await rest(user, path)
  if (res.status !== 200 || !Array.isArray(res.body)) {
    throw new Error(`GET ${path}: ${describe(res)}`)
  }
  const list: unknown[] = res.body
  return list.map((r, i) => valid(`rows(${path})[${i}]`, r, row))
}

/**
 * A PostgREST RPC as service_role (the local stack's demo service key), the
 * way the FX refresher route calls its three RPCs (#12).
 */
export async function serviceRpc(
  name: string,
  body: Record<string, unknown>,
): Promise<ApiResult> {
  return call(`/rest/v1/rpc/${name}`, {
    method: 'POST',
    headers: {
      apikey: SERVICE_KEY,
      authorization: `Bearer ${SERVICE_KEY}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify(body),
  })
}
