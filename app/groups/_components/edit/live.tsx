'use client'

import type { ComponentProps } from 'react'
import type { Balance, Group, Member } from '@/lib/dashboard/rows'
import { ActivityList } from '../activity-list'
import { BalanceCard } from '../balance-card'
import { LedgerProblem } from '../ledger-problem'
import { MemberBalances } from '../member-balances'
import { useOverlaid, useOverlaidBalances } from './ledger-edit'

/**
 * The activity list and the balances through the pending edits (#11): an
 * optimistic change shows in both at once, and a rollback restores both.
 * Without the edit provider (not a member) they are the snapshot's.
 */
export function LiveActivityList(props: ComponentProps<typeof ActivityList>) {
  const activity = useOverlaid(props.activity)
  return <ActivityList {...props} activity={activity} />
}

export function LiveBalances({
  group,
  members,
  balances,
}: {
  group: Group
  members: Member[]
  balances: Map<string, Balance> | null
}) {
  const shown = useOverlaidBalances(balances)
  const you = members.find((m) => m.isYou)
  const yours = you && shown?.get(you.id)
  if (!shown || !yours) return <LedgerProblem />
  return (
    <>
      <BalanceCard group={group} balance={yours} />
      <MemberBalances group={group} members={members} balances={shown} />
    </>
  )
}
