'use client'

import { useSearchParams } from 'next/navigation'
import { useMemo, type ReactNode } from 'react'
import type { SettleContext } from '@/lib/settlements/types'
import { useLocalToday } from '../add-expense/group-entry'
import { useListed } from '../activity-pages'
import { useOverlaidBalances } from '../edit/ledger-edit'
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
  // Each member's net through any pending edit or delete (#11): the same
  // balances the suggestions and member list show.
  const overlaid = useOverlaidBalances(null)
  const withToday = useMemo(
    () => ({
      ...ctx,
      today,
      members: overlaid
        ? ctx.members.map((m) => ({
            ...m,
            net: overlaid.get(m.id)?.net ?? m.net,
          }))
        : ctx.members,
    }),
    [ctx, today, overlaid],
  )
  const listed = useListed('settlement', knownSettlementIds, ledgerRevision)
  return (
    <SettleProvider
      ctx={withToday}
      knownSettlementIds={listed.ids}
      ledgerRevision={listed.revision}
    >
      {children}
    </SettleProvider>
  )
}
