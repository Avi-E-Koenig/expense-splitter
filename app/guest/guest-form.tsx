'use client'

import Link from 'next/link'
import {
  useActionState,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react'
import { Turnstile, type TurnstileHandle } from '@/components/turnstile'
import { startGuestDemo } from './actions'
import { signInGuestInBrowser } from './browser-sign-in'
import {
  DEMO_MARKER,
  GUEST_ERRORS,
  INITIAL_STATE,
  type GuestMode,
  type GuestState,
} from './state'

const PRIMARY =
  'inline-flex min-h-11 items-center rounded-md bg-accent px-5 font-semibold text-white hover:bg-accent-hover disabled:cursor-not-allowed disabled:opacity-60 dark:text-bg-primary'
const SECONDARY =
  'inline-flex min-h-11 items-center rounded-md border border-border px-5 font-semibold hover:bg-bg-tertiary disabled:cursor-not-allowed disabled:opacity-60'

// sessionStorage can throw (storage disabled); the marker is best effort.
function markDemo() {
  try {
    sessionStorage.setItem(DEMO_MARKER, '1')
  } catch {}
}
function hasMarker() {
  try {
    return sessionStorage.getItem(DEMO_MARKER) === '1'
  } catch {
    return false
  }
}
const noSubscribe = () => () => {}

/** The button while an automatic start waits for its first token. */
const WAITING = 'Starting your demo…'

/** The user and session the page showed (NOBODY for both when none). */
export type Seen = { user: string; session: string }

type FormProps = {
  mode: GuestMode
  label: string
  seen: Seen
  primary?: boolean
  /** Shown under the button and tied to it with aria-describedby. */
  note?: string
  /**
   * Submit by itself once, as soon as Turnstile issues the first token
   * (the landing's "Try as guest" is the click). Any later attempt, after
   * a failure or an expired token, needs the button.
   */
  autoStart?: boolean
}

/**
 * One button that starts (or retries) the demo. For a new guest the
 * browser signs in first, with a Turnstile token (single-use: reset after
 * every attempt), and hands the tokens to the server action. A `seed`
 * retry uses the guest's own session: no CAPTCHA, no new sign-in.
 */
export function GuestForm({
  mode,
  label,
  seen,
  primary = true,
  note,
  autoStart = false,
}: FormProps) {
  const needsCaptcha = mode !== 'seed'
  const [token, setToken] = useState<string | null>(null)
  // The check couldn't load or errored: nothing is starting by itself.
  const [checkFailed, setCheckFailed] = useState(false)
  const turnstile = useRef<TurnstileHandle>(null)
  const form = useRef<HTMLFormElement>(null)
  const error = useRef<HTMLParagraphElement>(null)
  // Set once and never cleared: one automatic attempt per page, so a
  // failure can't loop through the next token.
  const autoTried = useRef(false)
  // A second submit while one runs would sign in a second guest. Set in
  // onSubmit, before React queues the action: useActionState runs queued
  // submits one after another, so a check inside the action would let a
  // duplicate run after this one ends, with the spent token it captured.
  const inFlight = useRef(false)
  const [state, formAction, pending] = useActionState(
    async (prev: GuestState, data: FormData): Promise<GuestState> => {
      try {
        if (needsCaptcha) {
          const captcha = data.get('captcha_token')
          data.delete('captcha_token')
          if (typeof captcha !== 'string' || !captcha) {
            return { error: 'captcha' }
          }
          const signedIn = await signInGuestInBrowser(captcha)
          if ('error' in signedIn) return signedIn
          data.set('access_token', signedIn.accessToken)
          data.set('refresh_token', signedIn.refreshToken)
        }
        // Set before the request: a success redirects, and nothing after
        // the action runs on this page.
        markDemo()
        return await startGuestDemo(prev, data)
      } finally {
        inFlight.current = false
        if (needsCaptcha) turnstile.current?.reset()
      }
    },
    INITIAL_STATE,
  )
  const noteId = `guest-${mode}-note`
  // Before the first token: the demo will start by itself, so say so.
  // Back to the label once a token arrives or an attempt answered.
  const waiting =
    autoStart &&
    needsCaptcha &&
    !checkFailed &&
    !token &&
    !pending &&
    state === INITIAL_STATE
  // Client only, so the live region is mounted empty and the text is
  // announced when it arrives (text present at load isn't).
  const hydrated = useSyncExternalStore(
    noSubscribe,
    () => true,
    () => false,
  )

  useEffect(() => {
    if (!autoStart || !needsCaptcha || !token || autoTried.current) return
    autoTried.current = true
    // Committed by now: the hidden field already holds this token. Goes
    // through formAction like a click, so the in-flight guard applies.
    form.current?.requestSubmit()
  }, [autoStart, needsCaptcha, token])

  // A refusal takes focus, so it's heard even when no click started it.
  // Keyed to each answer (a new object), not to the message text.
  useEffect(() => {
    if (state.error) error.current?.focus()
  }, [state])

  return (
    <form
      ref={form}
      action={formAction}
      onSubmit={(event) => {
        if (inFlight.current) {
          // React skips a form action whose submit event was prevented.
          event.preventDefault()
          return
        }
        inFlight.current = true
      }}
      className="mt-6"
    >
      <input type="hidden" name="mode" value={mode} />
      <input type="hidden" name="seen_user" value={seen.user} />
      <input type="hidden" name="seen_session" value={seen.session} />
      {needsCaptcha && (
        <>
          <input type="hidden" name="captcha_token" value={token ?? ''} />
          <Turnstile
            ref={turnstile}
            onToken={(t) => {
              setToken(t)
              // A token after an error: the widget recovered.
              if (t) setCheckFailed(false)
            }}
            onError={() => setCheckFailed(true)}
            action="guest"
          />
        </>
      )}
      <button
        type="submit"
        disabled={pending || (needsCaptcha && !token)}
        aria-describedby={note ? noteId : undefined}
        className={`mt-4 ${primary ? PRIMARY : SECONDARY}`}
      >
        {pending ? 'Starting…' : waiting ? WAITING : label}
      </button>
      <p aria-live="polite" aria-atomic="true" className="sr-only">
        {hydrated && waiting ? WAITING : ''}
      </p>
      {note && (
        <p id={noteId} className="mt-2 text-sm text-text-secondary">
          {note}
        </p>
      )}
      <p
        ref={error}
        tabIndex={-1}
        aria-live="polite"
        aria-atomic="true"
        className="mt-2 text-error"
      >
        {state.error ? GUEST_ERRORS[state.error] : ''}
      </p>
    </form>
  )
}

const FRESH_NOTE =
  'Your current demo stays on our servers, but you’ll lose access to it.'

/**
 * A guest is signed in. In the browser session that started the demo,
 * continuing is the main action; in a new one (no marker), a fresh demo
 * is, and the earlier one is still offered.
 */
export function GuestChoice({
  continueHref,
  seen,
}: {
  continueHref: string
  seen: Seen
}) {
  // Server render and first paint assume the same session (marker set).
  const current = useSyncExternalStore(noSubscribe, hasMarker, () => true)
  const resume = (
    <Link
      href={continueHref}
      onClick={markDemo}
      className={current ? PRIMARY : SECONDARY}
    >
      {current ? 'Continue the demo' : 'Continue the earlier demo'}
    </Link>
  )
  return (
    <>
      <p className="mt-4">
        {current
          ? 'Your demo is open in this browser.'
          : 'This browser has a demo from an earlier visit.'}
      </p>
      {current && <div className="mt-6">{resume}</div>}
      <GuestForm
        mode="fresh"
        label={current ? 'Start a fresh demo' : 'Start a new demo'}
        seen={seen}
        primary={!current}
        note={FRESH_NOTE}
      />
      {!current && <div className="mt-2">{resume}</div>}
    </>
  )
}
