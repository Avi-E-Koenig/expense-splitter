// @vitest-environment node
// Scale, tick and arc geometry for the hand-rolled SVG charts (#15).
import fc from 'fast-check'
import { arcPath, linearScale, niceTicks, sliceAngles } from './scale'

const finite = fc.double({
  min: -1e12,
  max: 1e12,
  noNaN: true,
  noDefaultInfinity: true,
})
const unit = fc.double({ min: 0, max: 1, noNaN: true })
const count = fc.integer({ min: 1, max: 12 })
// Money in major units: whole minor units of a 0-, 2- or 3-decimal currency.
const money = fc
  .tuple(fc.integer({ min: -1e12, max: 1e12 }), fc.constantFrom(1, 100, 1000))
  .map(([minor, per]) => minor / per)

describe('niceTicks', () => {
  it('is strictly increasing, finite and covers the domain', () => {
    fc.assert(
      fc.property(money, money, count, (a, b, n) => {
        const [lo, hi] = a <= b ? [a, b] : [b, a]
        const ticks = niceTicks(lo, hi, n)
        expect(ticks.length).toBeGreaterThanOrEqual(2)
        for (const t of ticks) expect(Number.isFinite(t)).toBe(true)
        for (let i = 1; i < ticks.length; i++) {
          expect(ticks[i]).toBeGreaterThan(ticks[i - 1])
        }
        expect(ticks[0]).toBeLessThanOrEqual(lo)
        expect(ticks.at(-1)).toBeGreaterThanOrEqual(hi)
      }),
    )
  })

  it('steps evenly on 1, 2 or 5 times a power of ten', () => {
    fc.assert(
      fc.property(money, money, count, (a, b, n) => {
        const ticks = niceTicks(Math.min(a, b), Math.max(a, b), n)
        const step = ticks[1] - ticks[0]
        const mantissa = step / 10 ** Math.floor(Math.log10(step))
        expect([1, 2, 5, 10].some((m) => Math.abs(mantissa - m) < 1e-6)).toBe(
          true,
        )
      }),
    )
  })

  it('keeps the tick count near the request', () => {
    fc.assert(
      fc.property(money, money, count, (a, b, n) => {
        const ticks = niceTicks(Math.min(a, b), Math.max(a, b), n)
        expect(ticks.length).toBeLessThanOrEqual(2 * n + 3)
      }),
    )
  })

  it('gives a usable axis for all-zero and single-value data', () => {
    expect(niceTicks(0, 0, 5)).toEqual([0, 1])
    const single = niceTicks(42, 42, 5)
    expect(single[0]).toBeLessThanOrEqual(42)
    expect(single.at(-1)).toBeGreaterThan(42)
  })

  it('never steps finer than minStep', () => {
    fc.assert(
      fc.property(money, money, count, (a, b, n) => {
        const ticks = niceTicks(Math.min(a, b), Math.max(a, b), n, 0.01)
        expect(ticks[1] - ticks[0]).toBeGreaterThanOrEqual(0.01 - 1e-12)
      }),
    )
    expect(niceTicks(0, 0.01, 4, 0.01)).toEqual([0, 0.01])
  })

  it('starts money axes at zero', () => {
    expect(niceTicks(0, 1234, 4)).toEqual([0, 500, 1000, 1500])
  })
})

describe('linearScale', () => {
  it('maps the domain ends to the range ends and is monotonic', () => {
    fc.assert(
      fc.property(finite, finite, unit, unit, (d0, d1, s, t) => {
        fc.pre(d0 < d1)
        // Points inside the domain: a chart never plots outside its axis.
        const x = d0 + s * (d1 - d0)
        const y = d0 + t * (d1 - d0)
        const scale = linearScale([d0, d1], [0, 300])
        for (const v of [d0, d1, x, y]) {
          expect(Number.isFinite(scale(v))).toBe(true)
        }
        if (d1 - d0 > 1e-6) {
          expect(scale(d0)).toBeCloseTo(0, 3)
          expect(scale(d1)).toBeCloseTo(300, 3)
        }
        if (x <= y) expect(scale(x)).toBeLessThanOrEqual(scale(y) + 1e-9)
      }),
    )
  })

  it('never returns NaN for a degenerate domain', () => {
    fc.assert(
      fc.property(finite, finite, (d, x) => {
        const scale = linearScale([d, d], [200, 0])
        expect(Number.isFinite(scale(x))).toBe(true)
        expect(scale(d)).toBe(200)
      }),
    )
  })
})

