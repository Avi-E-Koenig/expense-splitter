import { ArrowRight } from 'lucide-react'
import Link from 'next/link'

// The hero's entry points, gated by the launch flags in lib/features.ts.
// The flags come in as props so tests can render every combination.
//
// No prefetch on any of them: /guest starts an anonymous session, so it must
// only run on a click, never because the link scrolled into view. The other
// two follow suit for consistency; they're one click from a form anyway.

// Shared by both CTAs so they're the same size: the spec asks for two
// equally prominent entry points, not a primary and a hidden one.
const CTA =
  'inline-flex min-h-11 items-center justify-center gap-2 rounded-md px-5 font-semibold motion-safe:transition-colors'

function soonLabel(guestLive: boolean, signUpLive: boolean): string | null {
  if (!guestLive && !signUpLive) return 'Guest demo and sign-up opening soon'
  if (!guestLive) return 'Guest demo opening soon'
  if (!signUpLive) return 'Sign-up opening soon'
  return null
}

export function HeroActions({
  guestLive,
  signUpLive,
}: {
  guestLive: boolean
  signUpLive: boolean
}) {
  const soon = soonLabel(guestLive, signUpLive)

  return (
    <>
      {(guestLive || signUpLive) && (
        <div className="mt-8 flex flex-col gap-3 sm:flex-row">
          {guestLive && (
            <Link
              href="/guest"
              prefetch={false}
              className={`${CTA} bg-accent text-white hover:bg-accent-hover dark:text-bg-primary`}
            >
              Try as guest
              <ArrowRight aria-hidden className="size-5" strokeWidth={1.75} />
            </Link>
          )}
          {signUpLive && (
            <Link
              href="/sign-up"
              prefetch={false}
              className={`${CTA} border border-border bg-surface text-text-primary hover:bg-bg-tertiary`}
            >
              Sign up
            </Link>
          )}
        </div>
      )}

      {/* Plain text, not a disabled button: nothing here is actionable, so
          nothing should be focusable or announced as a control. */}
      {soon && (
        <p
          className={`${guestLive || signUpLive ? 'mt-4' : 'mt-8'} inline-flex min-h-11 items-center gap-2 rounded-full border border-border px-4 text-sm font-medium text-text-secondary`}
        >
          <span aria-hidden className="size-2 rounded-full bg-warning" />
          {soon}
        </p>
      )}

      {(guestLive || signUpLive) && (
        <p className="mt-4 text-sm text-text-tertiary">
          {guestLive && 'No sign-up for the demo. '}
          {signUpLive && (
            <>
              Already have an account?{' '}
              <Link
                href="/sign-in"
                prefetch={false}
                className="font-semibold text-accent underline-offset-4 hover:underline"
              >
                Sign in
              </Link>
            </>
          )}
        </p>
      )}
    </>
  )
}
