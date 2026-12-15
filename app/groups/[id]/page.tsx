import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { connection } from 'next/server'
import { Suspense } from 'react'
import { currentUserId, loadDashboard } from '@/lib/dashboard/queries'
import type { Dashboard as DashboardData } from '@/lib/dashboard/queries'
import type { EntryContext } from '@/lib/expenses/types'
import { isUuid } from '@/lib/uuid'
import { ActivityList } from '../_components/activity-list'
import {
  PendingExpenses,
  SaveNotice,
} from '../_components/add-expense/entry-status'
import {
  AddExpenseButton,
  ExpenseSheet,
} from '../_components/add-expense/expense-sheet'
import { GroupExpenseEntry } from '../_components/add-expense/group-entry'
import { BalanceCard } from '../_components/balance-card'
import { GroupCharts } from '../_components/group-charts'
import { GroupHeader } from '../_components/group-header'
import { LedgerProblem } from '../_components/ledger-problem'
import { MemberBalances } from '../_components/member-balances'
import { GroupSettleEntry } from '../_components/settle/group-settle'
import { SettleSheet } from '../_components/settle/settle-sheet'
import {
  PendingSettlements,
  SettleNotice,
} from '../_components/settle/settle-status'
import type { SettleContext } from '@/lib/settlements/types'

const FALLBACK_TITLE = 'Group · Expense Splitter'

/** "Trip to Japan · Expense Splitter": each group page has its own title. */
export async function generateMetadata({
  params,
}: PageProps<'/groups/[id]'>): Promise<Metadata> {
  // The title needs the session too: request time, never prerendered.
  await connection()
  const id = (await params).id.toLowerCase()
  const dashboard = isUuid(id) ? await loadDashboard(id) : null
  return {
    title: dashboard
      ? `${dashboard.group.name} · Expense Splitter`
      : FALLBACK_TITLE,
    robots: { index: false },
  }
}

export default function GroupPage({ params }: PageProps<'/groups/[id]'>) {
  return (
    <main>
      <Suspense
        fallback={<p className="text-text-secondary">Loading the group…</p>}
      >
        <Dashboard params={params} />
      </Suspense>
    </main>
  )
}

async function Dashboard({
  params,
}: Pick<PageProps<'/groups/[id]'>, 'params'>) {
  // Per request, never prerendered: it reads this visitor's session.
  await connection()
  // A UUID in any case names the same group; ids compare in lower case.
  const id = (await params).id.toLowerCase()
  // A malformed id is a 404 without a database round trip.
  if (!isUuid(id)) notFound()

  // RLS returns the group only to an active member: anyone else gets a
  // 404, the same as for a group that doesn't exist.
  const [dashboard, userId] = await Promise.all([
    loadDashboard(id),
    currentUserId(),
  ])
  if (!dashboard || !userId) notFound()
  const { group, members, balances, activity } = dashboard
  const you = members.find((m) => m.isYou)
  const yourBalance = you && balances?.get(you.id)
  const ctx = you && entryContext(dashboard, userId, you.id)
  // Payments need checked balances (one per member, summing to zero).
  const settleCtx = balances && settleContext(dashboard, userId, you?.id)

  // Source order is the reading order: your position first, then the
  // members, then activity, then the charts. From lg up, activity moves to the wide left
  // column beside them, and the add-expense form opens at the top of the
  // right column (below lg it slides up over the page instead).
  const page = (
    <>
      <GroupHeader
        group={group}
        members={members}
        activity={activity}
        action={ctx && <AddExpenseButton />}
      />
      {(ctx || settleCtx) && (
        <div className="mt-4 space-y-2 empty:hidden">
          {ctx && <SaveNotice />}
          {settleCtx && <SettleNotice />}
        </div>
      )}
      <div className="mt-6 grid grid-cols-[minmax(0,1fr)] gap-6 lg:grid-cols-[minmax(0,1fr)_20rem] lg:items-start">
        <div className="space-y-6 lg:col-start-2 lg:row-start-1">
          {ctx && <ExpenseSheet />}
          {settleCtx && <SettleSheet />}
          {balances && yourBalance ? (
            <>
              <BalanceCard group={group} balance={yourBalance} />
              <MemberBalances
                group={group}
                members={members}
                balances={balances}
              />
            </>
          ) : (
            <LedgerProblem />
          )}
        </div>
        <div className="space-y-6 lg:col-start-1 lg:row-start-1">
          {settleCtx && <PendingSettlements />}
          {ctx && <PendingExpenses />}
          <ActivityList group={group} members={members} activity={activity} />
          <GroupCharts group={group} members={members} activity={activity} />
        </div>
      </div>
      {ctx && (
        // Below lg the header button scrolls away: a second one stays in
        // reach at the bottom (its own id, so focus returns to the one
        // used). The open sheet covers it, so it is inert meanwhile.
        <div className="pointer-events-none sticky bottom-4 mt-6 flex justify-end lg:hidden">
          <AddExpenseButton
            id="add-expense-button-mobile"
            inertWhileOpen
            className="pointer-events-auto shadow-lg"
          />
        </div>
      )}
    </>
  )
  const withExpenses = ctx ? (
    <GroupExpenseEntry
      ctx={ctx}
      knownExpenseIds={activity
        .filter((item) => item.kind === 'expense')
        .map((item) => item.id)}
      ledgerRevision={dashboard.ledgerRevision}
    >
      {page}
    </GroupExpenseEntry>
  ) : (
    page
  )
  if (!settleCtx) return withExpenses
  return (
    <GroupSettleEntry
      ctx={settleCtx}
      knownSettlementIds={activity
        .filter((item) => item.kind === 'settlement')
        .map((item) => item.id)}
      ledgerRevision={dashboard.ledgerRevision}
    >
      {withExpenses}
    </GroupSettleEntry>
  )
}

/**
 * What the settle form needs: every member with their checked net (a
 * removed member keeps theirs and can still settle it). `meId` is absent
 * when the caller has no member of their own here.
 */
function settleContext(
  dashboard: DashboardData,
  userId: string,
  meId: string | undefined,
): SettleContext | null {
  const { balances } = dashboard
  if (!balances) return null
  const members = []
  for (const m of dashboard.members) {
    // Checked balances have one row per member; never assume a 0.
    const balance = balances.get(m.id)
    if (!balance) return null
    members.push({
      id: m.id,
      name: m.name,
      order: m.sortOrder,
      removed: m.removed,
      net: balance.net,
    })
  }
  return {
    userId,
    groupId: dashboard.group.id,
    currency: dashboard.group.currency,
    meId: meId ?? null,
    today: new Date().toISOString().slice(0, 10),
    members,
  }
}

/**
 * What the add-expense form needs, from the same snapshot the page shows.
 * `today` is the server's UTC date; GroupExpenseEntry swaps in the
 * browser's after mount.
 */
function entryContext(
  dashboard: DashboardData,
  userId: string,
  meId: string,
): EntryContext {
  return {
    userId,
    groupId: dashboard.group.id,
    currency: dashboard.group.currency,
    meId,
    today: new Date().toISOString().slice(0, 10),
    members: dashboard.members.map((m) => ({
      id: m.id,
      name: m.name,
      order: m.sortOrder,
      active: !m.removed,
    })),
    categories: dashboard.categories,
  }
}
