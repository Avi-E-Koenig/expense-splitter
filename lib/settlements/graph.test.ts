// @vitest-environment node
import { graphLayout } from './graph'

const dist = (a: { x: number; y: number }, b: { x: number; y: number }) =>
  Math.hypot(a.x - b.x, a.y - b.y)

describe('graphLayout', () => {
  it.each([2, 3, 4, 8, 16, 19, 20])(
    '%i members: circles apart, every arrow forward with room for its head',
    (n) => {
      const g = graphLayout(n)
      for (let i = 0; i < n; i++) {
        const p = g.at(i)
        // Inside the box.
        expect(p.x - g.r).toBeGreaterThanOrEqual(0)
        expect(p.x + g.r).toBeLessThanOrEqual(g.size)
        for (let j = 0; j < n; j++) {
          if (i === j) continue
          const q = g.at(j)
          expect(dist(p, q)).toBeGreaterThan(2 * g.r + 2)
          const { from, to } = g.edge(i, j)
          // Same direction as a → b (never reversed)...
          const dot =
            (to.x - from.x) * (q.x - p.x) + (to.y - from.y) * (q.y - p.y)
          expect(dot).toBeGreaterThan(0)
          // ...and long enough for the arrowhead.
          expect(dist(from, to)).toBeGreaterThanOrEqual(g.arrow)
        }
      }
      expect(g.r).toBeGreaterThanOrEqual(8)
    },
  )
})
