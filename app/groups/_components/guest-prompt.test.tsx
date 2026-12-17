import { act, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { GUEST_PROMPT, noteLedgerChange, nudgeKey } from '@/lib/guest/nudge'
import {
  GuestChangeCounter,
  GuestNudge,
  GuestSidebarNote,
} from './guest-prompt'

const ME = '00000000-0000-4000-8000-000000000001'
let seq = 0
/** A confirmed write of a new request. */
const change = () =>
  noteLedgerChange(
    ME,
    `00000000-0000-4000-8000-${String(++seq).padStart(12, '0')}`,
  )

beforeEach(() => localStorage.clear())

function Page() {
  return (
    <main>
      <h1>Trip to Japan</h1>
      <button type="button">Add expense</button>
      <GuestChangeCounter userId={ME} />
      <GuestNudge userId={ME} />
    </main>
  )
}

const live = (container: HTMLElement) =>
  container.querySelector('[aria-live="polite"]')!
const nudge = () =>
  screen.queryByRole('region', { name: 'Save your guest account' })

describe('GuestSidebarNote', () => {
  it("says Avi's wording and links to the upgrade flow", () => {
    render(<GuestSidebarNote />)
    expect(screen.getByText(GUEST_PROMPT)).toBeInTheDocument()
    expect(
      screen.getByRole('link', { name: 'Save your demo' }),
    ).toHaveAttribute('href', '/sign-up')
  })
})

describe('GuestNudge', () => {
  it('appears on the third change, announced politely, without taking focus', () => {
    const { container } = render(<Page />)
    const add = screen.getByRole('button', { name: 'Add expense' })
    add.focus()
    // Mounted empty from the start, so the later text is announced.
    expect(live(container)).toHaveTextContent('')
    act(() => change())
    act(() => change())
    expect(nudge()).toBeNull()
    act(() => change())
    expect(nudge()).toHaveTextContent(GUEST_PROMPT)
    expect(
      screen.getAllByRole('link', { name: 'Save your demo' })[0],
    ).toHaveAttribute('href', '/sign-up')
    expect(live(container)).toHaveTextContent(GUEST_PROMPT)
    expect(add).toHaveFocus()
  })

  it('already due at load: shown, not announced', () => {
    localStorage.setItem(nudgeKey(ME), '{"changes":3,"dismissed":false}')
    const { container } = render(<Page />)
    expect(nudge()).not.toBeNull()
    expect(live(container)).toHaveTextContent('')
  })

  it('dismissed: gone for good, focus on the page heading', async () => {
    localStorage.setItem(nudgeKey(ME), '{"changes":3,"dismissed":false}')
    const { unmount } = render(<Page />)
    await userEvent.click(
      screen.getByRole('button', {
        name: 'Dismiss the reminder to save your demo',
      }),
    )
    expect(nudge()).toBeNull()
    expect(screen.getByRole('heading', { name: 'Trip to Japan' })).toHaveFocus()
    expect(JSON.parse(localStorage.getItem(nudgeKey(ME))!)).toMatchObject({
      changes: 3,
      dismissed: true,
    })
    unmount()
    render(<Page />)
    act(() => change())
    expect(nudge()).toBeNull()
  })

  it('a dismissal in another tab hides it here too', () => {
    localStorage.setItem(nudgeKey(ME), '{"changes":3,"dismissed":false}')
    render(<Page />)
    act(() => {
      localStorage.setItem(nudgeKey(ME), '{"changes":3,"dismissed":true}')
      window.dispatchEvent(new StorageEvent('storage', { key: nudgeKey(ME) }))
    })
    expect(nudge()).toBeNull()
  })

  it('one request confirmed twice counts once (#145 review)', () => {
    render(<Page />)
    const id = '00000000-0000-4000-8000-0000000000aa'
    act(() => noteLedgerChange(ME, id))
    act(() => noteLedgerChange(ME, id))
    act(() => change())
    expect(nudge()).toBeNull()
    act(() => change())
    expect(nudge()).not.toBeNull()
  })

  // GPT review on #145: Safari doesn't focus a button on mouse click, so
  // a local dismissal can't count on focus being in the banner.
  it('dismissed by a click that never focused the button: focus goes to the heading', () => {
    localStorage.setItem(nudgeKey(ME), '{"changes":3,"dismissed":false}')
    render(<Page />)
    const add = screen.getByRole('button', { name: 'Add expense' })
    add.focus()
    const dismiss = screen.getByRole('button', {
      name: 'Dismiss the reminder to save your demo',
    })
    act(() => {
      dismiss.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    expect(nudge()).toBeNull()
    expect(screen.getByRole('heading', { name: 'Trip to Japan' })).toHaveFocus()
  })

  const dismissElsewhere = () =>
    act(() => {
      localStorage.setItem(nudgeKey(ME), '{"changes":3,"dismissed":true}')
      window.dispatchEvent(new StorageEvent('storage', { key: nudgeKey(ME) }))
    })

  it('dismissed in another tab while focus is in it: focus goes to the heading', () => {
    localStorage.setItem(nudgeKey(ME), '{"changes":3,"dismissed":false}')
    render(<Page />)
    screen
      .getByRole('button', { name: 'Dismiss the reminder to save your demo' })
      .focus()
    dismissElsewhere()
    expect(nudge()).toBeNull()
    expect(screen.getByRole('heading', { name: 'Trip to Japan' })).toHaveFocus()
  })

  it('dismissed in another tab while focus is elsewhere: focus stays', () => {
    localStorage.setItem(nudgeKey(ME), '{"changes":3,"dismissed":false}')
    render(<Page />)
    const add = screen.getByRole('button', { name: 'Add expense' })
    add.focus()
    dismissElsewhere()
    expect(nudge()).toBeNull()
    expect(add).toHaveFocus()
  })

  it("an account's writes are not counted (no counter mounted)", () => {
    render(<GuestNudge userId={ME} />)
    for (let i = 0; i < 3; i++) act(() => change())
    expect(nudge()).toBeNull()
    expect(localStorage.getItem(nudgeKey(ME))).toBeNull()
  })
})
