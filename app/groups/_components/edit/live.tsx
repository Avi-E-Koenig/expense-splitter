'use client'

import type { ComponentProps } from 'react'
import { activityTotals } from '@/lib/dashboard/activity-page'
import type { DashboardFilters } from '@/lib/dashboard/filters'
import type { Balance, Group, Member } from '@/lib/dashboard/rows'
import type { Debt } from '@/lib/money/settle-types'
import { ActivityList } from '../activity-list'
import { LoadMore, useActivityPages } from '../activity-pages'
import { BalanceCard } from '../balance-card'
import { LedgerProblem } from '../ledger-problem'
import { MemberBalances } from '../member-balances'
import { SettleSuggestions } from '../settle/suggestions'
import {
  useOverlaid,
  useOverlaidBalances,
  useOverlaidLedger,
} from './ledger-edit'

/**
 * The activity list and the balances through the pending edits (#11): an
 * optimistic change shows in both at once, and a rollback restores both.
 * Without the edit provider (not a member) they are the snapshot's.
 *
 * On a group page the rows are the pages loaded so far (#166,
 * activity-pages.tsx), already filtered by the server; the counts are the
 * whole filtered list's, moved by the pending edits of loaded rows. With
 * no pages provider (a test), `activity` is the whole list.
 */
export function LiveActivityList({
  activity = [],
  filters,
  ...props
}: Omit<ComponentProps<typeof ActivityList>, 'activity'> & {
  activity?: ComponentProps<typeof ActivityList>['activity']
  /** The page's filters: applied after the overlay, not before. */
  filters: DashboardFilters
}) {
  const pages = useActivityPages()
  const rows = pages?.items ?? activity
  const shown = useOverlaid(rows, filters)
  if (!pages) return <ActivityList {...props} activity={shown} />
  // Pending edits and deletes touch loaded rows only: the change they make
  // to the loaded rows' counts is the change to the whole list's.
  const before = activityTotals(rows)
  const after = activityTotals(shown)
  const totals = {
    expenses: pages.totals.expenses + after.expenses - before.expenses,
    settlements:
      pages.totals.settlements + after.settlements - before.settlements,
  }
  return (
    <ActivityList
      {...props}
      activity={shown}
      totals={totals}
      footer={
        <LoadMore
          shown={shown.length}
          total={totals.expenses + totals.settlements}
        />
      }
    />
  )
}

/**
 * Your balance, the members' and (with `suggestions`: the whole ledger's
 * debts and row count, when payments can be recorded) the settle-up
 * suggestions, all from the same overlaid balances.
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
  suggestions: { debts: readonly Debt[]; count: number } | null
  /** The suggestions' small-balance threshold (#123); null shows all. */
  smallBalanceMinor: bigint | null
}) {
  const shown = useOverlaidBalances(balances)
  const ledger = useOverlaidLedger(suggestions ?? NO_LEDGER)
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
          debts={ledger.debts}
          count={ledger.count}
          smallBalanceMinor={smallBalanceMinor}
        />
      )}
    </>
  )
}

const NO_LEDGER = { debts: [], count: 0 }
