'use client'

import type { ComponentProps } from 'react'
import { DEFAULT_FILTERS, type DashboardFilters } from '@/lib/dashboard/filters'
import type { ActivityItem, Balance, Group, Member } from '@/lib/dashboard/rows'
import { ActivityList } from '../activity-list'
import { BalanceCard } from '../balance-card'
import { LedgerProblem } from '../ledger-problem'
import { MemberBalances } from '../member-balances'
import { SettleSuggestions } from '../settle/suggestions'
import { useOverlaid, useOverlaidBalances } from './ledger-edit'

/**
 * The activity list (the WHOLE snapshot, which this filters) and the balances through the pending edits (#11): an
 * optimistic change shows in both at once, and a rollback restores both.
 * Without the edit provider (not a member) they are the snapshot's.
 */
export function LiveActivityList({
  activity,
  filters,
  ...props
}: ComponentProps<typeof ActivityList> & {
  /** The page's filters: applied after the overlay, not before. */
  filters: DashboardFilters
}) {
  const shown = useOverlaid(activity, filters)
  return <ActivityList {...props} activity={shown} />
}

/**
 * Your balance, the members' and (with `suggestions`: the whole snapshot's
 * activity, when payments can be recorded) the settle-up suggestions, all
 * from the same overlaid balances.
 */
export function LiveBalances({
  locale,
  group,
  members,
  balances,
  suggestions,
  smallBalanceMinor,
}: {
  /** The page's number locale (#27). */
  locale: string
  group: Group
  members: Member[]
  balances: Map<string, Balance> | null
  suggestions: readonly ActivityItem[] | null
  /** The suggestions' small-balance threshold (#123); null shows all. */
  smallBalanceMinor: bigint | null
}) {
  const shown = useOverlaidBalances(balances)
  const activity = useOverlaid(suggestions ?? [], DEFAULT_FILTERS)
  const you = members.find((m) => m.isYou)
  const yours = you && shown?.get(you.id)
  if (!shown || !yours) return <LedgerProblem />
  return (
    <>
      <BalanceCard locale={locale} group={group} balance={yours} />
      <MemberBalances
        locale={locale}
        group={group}
        members={members}
        balances={shown}
      />
      {suggestions && (
        <SettleSuggestions
          group={group}
          members={members}
          balances={shown}
          activity={activity}
          smallBalanceMinor={smallBalanceMinor}
        />
      )}
    </>
  )
}