describe('arcPath', () => {
  const angle = fc.double({ min: 0, max: 2 * Math.PI, noNaN: true })

  it('is always a closed path with finite coordinates', () => {
    fc.assert(
      fc.property(angle, angle, (a, b) => {
        const [a0, a1] = a <= b ? [a, b] : [b, a]
        const d = arcPath(50, 50, 40, 25, a0, a1)
        expect(d).not.toMatch(/NaN|Infinity/)
        if (d) expect(d.endsWith('Z')).toBe(true)
      }),
    )
  })

  it('draws a full ring for one category instead of a zero-length arc', () => {
    const d = arcPath(50, 50, 40, 25, 0, 2 * Math.PI)
    // Two half arcs outside, two inside: SVG can't draw a 360° arc in one.
    expect(d.match(/A/g)).toHaveLength(4)
  })

  it('draws nothing for an empty slice', () => {
    expect(arcPath(50, 50, 40, 25, 1, 1)).toBe('')
  })
})

describe('sliceAngles', () => {
  it('runs contiguously and closes the ring exactly', () => {
    const angles = sliceAngles([10n, 20n, 30n, 39n])
    for (let i = 1; i < angles.length; i++) {
      expect(angles[i].start).toBe(angles[i - 1].end)
    }
    expect(angles[0].start).toBe(0)
    expect(angles.at(-1)!.end).toBe(2 * Math.PI)
  })

  it('leaves an all-zero breakdown empty', () => {
    expect(sliceAngles([0n, 0n]).map((a) => a.end)).toEqual([0, 0])
  })

  it('keeps a tiny slice next to a huge one, and both draw', () => {
    for (const totals of [
      [999_999n, 1n],
      [1n, 999_999n],
      [10n ** 15n, 1n, 1n],
    ]) {
      const angles = sliceAngles(totals)
      for (const { start, end } of angles) {
        expect(end).toBeGreaterThan(start)
        const d = arcPath(110, 110, 100, 64, start, end)
        expect(d).not.toBe('')
        expect(d).not.toMatch(/NaN|Infinity/)
      }
    }
  })

  it('gives skewed splits their exact share of the turn', () => {
    fc.assert(
      fc.property(
        fc.array(fc.bigInt({ min: 0n, max: 10n ** 15n }), {
          minLength: 1,
          maxLength: 9,
        }),
        (totals) => {
          const whole = totals.reduce((a, t) => a + t, 0n)
          const angles = sliceAngles(totals)
          totals.forEach((t, i) => {
            const sweep = angles[i].end - angles[i].start
            if (t === 0n) expect(sweep).toBe(0)
            else expect(sweep).toBeGreaterThan(0)
            if (whole > 0n) {
              expect(sweep / (2 * Math.PI)).toBeCloseTo(
                Number(t) / Number(whole),
                9,
              )
            }
          })
        },
      ),
    )
  })
})

describe('arcPath on a near-full slice', () => {
  it('starts and ends the outer arc on different points', () => {
    const [big] = sliceAngles([999_999n, 1n])
    const d = arcPath(110, 110, 100, 64, big.start, big.end)
    const start = d.match(/^M (\S+ \S+)/)![1]
    const arcEnd = d.match(/A [^A]*? (\S+ \S+) L/)![1]
    expect(arcEnd).not.toBe(start)
  })
})
