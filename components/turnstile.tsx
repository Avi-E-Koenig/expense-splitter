'use client'

import Script from 'next/script'
import {
  type Ref,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from 'react'

// Cloudflare's own script, no wrapper library. render=explicit: we call
// turnstile.render() on our container instead of it scanning the page.
const SCRIPT =
  'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit'

type RenderOptions = {
  sitekey: string
  action?: string
  theme?: 'auto' | 'light' | 'dark'
  size?: 'normal' | 'flexible' | 'compact'
  'refresh-expired'?: 'auto' | 'manual' | 'never'
  callback: (token: string) => void
  'expired-callback': () => void
  'error-callback': () => void
  'timeout-callback'?: () => void
}
type TurnstileApi = {
  render: (el: HTMLElement, options: RenderOptions) => string | undefined
  reset: (widgetId: string) => void
  remove: (widgetId: string) => void
}
declare global {
  interface Window {
    turnstile?: TurnstileApi
  }
}

// Cloudflare's minimum width for size: 'flexible'.
const FLEXIBLE_MIN_WIDTH = 300

export type TurnstileHandle = {
  /** Get a new challenge: a token is single-use, so call after each submit. */
  reset: () => void
}

type Props = {
  /** A token to send as `captchaToken`, or null once it is no longer valid. */
  onToken: (token: string | null) => void
  /** Shown in Cloudflare analytics, e.g. "sign-up". */
  action?: string
  /** Called when the widget can't load or errors (its message shows too). */
  onError?: () => void
  ref?: Ref<TurnstileHandle>
}

type Status = 'loading' | 'ready' | 'error'

/**
 * Cloudflare Turnstile CAPTCHA. Supabase Auth checks the token server-side
 * (CAPTCHA is on in production and locally): pass it as
 * `options: { captchaToken }` to signUp / signInAnonymously / etc.
 *
 * Callers: disable submit while a request is in flight and call reset() in
 * `finally`, success or not.
 */
export function Turnstile({ onToken, action, onError, ref }: Props) {
  // Literal read: Next inlines NEXT_PUBLIC_* values at build time.
  const siteKey = process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY
  const container = useRef<HTMLDivElement>(null)
  const widgetId = useRef<string | null>(null)
  const [scriptReady, setScriptReady] = useState(false)
  const [status, setStatus] = useState<Status>('loading')
  // Latest callback without re-rendering the widget when the parent's
  // function identity changes.
  const onTokenRef = useRef(onToken)
  const onErrorRef = useRef(onError)
  useEffect(() => {
    onTokenRef.current = onToken
    onErrorRef.current = onError
  })
  // Every way the widget can fail goes through here.
  const fail = () => {
    setStatus('error')
    onErrorRef.current?.()
  }

  useEffect(() => {
    const api = window.turnstile
    if (!scriptReady || !siteKey || !api || !container.current) return
    // Callbacks from a widget we already removed (unmount, new site key or
    // action) must not report a token for the new one.
    let active = true
    const report = (token: string | null) => {
      if (active) onTokenRef.current(token)
    }
    let id: string | undefined
    try {
      id = api.render(container.current, {
        sitekey: siteKey,
        action,
        theme: 'auto',
        // Flexible fills the column but is at least 300px wide: on a narrow
        // screen (320px, or large text) that scrolls the page sideways, so
        // there the 150px compact widget instead (WCAG 1.4.10).
        size:
          container.current.clientWidth < FLEXIBLE_MIN_WIDTH
            ? 'compact'
            : 'flexible',
        // Fetch a fresh token when one expires (~5 min), reporting null
        // until it arrives.
        'refresh-expired': 'auto',
        callback: (token) => {
          if (active) setStatus('ready')
          report(token)
        },
        'expired-callback': () => report(null),
        'timeout-callback': () => report(null),
        // Turnstile retries on its own; a handler stops it throwing.
        'error-callback': () => {
          if (active) fail()
          report(null)
        },
      })
    } catch {
      // A bad site key throws synchronously. Report it after this effect,
      // like the widget's own callbacks, not as a render-time state change.
      queueMicrotask(() => {
        if (active) fail()
      })
    }
    widgetId.current = id ?? null
    return () => {
      active = false
      if (id) api.remove(id)
      widgetId.current = null
      // The widget's token dies with it.
      onTokenRef.current(null)
    }
  }, [scriptReady, siteKey, action])

  useImperativeHandle(
    ref,
    () => ({
      reset() {
        onTokenRef.current(null)
        if (widgetId.current) window.turnstile?.reset(widgetId.current)
      },
    }),
    [],
  )

  if (!siteKey) return null
  return (
    <>
      {/* onReady also fires when the script was already loaded earlier. */}
      <Script
        src={SCRIPT}
        strategy="afterInteractive"
        onReady={() => setScriptReady(true)}
        onError={fail}
      />
      <div ref={container} />
      <p aria-live="polite" className="mt-2 text-sm text-error">
        {status === 'error'
          ? 'The human check couldn’t load. Check your connection, then reload the page.'
          : ''}
      </p>
    </>
  )
}
