import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { connection } from 'next/server'
import { Suspense } from 'react'
import { loadDashboard } from '@/lib/dashboard/queries'
import { ActivityList } from '../_components/activity-list'
import { BalanceCard } from '../_components/balance-card'
import { GroupHeader } from '../_components/group-header'
import { LedgerProblem } from '../_components/ledger-problem'
import { MemberBalances } from '../_components/member-balances'

// A UUID, so a malformed id is a 404 without a database round trip.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

const FALLBACK_TITLE = 'Group · Expense Splitter'

/** "Trip to Japan · Expense Splitter": each group page has its own title. */
export async function generateMetadata({
  params,
}: PageProps<'/groups/[id]'>): Promise<Metadata> {
  // The title needs the session too: request time, never prerendered.
  await connection()
  const id = (await params).id.toLowerCase()
  const dashboard = UUID.test(id) ? await loadDashboard(id) : null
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
  if (!UUID.test(id)) notFound()

  // RLS returns the group only to an active member: anyone else gets a
  // 404, the same as for a group that doesn't exist.
  const dashboard = await loadDashboard(id)
  if (!dashboard) notFound()
  const { group, members, balances, activity } = dashboard
  const you = members.find((m) => m.isYou)
  const yourBalance = you && balances?.get(you.id)

  // Source order is the reading order: your position first, then the
  // members, then activity. From lg up, activity moves to the wide left
  // column beside them.
  return (
    <>
      <GroupHeader group={group} members={members} activity={activity} />
      <div className="mt-6 grid grid-cols-[minmax(0,1fr)] gap-6 lg:grid-cols-[minmax(0,1fr)_20rem] lg:items-start">
        <div className="space-y-6 lg:col-start-2 lg:row-start-1">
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
        <div className="lg:col-start-1 lg:row-start-1">
          <ActivityList group={group} members={members} activity={activity} />
        </div>
      </div>
    </>
  )
}
