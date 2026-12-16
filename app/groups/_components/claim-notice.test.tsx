import { render, screen } from '@testing-library/react'
import { ClaimNotice } from './claim-notice'

// #19: the sidebar's "You were added to …" notice.

describe('ClaimNotice', () => {
  it('is a mounted, polite, atomic region, visually hidden while empty', () => {
    render(<ClaimNotice groups={[]} />)
    const region = screen.getByRole('status')
    expect(region).toBeEmptyDOMElement()
    expect(region).toHaveAttribute('aria-live', 'polite')
    expect(region).toHaveAttribute('aria-atomic', 'true')
    expect(region).toHaveClass('empty:sr-only')
  })

  it('names every group the claim linked', () => {
    render(<ClaimNotice groups={['Trip to Japan', 'Flat', 'Ski']} />)
    expect(screen.getByRole('status')).toHaveTextContent(
      'You were added to Trip to Japan, Flat, and Ski.',
    )
  })

  it('keeps the notice when a later render brings no new groups', () => {
    const { rerender } = render(<ClaimNotice groups={['Trip to Japan']} />)
    rerender(<ClaimNotice groups={[]} />)
    expect(screen.getByRole('status')).toHaveTextContent(
      'You were added to Trip to Japan.',
    )
  })
})
