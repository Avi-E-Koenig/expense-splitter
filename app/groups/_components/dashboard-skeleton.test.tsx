import { render, screen } from '@testing-library/react'
import { DashboardSkeleton } from './dashboard-skeleton'

describe('DashboardSkeleton (#95)', () => {
  it('says it is loading in text, promises no announcement, hides its shapes', () => {
    const { container } = render(<DashboardSkeleton />)
    const root = container.firstElementChild!
    expect(root).not.toHaveAttribute('aria-busy')
    expect(root).not.toHaveAttribute('aria-live')
    expect(root).not.toHaveAttribute('role')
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
