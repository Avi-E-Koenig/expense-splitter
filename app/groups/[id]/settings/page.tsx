import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { connection } from 'next/server'
import { Suspense } from 'react'
import {
  currentUserId,
  isGroupOwner,
  isGuest,
  loadDashboard,
  loadGroupCategories,
  loadGroupList,
} from '@/lib/dashboard/queries'
import { money } from '@/lib/dashboard/present'
import { expensesByCategory } from '@/lib/groups/categories'
import { SUPPORTED_CURRENCIES } from '@/lib/money/currencies'
import { isUuid } from '@/lib/uuid'
import { CategoriesManager } from '../../_components/manage/categories-manager'
import { CurrencyHistory } from '../../_components/manage/currency-history'
import { CurrencyRebase } from '../../_components/manage/currency-rebase'
import { DeleteGroup } from '../../_components/manage/delete-group'
import {
  LeaveGroup,
  type LeaveBalance,
} from '../../_components/manage/leave-group'
import { GroupDetailsForm } from '../../_components/manage/group-details-form'
import { ReadOnlySettings } from '../../_components/manage/read-only-settings'
import {
  MembersManager,
  type ManagedMember,
} from '../../_components/manage/members-manager'
import { pageLocale } from '@/lib/preferences/server'

export async function generateMetadata({
  params,
}: PageProps<'/groups/[id]/settings'>): Promise<Metadata> {
  await connection()
  const id = (await params).id.toLowerCase()
  const dashboard = isUuid(id) ? await loadDashboard(id) : null
  return {
    title: dashboard
      ? `Settings: ${dashboard.group.name} · Expense Splitter`
      : 'Group settings · Expense Splitter',
    robots: { index: false },
  }
}

export default function SettingsPage({
  params,
}: PageProps<'/groups/[id]/settings'>) {
  return (
    <main className="max-w-2xl">
      <Suspense fallback={<p className="text-text-secondary">Loading…</p>}>
        <Settings params={params} />
      </Suspense>
    </main>
  )
}

/**
 * Group settings (#16). The owner manages the group here; any other
 * member sees the same details and members, read-only. Categories (#14)
 * are every member's to manage, as their RPCs allow. Ownership is
 * decided on the server (isGroupOwner, from the verified user id); every
 * write RPC checks it again.
 */
async function Settings({
  params,
}: Pick<PageProps<'/groups/[id]/settings'>, 'params'>) {
  await connection()
  const id = (await params).id.toLowerCase()
  if (!isUuid(id)) notFound()
  const [dashboard, userId, owner, guest, groups, categories, locale] =
    await Promise.all([
      loadDashboard(id),
      currentUserId(),
      isGroupOwner(id),
      isGuest(),
      loadGroupList(),
      loadGroupCategories(id),
      pageLocale(),
    ])
  // Like the group page: anyone who isn't a member gets a 404.
  if (!dashboard || !userId) notFound()
  const { group, members, balances, activity, rebases } = dashboard
  const history = (
    <CurrencyHistory rebases={rebases} members={members} locale={locale} />
  )

  const managed: ManagedMember[] = members.map((m) => {
    const net = balances?.get(m.id)?.net
    return {
      id: m.id,
      name: m.name,
      color: m.color,
      removed: m.removed,
      isYou: m.isYou,
      linked: m.linked,
      accountDeleted: m.accountDeleted,
      invitePending: m.invitePending,
      balance: net === undefined ? null : money(net, group.currency, locale),
      settled: net === 0n,
    }
  })
  const expenses = activity.filter((a) => a.kind === 'expense').length
  const payments = activity.length - expenses
  // Settled means every balance was read and is zero.
  const settled =
    balances !== null && members.every((m) => balances.get(m.id)?.net === 0n)
  const next = groups.find((g) => g.id !== id)
  // Leaving (#117): the confirm states the viewer's own balance.
  const you = members.find((m) => m.isYou)
  const yourNet = you ? balances?.get(you.id)?.net : undefined
  const leaveBalance: LeaveBalance =
    yourNet === undefined
      ? null
      : yourNet === 0n
        ? { tone: 'settled' }
        : {
            tone: yourNet < 0n ? 'owe' : 'owed',
            amount: money(yourNet, group.currency, locale),
          }
  // The delete confirm's counts: from the snapshot's full activity, at
  // the revision the delete will name (expensesByCategory).
  const byName = expensesByCategory(activity)
  const counts = Object.fromEntries(
    categories.filter((c) => c.own).map((c) => [c.id, byName.get(c.name) ?? 0]),
  )
  const categoriesManager = (
    <CategoriesManager
      userId={userId}
      groupId={id}
      ledgerRevision={dashboard.ledgerRevision}
      categories={categories}
      counts={counts}
    />
  )

  return (
    <div className="space-y-6">
      <div>
        <Link
          href={`/groups/${id}`}
          className="text-sm font-semibold text-accent underline-offset-4 hover:underline"
        >
          <span aria-hidden="true">← </span>Back to {group.name}
        </Link>
        <h1 className="mt-2 text-3xl font-extrabold [overflow-wrap:anywhere]">
          Group settings
        </h1>
      </div>
      {owner ? (
        <>
          <GroupDetailsForm
            // A currency change (#20) starts the form afresh, on the new one.
            key={group.currency}
            userId={userId}
            group={group}
            currencies={SUPPORTED_CURRENCIES}
            currencyLocked={activity.length > 0}
            rebaseBelow={activity.length > 0 && dashboard.currencyRebase}
          />
          {activity.length > 0 && dashboard.currencyRebase && (
            <CurrencyRebase
              userId={userId}
              groupId={id}
              currency={group.currency}
              members={members.map((m) => ({ id: m.id, name: m.name }))}
              rebasesUsed={rebases.length}
              locale={locale}
            />
          )}
          {history}
          <MembersManager
            userId={userId}
            groupId={id}
            members={managed}
            guest={guest}
          />
          {categoriesManager}
          <DeleteGroup
            userId={userId}
            group={group}
            ledgerRevision={dashboard.ledgerRevision}
            settled={settled}
            expenses={expenses}
            payments={payments}
            afterDelete={next ? `/groups/${next.id}` : '/groups/new'}
          />
        </>
      ) : (
        <>
          <ReadOnlySettings group={group} members={managed} />
          {history}
          {categoriesManager}
          <LeaveGroup
            userId={userId}
            group={group}
            ledgerRevision={dashboard.ledgerRevision}
            balance={leaveBalance}
          />
        </>
      )}
    </div>
  )
}
