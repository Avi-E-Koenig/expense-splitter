import { chunk } from './read'

describe('chunk', () => {
  it('splits into runs of at most size, in order', () => {
    expect(chunk([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]])
    expect(chunk([1, 2], 100)).toEqual([[1, 2]])
  })

  it('makes no runs for nothing (so no request)', () => {
    expect(chunk([], 100)).toEqual([])
  })

  it('refuses a size that would never finish', () => {
    expect(() => chunk([1], 0)).toThrow()
    expect(() => chunk([1], 1.5)).toThrow()
  })
})
