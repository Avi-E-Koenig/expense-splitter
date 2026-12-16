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
import { Avatar } from '../../_components/money'
import { CategoriesManager } from '../../_components/manage/categories-manager'
import { DeleteGroup } from '../../_components/manage/delete-group'
import { GroupDetailsForm } from '../../_components/manage/group-details-form'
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
  const { group, members, balances, activity } = dashboard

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
            userId={userId}
            group={group}
            currencies={SUPPORTED_CURRENCIES}
            currencyLocked={activity.length > 0}
          />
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
          <ReadOnly group={group} members={managed} />
          {categoriesManager}
        </>
      )}
    </div>
  )
}

function ReadOnly({
  group,
  members,
}: {
  group: { name: string; description: string | null; currency: string }
  members: ManagedMember[]
}) {
  const shown = members.filter((m) => !m.removed)
  return (
    <>
      <p className="rounded-md bg-bg-secondary p-3 text-sm">
        Only the group’s owner can change its details and members, or delete it.
        Anyone in the group can add and delete categories.
      </p>
      <section
        aria-labelledby="details"
        className="space-y-2 rounded-xl border border-border bg-surface p-4"
      >
        <h2 id="details" className="text-xl font-semibold">
          Details
        </h2>
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1">
          <dt className="font-semibold">Name</dt>
          <dd className="[overflow-wrap:anywhere]">{group.name}</dd>
          {group.description && (
            <>
              <dt className="font-semibold">Description</dt>
              <dd className="[overflow-wrap:anywhere]">{group.description}</dd>
            </>
          )}
          <dt className="font-semibold">Currency</dt>
          <dd>{group.currency}</dd>
        </dl>
      </section>
      <section
        aria-labelledby="members"
        className="space-y-2 rounded-xl border border-border bg-surface p-4"
      >
        <h2 id="members" className="text-xl font-semibold">
          Members
        </h2>
        <ul className="space-y-2">
          {shown.map((m) => (
            <li key={m.id} className="flex items-center gap-3">
              <Avatar name={m.name} color={m.color} size="size-8" />
              <span className="[overflow-wrap:anywhere]">
                {m.name}
                {m.isYou && ' (you)'}
              </span>
            </li>
          ))}
        </ul>
      </section>
    </>
  )
}
