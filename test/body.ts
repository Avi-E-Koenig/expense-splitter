/**
 * Runtime checks for the API and RPC bodies that tests read (#181).
 *
 * A test helper used to check the status and then cast the body, so a
 * malformed 200 failed later, far from the cause ("cannot read properties
 * of undefined"). A `Check<T>` is a type predicate that can also say what is
 * wrong, so `body()` fails at the boundary and names the helper plus the
 * missing or mistyped field. Problems name paths and types, never values: a
 * body can hold tokens.
 *
 * Checks cover the fields the tests read, not every column an RPC returns.
 * No dependency: a handful of combinators is enough here.
 */

export type Check<T> = ((value: unknown) => value is T) & {
  /** What is wrong with `value` at `path`, or null when it passes. */
  problem: (value: unknown, path: string) => string | null
}

export type Infer<C> = C extends Check<infer T> ? T : never

function check<T>(
  problem: (value: unknown, path: string) => string | null,
): Check<T> {
  return Object.assign(
    (value: unknown): value is T => problem(value, 'body') === null,
    { problem },
  )
}

function kind(value: unknown): string {
  if (value === null) return 'null'
  if (Array.isArray(value)) return 'array'
  return typeof value
}

function primitive<T>(want: 'string' | 'number' | 'boolean'): Check<T> {
  return check<T>((value, path) =>
    typeof value === want
      ? null
      : `${path} is ${kind(value)}, expected ${want}`,
  )
}

export const str = primitive<string>('string')
export const num = primitive<number>('number')
export const bool = primitive<boolean>('boolean')

/** A string with something in it (ids, tokens). */
export const nonEmptyStr = check<string>((value, path) =>
  value === '' ? `${path} is an empty string` : str.problem(value, path),
)

/** Any JSON value; for fields a test only passes along or compares whole. */
export const unknownValue = check<unknown>(() => null)

export function literal<const L extends readonly string[]>(
  ...allowed: L
): Check<L[number]> {
  return check<L[number]>((value, path) =>
    typeof value === 'string' && allowed.includes(value)
      ? null
      : `${path} is ${typeof value === 'string' ? 'another string' : kind(value)}, expected one of ${allowed.join(' | ')}`,
  )
}

export function nullable<T>(inner: Check<T>): Check<T | null> {
  return check<T | null>((value, path) =>
    value === null ? null : inner.problem(value, path),
  )
}

/** A key that may be absent (older rows, replays without the field). */
export function optional<T>(inner: Check<T>): Check<T | undefined> {
  return check<T | undefined>((value, path) =>
    value === undefined ? null : inner.problem(value, path),
  )
}

export function arrayOf<T>(item: Check<T>): Check<T[]> {
  return check<T[]>((value, path) => {
    if (!Array.isArray(value))
      return `${path} is ${kind(value)}, expected array`
    for (let i = 0; i < value.length; i++) {
      const p = item.problem(value[i], `${path}[${i}]`)
      if (p) return p
    }
    return null
  })
}

export function recordOf<T>(item: Check<T>): Check<Record<string, T>> {
  return check<Record<string, T>>((value, path) => {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
      return `${path} is ${kind(value)}, expected object`
    }
    for (const [k, v] of Object.entries(value)) {
      const p = item.problem(v, `${path}.${k}`)
      if (p) return p
    }
    return null
  })
}

type Fields = Record<string, Check<unknown>>

/** An object with at least these fields; extra fields are allowed. */
export function obj<F extends Fields>(
  fields: F,
): Check<{ [K in keyof F]: Infer<F[K]> }> {
  return check<{ [K in keyof F]: Infer<F[K]> }>((value, path) => {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
      return `${path} is ${kind(value)}, expected object`
    }
    const o = value as Record<string, unknown>
    for (const [k, c] of Object.entries(fields)) {
      if (!(k in o)) {
        if (c.problem(undefined, '') === null) continue
        return `${path}.${k} is missing`
      }
      const p = c.problem(o[k], `${path}.${k}`)
      if (p) return p
    }
    return null
  })
}

/** Both checks: a shared result plus the fields one call adds. */
export function both<A, B>(a: Check<A>, b: Check<B>): Check<A & B> {
  return check<A & B>(
    (value, path) => a.problem(value, path) ?? b.problem(value, path),
  )
}

/**
 * The body of a response `helper` received, checked against `shape`.
 * Throws, naming `helper`, if the status isn't `status` (with only the
 * error's string `code` and `message`, as PostgREST sends them) or if the
 * body doesn't match (only the path and type). No other part of a body is
 * ever shown: some hold tokens.
 */
export function body<T>(
  helper: string,
  res: { status: number; body: unknown },
  shape: Check<T>,
  status = 200,
): T {
  if (res.status !== status) {
    const error = errorText(res.body)
    throw new Error(
      `${helper}: HTTP ${res.status}, expected ${status}${error ? `: ${error}` : ''}`,
    )
  }
  return valid(helper, res.body, shape)
}

/**
 * A Postgres error's `code` and `message`, only when both are strings: a
 * lone `message` could be any text the body carried, so it is not shown.
 */
function errorText(value: unknown): string {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return ''
  }
  const { code, message } = value as Record<string, unknown>
  return typeof code === 'string' && typeof message === 'string'
    ? `${code} ${message}`
    : ''
}

/** `value` checked against `shape`, or an error naming `helper`. */
export function valid<T>(helper: string, value: unknown, shape: Check<T>): T {
  if (shape(value)) return value
  throw new Error(
    `${helper}: malformed response: ${shape.problem(value, 'body')}`,
  )
}

// ------------------------------------------------- shared RPC results

/** create_group: the new group and its owner member. */
export const createdGroup = obj({ group_id: str, member_id: str })

/** add_member, add_member_with_email, …: the member's id. */
export const addedMember = obj({ member_id: str })

/** save_expense: the expense's id. */
export const savedExpense = obj({ expense_id: str })

/** record_settlement: the settlement's id. */
export const recordedSettlement = obj({ settlement_id: str })

/** create_category: the category's id. */
export const createdCategory = obj({ category_id: str })

/** A GoTrue session (sign-up, token): only what test/db/api.ts reads. */
export const authSession = obj({
  access_token: nonEmptyStr,
  user: obj({ id: nonEmptyStr }),
})

/** seed_guest: one row per FM sample group. */
export const seededGroups = arrayOf(obj({ group_id: str, sample_id: str }))
