import { fetchAll, PAGE_SIZE, type Page } from './paginate'

// A fake table of `n` rows behind a server that returns at most `cap`.
function table(n: number, cap = PAGE_SIZE) {
  const rows = Array.from({ length: n }, (_, i) => i)
  const calls: [number, number][] = []
  const page = async (from: number, to: number): Promise<Page<number>> => {
    calls.push([from, to])
    const end = Math.min(to + 1, from + cap)
    return { data: rows.slice(from, end), error: null, count: n }
  }
  return { rows, calls, page }
}

it('returns every row across pages', async () => {
  const t = table(2500)
  expect(await fetchAll(t.page, 'rows')).toEqual(t.rows)
  expect(t.calls).toEqual([
    [0, 999],
    [1000, 1999],
    [2000, 2999],
  ])
})

it('makes one request for a small or empty table', async () => {
  const empty = table(0)
  expect(await fetchAll(empty.page, 'rows')).toEqual([])
  expect(empty.calls).toHaveLength(1)
})

it('still gets everything when the server caps pages lower', async () => {
  const t = table(1200, 500)
  expect(await fetchAll(t.page, 'rows')).toEqual(t.rows)
  expect(t.calls.map(([from]) => from)).toEqual([0, 500, 1000])
})

it('fails if the count changes between pages', async () => {
  let n = 1500
  const page = async (from: number): Promise<Page<number>> => {
    const res = {
      data: Array(Math.min(1000, n - from)).fill(0),
      error: null,
      count: n,
    }
    n++
    return res
  }
  await expect(fetchAll(page, 'splits')).rejects.toThrow(
    'splits changed while loading',
  )
})

it('fails on an empty page before the count is reached', async () => {
  const page = async (): Promise<Page<number>> => ({
    data: [],
    error: null,
    count: 5,
  })
  await expect(fetchAll(page, 'splits')).rejects.toThrow(
    'Could not load all splits',
  )
})

it('fails on an error or a missing count', async () => {
  await expect(
    fetchAll(
      async () => ({ data: null, error: new Error('x'), count: null }),
      'splits',
    ),
  ).rejects.toThrow('Could not load splits')
  await expect(
    fetchAll(async () => ({ data: [], error: null, count: null }), 'splits'),
  ).rejects.toThrow('Could not load splits')
})
