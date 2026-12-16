import { render, screen } from '@testing-library/react'
import { DashboardSkeleton } from './dashboard-skeleton'

describe('DashboardSkeleton (#95)', () => {
  it('is busy, says it is loading once, and hides its shapes', () => {
    const { container } = render(<DashboardSkeleton />)
    const root = container.firstElementChild!
    expect(root).toHaveAttribute('aria-busy', 'true')
    expect(root).not.toHaveAttribute('aria-live')
    expect(screen.getByText('Loading the group…')).toHaveClass('sr-only')
    expect(container.querySelector('[aria-hidden="true"]')).not.toBeNull()
  })

  it('pulses only without reduced motion', () => {
    const { container } = render(<DashboardSkeleton />)
    const blocks = container.querySelectorAll('[class*="animate-pulse"]')
    expect(blocks.length).toBeGreaterThan(0)
    for (const block of blocks) {
      expect(block.className).not.toMatch(/(^|\s)animate-pulse/)
      expect(block).toHaveClass('motion-safe:animate-pulse')
    }
  })
})
