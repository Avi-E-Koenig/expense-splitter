import { act, render } from '@testing-library/react'
import { createRef } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { TurnstileHandle } from './turnstile'

// next/script loads nothing in jsdom: report the script as ready at once.
let scriptError: (() => void) | undefined
vi.mock('next/script', () => ({
  default: ({
    onReady,
    onError,
  }: {
    onReady?: () => void
    onError?: () => void
  }) => {
    scriptError = onError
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

async function mount(onToken = vi.fn(), onError = vi.fn()) {
  vi.resetModules()
  const { Turnstile } = await import('./turnstile')
  const ref = createRef<TurnstileHandle>()
  const view = render(
    <Turnstile
      ref={ref}
      onToken={onToken}
      onError={onError}
      action="sign-up"
    />,
  )
  await act(async () => {})
  return { ...view, ref, onToken, onError }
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

  it('compact in a column narrower than 300px, flexible otherwise', async () => {
    const width = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get')
    try {
      width.mockReturnValue(288)
      await mount()
      expect(api.render.mock.calls[0][1]).toMatchObject({ size: 'compact' })
      api.render.mockClear()
      width.mockReturnValue(300)
      await mount()
      expect(api.render.mock.calls[0][1]).toMatchObject({ size: 'flexible' })
    } finally {
      width.mockRestore()
    }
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

  it('removes the widget on unmount, clears the token and ignores late callbacks', async () => {
    const { unmount, onToken } = await mount()
    act(() => options.callback('tok'))
    unmount()
    expect(api.remove).toHaveBeenCalledWith('w1')
    expect(onToken).toHaveBeenLastCalledWith(null)
    onToken.mockClear()
    options.callback('late')
    options['expired-callback']()
    expect(onToken).not.toHaveBeenCalled()
  })

  it('asks Turnstile to refresh expired tokens', async () => {
    await mount()
    expect(options['refresh-expired']).toBe('auto')
  })

  it('shows a visible error when the widget fails, cleared by a token', async () => {
    const { getByText, queryByText } = await mount()
    act(() => options['error-callback']())
    expect(getByText(/couldn’t load/)).toBeVisible()
    act(() => options.callback('tok'))
    expect(queryByText(/couldn’t load/)).toBeNull()
  })

  it('shows a visible error when the script fails to load', async () => {
    const { getByText } = await mount()
    act(() => scriptError?.())
    expect(getByText(/couldn’t load/)).toBeVisible()
  })

  it('shows a visible error when render throws', async () => {
    api.render.mockImplementationOnce(() => {
      throw new Error('bad sitekey')
    })
    const { getByText } = await mount()
    expect(getByText(/couldn’t load/)).toBeVisible()
  })

  it('tells the caller about each failure: widget, script and render', async () => {
    const widget = await mount()
    act(() => options['error-callback']())
    expect(widget.onError).toHaveBeenCalledTimes(1)
    widget.unmount()

    const script = await mount()
    act(() => scriptError?.())
    expect(script.onError).toHaveBeenCalledTimes(1)
    script.unmount()

    api.render.mockImplementationOnce(() => {
      throw new Error('bad sitekey')
    })
    const thrown = await mount()
    expect(thrown.onError).toHaveBeenCalledTimes(1)
  })

  it('renders nothing without a site key', async () => {
    vi.stubEnv('NEXT_PUBLIC_TURNSTILE_SITE_KEY', '')
    const { container } = await mount()
    expect(api.render).not.toHaveBeenCalled()
    expect(container).toBeEmptyDOMElement()
  })
})
