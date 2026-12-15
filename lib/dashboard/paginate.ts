/**
 * Every row of a PostgREST query, page by page. PostgREST caps a response
 * at max_rows (1,000 in supabase/config.jsonc) without saying so, and a
 * group can hold far more rows than that (1,000 expenses × 20 members of
 * splits), so a single request would silently drop data.
 *
 * - The caller orders by a unique key, so pages neither overlap nor skip.
 * - Each page asks for an exact count. The next page starts after the
 *   rows actually received, so a server cap below PAGE_SIZE still works.
 * - The total must match the count, and the count must not change between
 *   pages. Anything else (a concurrent write, an empty page before the
 *   end) is an error, never a shorter list.
 */
export const PAGE_SIZE = 1000

export interface Page<T> {
  data: T[] | null
  error: unknown
  count: number | null
}

export async function fetchAll<T>(
  page: (from: number, to: number) => PromiseLike<Page<T>>,
  what: string,
): Promise<T[]> {
  const rows: T[] = []
  let total: number | null = null
  do {
    const res = await page(rows.length, rows.length + PAGE_SIZE - 1)
    if (res.error || !res.data || res.count === null) {
      throw new Error(`Could not load ${what}`)
    }
    if (total !== null && res.count !== total) {
      throw new Error(`${what} changed while loading`)
    }
    total = res.count
    if (res.data.length === 0 && rows.length < total) {
      throw new Error(`Could not load all ${what}`)
    }
    rows.push(...res.data)
  } while (rows.length < total)
  if (rows.length !== total) throw new Error(`${what} changed while loading`)
  return rows
}
