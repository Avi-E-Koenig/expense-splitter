// Avi writes these tests (test-first), then allocate.ts and weights.ts.
// Names follow issue #5's acceptance criteria. Inputs: ./fixtures.ts.

describe('allocate: properties (fast-check)', () => {
  it.todo('allocations sum to the total')
  it.todo('every supplied part appears in the result, zero-weight parts get 0n')
  it.todo('is deterministic, whatever the order of parts')
  it.todo('does not mutate its inputs')
  it.todo(
    'honours the tie-break: remainder, then payer (weight > 0), then order, then id',
  )
  it.todo('works for 0-, 2- and 3-decimal currencies')
  it.todo('a zero total gives every part 0n')
  it.todo(
    'respects the largest-remainder quota: each part gets floor or floor + 1 of its exact share',
  )
  it.todo('payer priority never overrides a larger remainder')
  it.todo('an excluded or zero-weight payer gets no preference')
  it.todo('amounts above Number.MAX_SAFE_INTEGER stay exact')
})

describe('allocate: FM examples', () => {
  it.todo('$24.50 split 4 ways')
  it.todo('$142.37 split 3 ways')
  it.todo('$34.99 split 5 ways')
  it.todo('¥4,850 split 4 ways')
  it.todo('$0 share for the driver (exact split)')
  it.todo('shares 2:2:1:1')
  it.todo('percentages 30/20/30/20')
})

describe('allocate: invalid input is rejected', () => {
  it.todo('negative weights')
  it.todo('zero total weight')
  it.todo('empty parts')
  it.todo('duplicate ids')
  it.todo('negative total')
  it.todo('ids that are not canonical lowercase UUIDs')
  it.todo('order that is NaN, infinite, fractional or negative')
})

describe('split types reduced to weights', () => {
  it.todo('equal: weight 1n per included member')
  it.todo('shares: whole shares only')
  it.todo('percent: "33.33" parses to 3333n basis points')
  it.todo('percent: more than 2 decimals is rejected')
  it.todo('percent: not totalling 100.00 is rejected')
  it.todo(
    'percent: the frozen grammar accepts "0.5" and rejects ".5", "5.", "005" and spaces',
  )
  it.todo('exact: amounts not summing to the total are rejected')
  it.todo('exact: a negative amount is rejected')
  it.todo('exact: a zero original amount is rejected')
  it.todo('exact: a zero converted total allocates 0n to everyone')
})
