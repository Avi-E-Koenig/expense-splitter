/**
 * Geometry for the hand-rolled SVG charts: a linear scale, "nice" axis ticks
 * and a donut arc path. Spec #1 names d3-scale/d3-shape; this is the small
 * subset the charts use, kept in-house so the app takes no new dependency.
 *
 * Numbers here are pixel geometry only. Money stays bigint everywhere it is
 * summed or shown (shape.ts); a chart converts a total to a number just to
 * place a mark.
 */

export type Scale = (value: number) => number

/** Maps [d0, d1] linearly onto [r0, r1]. A zero-width domain maps to r0. */
export function linearScale(
  [d0, d1]: readonly [number, number],
  [r0, r1]: readonly [number, number],
): Scale {
  const k = (r1 - r0) / (d1 - d0)
  // A zero (or subnormal) span makes k infinite: the domain is one value.
  if (!Number.isFinite(k)) return () => r0
  return (value) => r0 + (value - d0) * k
}

/** The 1, 2 or 5 × 10ⁿ step nearest to `raw` (raw > 0). */
function niceStep(raw: number): number {
  const power = 10 ** Math.floor(Math.log10(raw))
  const m = raw / power
  const nice = m < 1.5 ? 1 : m < 3 ? 2 : m < 7 ? 5 : 10
  return nice * power
}

/**
 * Evenly spaced ticks on a 1/2/5 × 10ⁿ step, about `count` of them, from at
 * or below `min` to at or above `max` (min <= max). Always at least two, so
 * an all-zero or single-value series still gets an axis: [0, 0] → [0, 1].
 *
 * Inputs are money amounts in major units, so at most 3 decimals (the
 * largest ISO 4217 exponent); ticks are rounded to the step's precision.
 */
export function niceTicks(
  min: number,
  max: number,
  count = 5,
  /** The smallest step allowed (a power of ten): one minor unit for money. */
  minStep = 0,
): number[] {
  const magnitude = Math.max(Math.abs(min), Math.abs(max))
  // Below this the range is float noise: treat it as one value, or the step
  // underflows to 0 and the loop never ends.
  if (max - min <= 1e-9 * Math.max(1, magnitude)) {
    if (magnitude < 1e-9) {
      const lo = Math.floor(min)
      const hi = Math.ceil(max)
      return [lo, hi > lo ? hi : lo + 1]
    }
    const pad = magnitude / 2
    return niceTicks(min - pad, max + pad, count, minStep)
  }
  const step = Math.max(minStep, niceStep((max - min) / Math.max(1, count)))
  const first = Math.floor(min / step)
  const last = Math.ceil(max / step)
  const digits = Math.max(0, -Math.floor(Math.log10(step)))
  const ticks: number[] = []
  // Multiply rather than accumulate, so float error never drifts a tick.
  for (let i = first; i <= last; i++) {
    // Rounding to the step's own precision turns 0.30000000000000004 into 0.3.
    const value = i * step
    ticks.push(digits <= 15 ? Number(value.toFixed(digits)) : value)
  }
  return ticks
}

const point = (cx: number, cy: number, r: number, angle: number) =>
  // 0 rad = 12 o'clock, clockwise, like a clock face.
  // Full float precision: rounding to pixels would make the two ends of a
  // near-full slice (999,999 : 1) the same point, and SVG then drops the arc.
  `${cx + r * Math.sin(angle)} ${cy - r * Math.cos(angle)}`

/**
 * The SVG path of a donut slice from angle a0 to a1 (radians, clockwise from
 * 12 o'clock). '' for an empty slice. A full turn is drawn as two halves:
 * one SVG arc command can't start and end on the same point.
 */
export function arcPath(
  cx: number,
  cy: number,
  outer: number,
  inner: number,
  a0: number,
  a1: number,
): string {
  const sweep = a1 - a0
  if (!(sweep > 0)) return ''
  if (sweep >= 2 * Math.PI - 1e-9) {
    const mid = a0 + Math.PI
    return [
      `M ${point(cx, cy, outer, a0)}`,
      `A ${outer} ${outer} 0 1 1 ${point(cx, cy, outer, mid)}`,
      `A ${outer} ${outer} 0 1 1 ${point(cx, cy, outer, a0)}`,
      `M ${point(cx, cy, inner, a0)}`,
      `A ${inner} ${inner} 0 1 0 ${point(cx, cy, inner, mid)}`,
      `A ${inner} ${inner} 0 1 0 ${point(cx, cy, inner, a0)}`,
      'Z',
    ].join(' ')
  }
  const large = sweep > Math.PI ? 1 : 0
  return [
    `M ${point(cx, cy, outer, a0)}`,
    `A ${outer} ${outer} 0 ${large} 1 ${point(cx, cy, outer, a1)}`,
    `L ${point(cx, cy, inner, a1)}`,
    `A ${inner} ${inner} 0 ${large} 0 ${point(cx, cy, inner, a0)}`,
    'Z',
  ].join(' ')
}

export interface SliceAngles {
  start: number
  end: number
  mid: number
}

/**
 * Donut slice angles, clockwise from 12 o'clock, from the slices' exact
 * totals. Each boundary is the running total's share of the whole, so
 * slices are contiguous, the last one ends at exactly a full turn, and a
 * tiny slice next to a huge one keeps its own non-zero sweep. All zero:
 * every slice is empty.
 */
export function sliceAngles(totals: readonly bigint[]): SliceAngles[] {
  const whole = totals.reduce((a, t) => a + t, 0n)
  const turn = (part: bigint) =>
    whole === 0n ? 0 : (2 * Math.PI * Number(part)) / Number(whole)
  let running = 0n
  let previous = 0
  return totals.map((total) => {
    // Each slice starts where the last ended, and an empty one stays empty.
    const start = previous
    running += total
    const end =
      total === 0n
        ? start
        : running === whole
          ? 2 * Math.PI
          : Math.max(start, turn(running))
    previous = end
    return { start, end, mid: (start + end) / 2 }
  })
}
