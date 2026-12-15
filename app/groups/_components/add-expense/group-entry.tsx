'use client'

import { useEffect, useMemo, useState, type ReactNode } from 'react'
import type { EntryContext } from '@/lib/expenses/types'
import { ExpenseEntryProvider } from './entry-provider'

/** YYYY-MM-DD in the browser's own time zone. */
export function localToday(now = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
}

/**
 * The add-expense provider for a group page, fed by the server.
 *
 * "Today" is the user's date, which the server can't know (no time zone
 * on the request). The server renders with its UTC date, so the first
 * client render matches it (no hydration mismatch), then this switches to
 * the browser's date after mount. The database's upper bound is tomorrow
 * in UTC, which no zone's today exceeds.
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
  const [today, setToday] = useState(ctx.today)
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the browser's date, unknown during the server render
    setToday(localToday())
  }, [])
  const withToday = useMemo(() => ({ ...ctx, today }), [ctx, today])
  return (
    <ExpenseEntryProvider
      ctx={withToday}
      knownExpenseIds={knownExpenseIds}
      ledgerRevision={ledgerRevision}
    >
      {children}
    </ExpenseEntryProvider>
  )
}
