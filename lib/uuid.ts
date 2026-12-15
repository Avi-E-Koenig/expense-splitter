const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

/**
 * A canonical lowercase UUID, as Postgres prints a `uuid`. Input and
 * response hygiene for ids in URLs and RPC results; RLS stays the
 * authorization boundary.
 */
export function isUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID.test(value)
}
