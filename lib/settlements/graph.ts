/**
 * Geometry of the "who pays whom" pictures (#26): members on a circle,
 * an arrow per debt. Everything scales with the closest two nodes, so a
 * full group (20 members) keeps its circles apart and every arrow
 * pointing the right way, with room for its head.
 */

export interface Point {
  x: number
  y: number
}

export interface GraphLayout {
  /** The square viewBox's side. */
  size: number
  /** Node circle radius. */
  r: number
  /** Arrowhead length, in viewBox units. */
  arrow: number
  /** Label font size. */
  font: number
  at: (index: number) => Point
  /** An arrow from node a to node b, stopping short of both circles. */
  edge: (a: number, b: number) => { from: Point; to: Point }
}

const MARGIN = 20

export function graphLayout(n: number): GraphLayout {
  // A larger circle for more members, so nodes stay readable.
  const R = Math.max(70, 6 * n)
  const size = 2 * (R + MARGIN)
  const c = size / 2
  // The closest pair: neighbours on the circle.
  const spacing = n > 1 ? 2 * R * Math.sin(Math.PI / n) : Infinity
  const r = Math.min(12, 0.3 * spacing)
  const arrow = Math.min(9, 0.2 * spacing)
  const font = Math.min(10, 0.9 * r)
  const at = (i: number): Point => {
    const a = (2 * Math.PI * i) / n - Math.PI / 2
    return { x: c + R * Math.cos(a), y: c + R * Math.sin(a) }
  }
  const gap = r + 1
  return {
    size,
    r,
    arrow,
    font,
    at,
    edge: (i, j) => {
      const a = at(i)
      const b = at(j)
      const dx = b.x - a.x
      const dy = b.y - a.y
      const len = Math.hypot(dx, dy) || 1
      const k = gap / len
      return {
        from: { x: a.x + dx * k, y: a.y + dy * k },
        to: { x: b.x - dx * k, y: b.y - dy * k },
      }
    },
  }
}
