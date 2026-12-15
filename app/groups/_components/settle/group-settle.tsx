'use client'

import { useSearchParams } from 'next/navigation'
import { useMemo, type ReactNode } from 'react'
import type { SettleContext } from '@/lib/settlements/types'
import { useLocalToday } from '../add-expense/group-entry'
import { SETTLE_VALUE, SettleProvider } from './settle-provider'

/**
 * The settle provider for a group page, fed by the server. "Today" is the
 * browser's date after mount (see useLocalToday), checked again each time
 * the form opens.
 */
export function GroupSettleEntry({
  ctx,
  knownSettlementIds,
  ledgerRevision,
  children,
}: {
  ctx: SettleContext
  knownSettlementIds: readonly string[]
  ledgerRevision: string
  children: ReactNode
}) {
  const isOpen = useSearchParams().get('add') === SETTLE_VALUE
  const today = useLocalToday(ctx.today, isOpen)
  const withToday = useMemo(() => ({ ...ctx, today }), [ctx, today])
  return (
    <SettleProvider
      ctx={withToday}
      knownSettlementIds={knownSettlementIds}
      ledgerRevision={ledgerRevision}
    >
      {children}
    </SettleProvider>
  )
}
