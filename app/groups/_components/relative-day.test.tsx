import { act, render, screen } from '@testing-library/react'
import { renderToString } from 'react-dom/server'
import { RelativeDay } from './relative-day'

const zone = process.env.TZ

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
})
afterEach(() => {
  vi.useRealTimers()
  process.env.TZ = zone
})

function shown(container: HTMLElement): string {
  // The visible label: the grid's last aria-hidden span that isn't hidden
  // and isn't the tooltip.
  const spans = [
    ...container.querySelectorAll('time > span[aria-hidden="true"]'),
  ].filter(
    (s) =>
      !s.classList.contains('invisible') && !s.hasAttribute('data-full-day'),
  )
  return spans.map((s) => s.textContent).join('|')
}

describe('RelativeDay (#88)', () => {
  it('reads Today in the viewer zone (UTC−8, after local midnight)', () => {
    process.env.TZ = 'America/Los_Angeles'
    vi.setSystemTime(new Date('2026-12-17T08:00:00Z'))
    const { container } = render(<RelativeDay day="2026-12-17" />)
    expect(shown(container)).toBe('Today')
    const time = container.querySelector('time')!
    expect(time.getAttribute('datetime')).toBe('2026-12-17')
    // Screen readers get the label and the full date.
    expect(screen.getByText('Today, Thursday, December 17, 2026')).toHaveClass(
      'sr-only',
    )
    // The short date still holds the cell's width (no layout shift).
    expect(screen.getByText('Dec 17, 2026')).toHaveClass('invisible')
  })

  it('reads Yesterday just before local midnight in UTC+14', () => {
    process.env.TZ = 'Pacific/Kiritimati'
    vi.setSystemTime(new Date('2026-12-16T09:59:59Z')) // Dec 16, 23:59:59
    const { container } = render(<RelativeDay day="2026-12-15" />)
    expect(shown(container)).toBe('Yesterday')
  })

  it('keeps the short date for older days, full date for hover/focus/SR', () => {
    vi.setSystemTime(new Date(2026, 11, 17, 12))
    const { container } = render(<RelativeDay day="2026-12-15" />)
    expect(shown(container)).toBe('Dec 15, 2026')
    expect(
      screen.getByText('Tuesday, December 15, 2026', { selector: '.sr-only' }),
    ).toBeInTheDocument()
    expect(container.querySelector('[data-full-day]')).toHaveTextContent(
      'Tuesday, December 15, 2026',
    )
  })

  it('renders the short date on the server (no "today" there)', () => {
    vi.setSystemTime(new Date(2026, 11, 17, 12))
    const html = renderToString(<RelativeDay day="2026-12-17" />)
    expect(html).not.toContain('Today')
    expect(html).toContain('Dec 17, 2026')
  })

  it('moves Today to Yesterday when the tab comes back after midnight', () => {
    vi.setSystemTime(new Date(2026, 11, 17, 23, 59))
    const { container } = render(<RelativeDay day="2026-12-17" />)
    expect(shown(container)).toBe('Today')
    vi.setSystemTime(new Date(2026, 11, 18, 0, 1))
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'))
    })
    expect(shown(container)).toBe('Yesterday')
  })

  it('Escape dismisses the shown full date; only its own date or row brings it back (1.4.13)', () => {
    const { container } = render(<RelativeDay day="2026-12-15" />)
    const time = container.querySelector('time')!
    const tip = container.querySelector<HTMLElement>('[data-full-day]')!
    // jsdom lays nothing out: put the date on screen (an off-screen one
    // isn't dismissed, since it wasn't seen).
    vi.spyOn(time, 'getBoundingClientRect').mockReturnValue(
      DOMRect.fromRect({ x: 10, y: 10, width: 80, height: 16 }),
    )
    const root = document.documentElement
    vi.spyOn(root, 'clientWidth', 'get').mockReturnValue(1024)
    vi.spyOn(root, 'clientHeight', 'get').mockReturnValue(768)
    const pointerover = (target: Element) =>
      act(() => {
        target.dispatchEvent(new Event('pointerover', { bubbles: true }))
      })
    pointerover(time)
    act(() => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    })
    expect(tip).toHaveAttribute('data-dismissed')
    // Unrelated pointer movement and focus elsewhere change nothing.
    pointerover(document.body)
    act(() => {
      document.body.dispatchEvent(new FocusEvent('focusin', { bubbles: true }))
    })
    expect(tip).toHaveAttribute('data-dismissed')
    // The pointer entering its own date does.
    pointerover(time)
    expect(tip).not.toHaveAttribute('data-dismissed')
  })

  it('rolls Today over to Yesterday at local midnight in a visible tab', () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    vi.setSystemTime(new Date(2026, 11, 17, 23, 59, 30))
    const { container } = render(<RelativeDay day="2026-12-17" />)
    expect(shown(container)).toBe('Today')
    // No visibilitychange: only the clock moves.
    act(() => {
      vi.advanceTimersByTime(60_000)
    })
    expect(shown(container)).toBe('Yesterday')
    // And again the night after (rescheduled).
    act(() => {
      vi.advanceTimersByTime(24 * 60 * 60_000)
    })
    expect(shown(container)).toBe('Dec 17, 2026')
  })

  it('follows resize and scroll only while a full date is shown, and cleans up', () => {
    const add = vi.spyOn(window, 'addEventListener')
    const remove = vi.spyOn(window, 'removeEventListener')
    const { container, unmount } = render(<RelativeDay day="2026-12-15" />)
    expect(add).not.toHaveBeenCalledWith('resize', expect.anything())
    act(() => {
      container
        .querySelector('time')!
        .dispatchEvent(new Event('pointerover', { bubbles: true }))
    })
    expect(add).toHaveBeenCalledWith('resize', expect.any(Function))
    unmount()
    expect(remove).toHaveBeenCalledWith('resize', expect.any(Function))
  })

  it('Escape skips a full date tracked while its date is out of view', () => {
    const { container } = render(<RelativeDay day="2026-12-15" />)
    const time = container.querySelector('time')!
    const tip = container.querySelector<HTMLElement>('[data-full-day]')!
    act(() => {
      time.dispatchEvent(new Event('pointerover', { bubbles: true }))
    })
    // jsdom's zero-size layout: the date counts as out of view.
    expect(tip).toHaveAttribute('data-offscreen')
    act(() => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    })
    expect(tip).not.toHaveAttribute('data-dismissed')
  })
})
