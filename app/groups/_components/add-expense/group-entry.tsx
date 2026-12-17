'use client'

import { useSearchParams } from 'next/navigation'
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { localToday } from '@/lib/dashboard/present'
import type { EntryContext } from '@/lib/expenses/types'
import { useListed } from '../activity-pages'
import { ADD_PARAM, ADD_VALUE, ExpenseEntryProvider } from './entry-provider'

// Moved to lib/dashboard/present (#88 shares it); re-exported for callers.
export { localToday }

/**
 * The user's date ("today"), starting from the server's so the first
 * client render matches it, then the browser's after mount. Checked again
 * whenever `reopen` changes (a form opening) and whenever the tab comes
 * back into view.
 */
export function useLocalToday(serverToday: string, reopen: unknown): string {
  const [today, setToday] = useState(serverToday)
  useEffect(() => {
    // On mount and on every reopen. Same string: React skips the render.
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the browser's date, unknown during the server render
    setToday(localToday())
  }, [reopen])
  useEffect(() => {
    const refresh = () => {
      if (document.visibilityState === 'visible') setToday(localToday())
    }
    document.addEventListener('visibilitychange', refresh)
    return () => document.removeEventListener('visibilitychange', refresh)
  }, [])
  return today
}

/**
 * The add-expense provider for a group page, fed by the server.
 *
 * "Today" is the user's date, which the server can't know (no time zone
 * on the request). The server renders with its UTC date, so the first
 * client render matches it (no hydration mismatch), then this switches to
 * the browser's date after mount. The database's upper bound is tomorrow
 * in UTC, which no zone's today exceeds.
 *
 * Checked again whenever the form opens and whenever the tab comes back
 * into view: a page left open overnight must not default to yesterday,
 * or refuse today as "in the future".
 */
export function GroupExpenseEntry({
  ctx,
  knownExpenseIds,
  ledgerRevision,
  children,
}: {
  ctx: EntryContext
  knownExpenseIds: readonly string[]
  ledgerRevision: string
  children: ReactNode
}) {
  const isOpen = useSearchParams().get(ADD_PARAM) === ADD_VALUE
  const today = useLocalToday(ctx.today, isOpen)
  const withToday = useMemo(() => ({ ...ctx, today }), [ctx, today])
  const listed = useListed('expense', knownExpenseIds, ledgerRevision)
  return (
    <ExpenseEntryProvider
      ctx={withToday}
      knownExpenseIds={listed.ids}
      ledgerRevision={listed.revision}
    >
      {children}
    </ExpenseEntryProvider>
  )
}
