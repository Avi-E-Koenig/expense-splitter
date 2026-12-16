'use client'

import { useState, useSyncExternalStore } from 'react'

const noop = () => () => {}
const LIST = new Intl.ListFormat('en', { type: 'conjunction' })

/**
 * "You were added to Trip to Japan" (#19): the groups this request's
 * claim just linked the user into (claimMemberLinks). The claim answers
 * once, so the notice shows once; a later refresh (no groups) keeps it
 * until the layout goes.
 *
 * The region is mounted empty and filled after hydration, so screen
 * readers announce it: text present at page load isn't announced. Empty,
 * it stays exposed but visually hidden (empty:sr-only), never display:none.
 */
export function ClaimNotice({ groups }: { groups: string[] }) {
  const said =
    groups.length > 0 ? `You were added to ${LIST.format(groups)}.` : ''
  // The last notice, kept through renders that bring none (React's
  // adjust-state-while-rendering pattern).
  const [kept, setKept] = useState(said)
  if (said && said !== kept) setKept(said)
  // False on the server and while hydrating, true after: the region
  // reaches the page empty and its text arrives as a change.
  const hydrated = useSyncExternalStore(
    noop,
    () => true,
    () => false,
  )
  const text = hydrated ? kept : ''
  return (
    <p
      role="status"
      aria-live="polite"
      aria-atomic="true"
      className="mb-3 rounded-md bg-bg-secondary p-3 text-sm empty:sr-only"
    >
      {text}
    </p>
  )
}
