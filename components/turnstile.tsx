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

export type TurnstileHandle = {
  /** Get a new challenge: a token is single-use, so call after each submit. */
  reset: () => void
}

type Props = {
  /** A token to send as `captchaToken`, or null once it is no longer valid. */
  onToken: (token: string | null) => void
  /** Shown in Cloudflare analytics, e.g. "sign-up". */
  action?: string
  ref?: Ref<TurnstileHandle>
}

/**
 * Cloudflare Turnstile CAPTCHA. Supabase Auth checks the token server-side
 * (CAPTCHA is on in production and locally): pass it as
 * `options: { captchaToken }` to signUp / signInAnonymously / etc.
 */
export function Turnstile({ onToken, action, ref }: Props) {
  // Literal read: Next inlines NEXT_PUBLIC_* values at build time.
  const siteKey = process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY
  const container = useRef<HTMLDivElement>(null)
  const widgetId = useRef<string | null>(null)
  const [ready, setReady] = useState(false)
  // Latest callback without re-rendering the widget when the parent's
  // function identity changes.
  const onTokenRef = useRef(onToken)
  useEffect(() => {
    onTokenRef.current = onToken
  })

  useEffect(() => {
    const api = window.turnstile
    if (!ready || !siteKey || !api || !container.current) return
    const id = api.render(container.current, {
      sitekey: siteKey,
      action,
      theme: 'auto',
      size: 'flexible',
      callback: (token) => onTokenRef.current(token),
      'expired-callback': () => onTokenRef.current(null),
      'timeout-callback': () => onTokenRef.current(null),
      // Turnstile retries on its own; a handler stops it throwing.
      'error-callback': () => onTokenRef.current(null),
    })
    widgetId.current = id ?? null
    return () => {
      if (id) api.remove(id)
      widgetId.current = null
    }
  }, [ready, siteKey, action])

  useImperativeHandle(
    ref,
    () => ({
      reset() {
        if (widgetId.current) window.turnstile?.reset(widgetId.current)
        onTokenRef.current(null)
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
        onReady={() => setReady(true)}
      />
      <div ref={container} />
    </>
  )
}
