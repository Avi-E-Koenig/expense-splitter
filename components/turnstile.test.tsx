import { act, render } from '@testing-library/react'
import { createRef } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { TurnstileHandle } from './turnstile'

// next/script loads nothing in jsdom: report the script as ready at once.
vi.mock('next/script', () => ({
  default: ({ onReady }: { onReady?: () => void }) => {
    queueMicrotask(() => onReady?.())
    return null
  },
}))

type Options = Record<string, unknown> & {
  callback: (t: string) => void
  'expired-callback': () => void
  'error-callback': () => void
}
let options: Options
const api = {
  render: vi.fn((_el: HTMLElement, o: Options) => {
    options = o
    return 'w1'
  }),
  reset: vi.fn(),
  remove: vi.fn(),
}

beforeEach(() => {
  vi.stubEnv('NEXT_PUBLIC_TURNSTILE_SITE_KEY', '1x00000000000000000000AA')
  window.turnstile = api
})

async function mount(onToken = vi.fn()) {
  vi.resetModules()
  const { Turnstile } = await import('./turnstile')
  const ref = createRef<TurnstileHandle>()
  const view = render(
    <Turnstile ref={ref} onToken={onToken} action="sign-up" />,
  )
  await act(async () => {})
  return { ...view, ref, onToken }
}

describe('Turnstile', () => {
  it('renders the widget with the site key and action', async () => {
    const { container } = await mount()
    expect(api.render).toHaveBeenCalledOnce()
    const [el, opts] = api.render.mock.calls[0]
    expect(container.contains(el)).toBe(true)
    expect(opts).toMatchObject({
      sitekey: '1x00000000000000000000AA',
      action: 'sign-up',
    })
  })

  it('reports a token, then null when it expires or errors', async () => {
    const { onToken } = await mount()
    act(() => options.callback('tok'))
    expect(onToken).toHaveBeenLastCalledWith('tok')
    act(() => options['expired-callback']())
    expect(onToken).toHaveBeenLastCalledWith(null)
    act(() => options.callback('tok2'))
    act(() => options['error-callback']())
    expect(onToken).toHaveBeenLastCalledWith(null)
  })

  it('reset() gets a fresh challenge and clears the used token', async () => {
    const { ref, onToken } = await mount()
    act(() => ref.current!.reset())
    expect(api.reset).toHaveBeenCalledWith('w1')
    expect(onToken).toHaveBeenLastCalledWith(null)
  })

  it('removes the widget on unmount', async () => {
    const { unmount } = await mount()
    unmount()
    expect(api.remove).toHaveBeenCalledWith('w1')
  })

  it('renders nothing without a site key', async () => {
    vi.stubEnv('NEXT_PUBLIC_TURNSTILE_SITE_KEY', '')
    const { container } = await mount()
    expect(api.render).not.toHaveBeenCalled()
    expect(container).toBeEmptyDOMElement()
  })
})
