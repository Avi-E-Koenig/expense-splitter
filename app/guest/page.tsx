import type { Metadata } from 'next'
import Link from 'next/link'
import { connection } from 'next/server'
import { Suspense } from 'react'
import { firstSampleGroup } from '@/lib/guest/samples'
import { createReadOnlyClient } from '@/lib/supabase/server'
import { currentSession } from './handoff'
import { GuestChoice, GuestForm } from './guest-form'
import { NOBODY } from './state'

export const metadata: Metadata = {
  title: 'Try the demo · Expense Splitter',
  description:
    'Explore Expense Splitter with sample groups, no account needed.',
  // Starting a demo creates an anonymous session: keep crawlers away.
  robots: { index: false, follow: false },
}

/**
 * The guest demo's entry. Fetching or prefetching this page changes
 * nothing on the server: signing in and seeding happen only when the form
 * POSTs. For a visitor with no session, the form does that by itself once
 * Turnstile issues a token (one click from the landing, #167); a guest or
 * an account gets the same choices as before, and nothing automatic.
 */
export default function GuestPage() {
  return (
    <main className="mx-auto max-w-content px-4 py-16">
      <h1 className="text-2xl font-extrabold">Try the demo</h1>
      <Suspense>
        <Guest />
      </Suspense>
    </main>
  )
}

async function Guest() {
  // Per request, never prerendered: it reads this visitor's session.
  await connection()
  const supabase = await createReadOnlyClient()
  const now = await currentSession(supabase)

  if (now.kind === 'unavailable') {
    // Fail closed: an Auth outage is not "nobody", so no form is offered.
    return (
      <p className="mt-4">
        We couldn’t check who’s signed in just now. Reload the page in a moment
        to try again.
      </p>
    )
  }

  if (now.kind === 'user' && !now.user.is_anonymous) {
    return (
      <>
        <p className="mt-4">
          You’re signed in with an account. The demo is for visitors without
          one, so there’s nothing to start here.
        </p>
        <Link
          href="/"
          className="mt-6 inline-flex min-h-11 items-center rounded-md bg-accent px-5 font-semibold text-white hover:bg-accent-hover dark:text-bg-primary"
        >
          Back to the app
        </Link>
      </>
    )
  }

  if (now.kind === 'user') {
    // Who the page shows: the action acts only if this is still who's
    // signed in when the button is pressed.
    const seen = { user: now.user.id, session: now.sessionId }
    // The guest's seeded groups, through RLS; the first in sample order is
    // where seed_guest() would land them too.
    const { data } = await supabase
      .from('groups')
      .select('id, sample_id')
      .eq('owner_id', now.user.id)
      .not('sample_id', 'is', null)
    const first = firstSampleGroup(data ?? [])
    if (first)
      return <GuestChoice continueHref={`/groups/${first}`} seen={seen} />
    // A guest without demo groups (an earlier seed failed): seed them for
    // this session, no new sign-in.
    return (
      <>
        <p className="mt-4">
          Your guest session is ready, but its sample groups aren’t there yet.
        </p>
        <GuestForm mode="seed" label="Open the demo" seen={seen} />
      </>
    )
  }

  return (
    <>
      <p className="mt-4">
        Explore five sample groups (a trip, a shared flat, office lunches and
        more) with real balances and settlements. No account or email needed.
        Your demo is stored on our servers, and only this browser’s guest
        session can open it.
      </p>
      <GuestForm
        mode="start"
        label="Start the demo"
        seen={{ user: NOBODY, session: NOBODY }}
        autoStart
      />
    </>
  )
}
