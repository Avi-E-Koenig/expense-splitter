import { render, waitFor } from '@testing-library/react'
import { Component, useRef, type ReactNode } from 'react'
import { mockSideColumn } from '@/test/side-column'
import { useSheetModal } from './sheet-modal'

// #180: the inert marks a modal sheet puts on the page around it, below lg.
// Every state checks the same three things: live regions are never under
// an inert ancestor, an element inert on its own stays inert, and once no
// sheet is open no sheet-owned mark is left.

function Sheet({ name }: { name: string }) {
  const ref = useRef<HTMLElement>(null)
  const modal = useSheetModal(ref, true)
  return (
    <section
      ref={ref}
      data-sheet={name}
      role="dialog"
      aria-label={name}
      aria-modal={modal || undefined}
      tabIndex={-1}
    >
      <button type="button">{name} action</button>
    </section>
  )
}

function Throw(): never {
  throw new Error('boom')
}

class Boundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false }
  static getDerivedStateFromError() {
    return { failed: true }
  }
  render() {
    return this.state.failed ? (
      <p>Something went wrong.</p>
    ) : (
      this.props.children
    )
  }
}

function Page({
  sheets = [],
  late = false,
  crash = false,
}: {
  sheets?: string[]
  /** A live region that mounts later, in a container with a control. */
  late?: boolean
  crash?: boolean
}) {
  return (
    <>
      <header>
        <a href="/home">Home</a>
      </header>
      {/* Inert for its own reasons (the covered sticky Add). */}
      <button type="button" id="own-inert" inert>
        Covered
      </button>
      <div id="notices">
        {late && (
          <p id="late-live" aria-live="polite">
            Saved
          </p>
        )}
        <button type="button" id="fix-it">
          Fix it
        </button>
      </div>
      <main>
        <Boundary>
          <div id="column">
            {sheets.map((name) => (
              <Sheet key={name} name={name} />
            ))}
            {crash && <Throw />}
          </div>
        </Boundary>
        <button type="button" id="behind">
          Behind
        </button>
        <p aria-live="polite" id="live" />
      </main>
    </>
  )
}

const inert = (id: string) =>
  Boolean(document.getElementById(id)?.closest('[inert]'))

/** The marks a sheet put there: every inert element but #own-inert. */
const sheetMarks = () =>
  [...document.querySelectorAll('[inert]')].filter(
    (el) => el.id !== 'own-inert',
  )

function expectInvariants() {
  for (const live of document.querySelectorAll('[aria-live]')) {
    expect(live.closest('[inert]'), live.outerHTML).toBeNull()
  }
  expect(document.getElementById('own-inert')).toHaveAttribute('inert')
}

beforeEach(() => {
  mockSideColumn(false)
})

afterEach(() => {
  Reflect.deleteProperty(window, 'matchMedia')
})

describe('useSheetModal below lg', () => {
  it('marks the page around the sheet and nothing in it', () => {
    const { unmount } = render(<Page sheets={['add']} />)
    expect(inert('behind')).toBe(true)
    expect(inert('fix-it')).toBe(true)
    expect(document.querySelector('header')).toHaveAttribute('inert')
    expect(inert('column')).toBe(false)
    expectInvariants()
    unmount()
    expect(sheetMarks()).toEqual([])
  })

  for (const first of ['a', 'b']) {
    it(`two owners of the same page: releasing ${first} first keeps the page inert until the other goes`, () => {
      const { rerender, unmount } = render(<Page sheets={['a', 'b']} />)
      expect(inert('behind')).toBe(true)
      expectInvariants()
      const rest = first === 'a' ? 'b' : 'a'
      rerender(<Page sheets={[rest]} />)
      expect(inert('behind')).toBe(true)
      expect(inert('fix-it')).toBe(true)
      expectInvariants()
      rerender(<Page />)
      expect(sheetMarks()).toEqual([])
      expectInvariants()
      unmount()
      expect(sheetMarks()).toEqual([])
    })
  }

  it('a live region mounted while the sheet is open is never under an inert ancestor', async () => {
    const { rerender } = render(<Page sheets={['add']} />)
    expect(document.getElementById('notices')).toHaveAttribute('inert')
    rerender(<Page sheets={['add']} late />)
    // The container is split: its control stays inert, the region doesn't.
    await waitFor(() => expect(inert('late-live')).toBe(false))
    expect(inert('fix-it')).toBe(true)
    expectInvariants()
    rerender(<Page late />)
    expect(sheetMarks()).toEqual([])
    expectInvariants()
  })

  it('an error boundary unmounting the open sheet releases the page', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const { rerender } = render(<Page sheets={['add']} />)
    expect(inert('behind')).toBe(true)
    rerender(<Page sheets={['add']} crash />)
    expect(document.querySelector('[data-sheet]')).toBeNull()
    expect(sheetMarks()).toEqual([])
    expectInvariants()
  })
})
