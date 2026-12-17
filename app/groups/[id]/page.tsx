import type { Metadata } from 'next'
import { notFound, redirect } from 'next/navigation'
import { connection } from 'next/server'
import { Suspense } from 'react'
import { DashboardSkeleton } from '../_components/dashboard-skeleton'
import {
  currentUserId,
  isGuest,
  loadDashboard,
  loadSmallBalanceThreshold,
} from '@/lib/dashboard/queries'
import type { Dashboard as DashboardData } from '@/lib/dashboard/queries'
import {
  applyFilters,
  canonicalSearch,
  DEFAULT_FILTERS,
  describeFilters,
  effectiveFilters,
  filterChips,
  filtersToSearch,
  isFiltering,
  parseFilters,
  toChartFilters,
  withFilters,
} from '@/lib/dashboard/filters'
import { memberLabel, memberName, money } from '@/lib/dashboard/present'
import type { ExpenseItem } from '@/lib/dashboard/rows'
import {
  activityPage,
  activityTotals,
  ledgerSummary,
} from '@/lib/dashboard/activity-page'
import type { EntryContext } from '@/lib/expenses/types'
import { NumberLocaleProvider } from '@/lib/money/number-locale'
import { pageLocale } from '@/lib/preferences/server'
import { isUuid } from '@/lib/uuid'
import {
  PendingExpenses,
  SaveNotice,
} from '../_components/add-expense/entry-status'
import {
  AddExpenseButton,
  ExpenseSheet,
} from '../_components/add-expense/expense-sheet'
import { GroupExpenseEntry } from '../_components/add-expense/group-entry'
import { FilterPanel } from '../_components/filters/filter-panel'
import { GroupCharts } from '../_components/group-charts'
import { GroupHeader } from '../_components/group-header'
import { EditSheet } from '../_components/edit/edit-sheet'
import { EditLockProvider } from '../_components/edit/edit-lock'
import { LiveActivityList, LiveBalances } from '../_components/edit/live'
import {
  ActivityPagesProvider,
  PagedLedgerEdit,
} from '../_components/activity-pages'
import { GroupWelcome } from '../_components/group-welcome'
import { GuestNudge } from '../_components/guest-prompt'
import { RememberGroup } from '../_components/remember-group'
import { GroupSettleEntry } from '../_components/settle/group-settle'
import { SettleSheet } from '../_components/settle/settle-sheet'
import {
  PendingSettlements,
  SettleNotice,
} from '../_components/settle/settle-status'
import type { SettleContext } from '@/lib/settlements/types'
import { SpendingBreakdown } from '../_components/spending-breakdown'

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

export default function GroupPage({
  params,
  searchParams,
}: PageProps<'/groups/[id]'>) {
  return (
    // At least a viewport tall, so the footer below starts under the fold
    // and doesn't jump when the dashboard streams in (#95).
    <main className="min-h-svh">
      <Suspense fallback={<DashboardSkeleton />}>
        <Dashboard params={params} searchParams={searchParams} />
      </Suspense>
    </main>
  )
}

async function Dashboard({
  params,
  searchParams,
}: Pick<PageProps<'/groups/[id]'>, 'params' | 'searchParams'>) {
  // Per request, never prerendered: it reads this visitor's session.
  await connection()
  // A UUID in any case names the same group; ids compare in lower case.
  const id = (await params).id.toLowerCase()
  // A malformed id is a 404 without a database round trip.
  if (!isUuid(id)) notFound()

  // RLS returns the group only to an active member: anyone else gets a
  // 404, the same as for a group that doesn't exist.
  const [dashboard, userId, locale, guest] = await Promise.all([
    loadDashboard(id),
    currentUserId(),
    pageLocale(),
    isGuest(),
  ])
  if (!dashboard || !userId) notFound()
  const { group, members, balances, activity } = dashboard

  // Filters (#14) narrow the activity list and the breakdown, never the
  // balances: those come only from the snapshot's balances, as unfiltered.
  const rawParams = await searchParams
  const query = toSearch(rawParams)
  const parsed = parseFilters(rawParams, {
    categories: dashboard.categories.map((c) => c.name),
    memberIds: members.map((m) => m.id),
  })
  const canonical = canonicalSearch(query.toString(), parsed.filters)
  if (canonical !== null) redirect(`/groups/${id}${canonical}`)
  const filters = effectiveFilters(parsed)
  const filtering = isFiltering(filters)
  const shown = filtering ? applyFilters(activity, filters) : activity
  const shownExpenses = shown.filter(
    (item): item is ExpenseItem => item.kind === 'expense',
  )
  const emptyMessage = filtering ? 'Nothing matches these filters.' : undefined
  // The list ships its first page only (#166); "Load more" asks for the
  // rest. Everything else on the page is over the whole ledger.
  const firstPage = activityPage(shown, {})
  const ledger = ledgerSummary(activity)
  // An ?edit= link (EDIT_PARAM in entry-provider.tsx) can name an expense
  // past the first page: the editor gets it from the whole snapshot.
  const editId = typeof rawParams.edit === 'string' ? rawParams.edit : null
  const pinned =
    (editId &&
      activity.find(
        (item): item is ExpenseItem =>
          item.kind === 'expense' && item.id === editId.toLowerCase(),
      )) ||
    null
  const memberNames = new Map(members.map((m) => [m.id, memberName(m)]))
  const you = members.find((m) => m.isYou)
  const ctx = you && entryContext(dashboard, userId, you.id, locale)
  // Payments need checked balances (one per member, summing to zero).
  const settleCtx =
    balances && settleContext(dashboard, userId, you?.id, locale)
  // The suggestions' "small balance" line (#123): read only when they show.
  const smallBalanceMinor = settleCtx
    ? await loadSmallBalanceThreshold(group.currency)
    : null

  // Source order is the reading order: your position first, then the
  // members, then activity, then the charts. From lg up, activity moves to the wide left
  // column beside them, and the add-expense form opens at the top of the
  // right column (below lg it slides up over the page instead).
  const page = (
    <>
      {/* The next sign-in on this device lands here (#51). */}
      <RememberGroup groupId={id} />
      <GroupHeader
        locale={locale}
        group={group}
        members={members}
        activity={activity}
        action={ctx && <AddExpenseButton />}
      />
      <GroupWelcome group={group} members={members} activity={activity} />
      {/* After a guest's third change: save the demo (#18 part C). */}
      {guest && <GuestNudge userId={userId} />}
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
          {ctx && <EditSheet />}
          <LiveBalances
            locale={locale}
            group={group}
            members={members}
            balances={balances}
            suggestions={settleCtx ? ledger : null}
            smallBalanceMinor={smallBalanceMinor}
          />
        </div>
        <div className="space-y-6 lg:col-start-1 lg:row-start-1">
          <section aria-labelledby="filters" className="space-y-2">
            <h2 id="filters" className="sr-only">
              Filters
            </h2>
            <FilterPanel
              categories={dashboard.categories.map((c) => c.name)}
              members={members.map((m) => ({
                id: m.id,
                name: memberLabel(m),
              }))}
              filters={parsed.filters}
              rangeError={parsed.rangeError}
              chips={filterChips(filters, memberNames).map((chip) => ({
                key: chip.key,
                label: chip.label,
                href: `/groups/${id}${withFilters(query.toString(), chip.without)}`,
              }))}
              clearHref={
                filtering || parsed.rangeError
                  ? `/groups/${id}${withFilters(query.toString(), DEFAULT_FILTERS)}`
                  : null
              }
              message={resultMessage(
                shownExpenses,
                group.currency,
                filtering ? describeFilters(filters, memberNames) : null,
                locale,
              )}
            />
          </section>
          {settleCtx && <PendingSettlements />}
          {ctx && <PendingExpenses />}
          <LiveActivityList
            locale={locale}
            group={group}
            members={members}
            filters={filters}
            emptyMessage={emptyMessage}
            exportHref={`/groups/${id}/export.csv${filtersToSearch(filters)}`}
          />
          <GroupCharts
            group={group}
            members={members}
            activity={activity}
            filters={toChartFilters(filters)}
          />
          <SpendingBreakdown
            locale={locale}
            group={group}
            expenses={shownExpenses}
            emptyMessage={emptyMessage ?? 'No expenses yet.'}
          />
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
  // The settle form sits INSIDE the edit provider: it reads the same
  // overlaid balances as the suggestions (GroupSettleEntry), so a pending
  // edit or delete never shows one cap in the form and another beside it.
  const withSettle = settleCtx ? (
    <GroupSettleEntry
      ctx={settleCtx}
      knownSettlementIds={firstPage.items
        .filter((item) => item.kind === 'settlement')
        .map((item) => item.id)}
      ledgerRevision={dashboard.ledgerRevision}
    >
      {page}
    </GroupSettleEntry>
  ) : (
    page
  )
  // Client components (the sheets, charts, suggestions) read the same
  // locale the server rendered with.
  return (
    <NumberLocaleProvider locale={locale}>
      <ActivityPagesProvider
        userId={userId}
        groupId={group.id}
        search={filtersToSearch(filters)}
        first={firstPage.items}
        hasMore={firstPage.hasMore}
        totals={activityTotals(shown)}
        ledgerRevision={dashboard.ledgerRevision}
      >
        <EditLockProvider>
          {ctx ? (
            <GroupExpenseEntry
              ctx={ctx}
              knownExpenseIds={firstPage.items
                .filter((item) => item.kind === 'expense')
                .map((item) => item.id)}
              ledgerRevision={dashboard.ledgerRevision}
            >
              <PagedLedgerEdit
                enabled={dashboard.ledgerEdit}
                ledger={ledger}
                pinned={pinned}
                balances={balances}
                ledgerRevision={dashboard.ledgerRevision}
              >
                {withSettle}
              </PagedLedgerEdit>
            </GroupExpenseEntry>
          ) : (
            withSettle
          )}
        </EditLockProvider>
      </ActivityPagesProvider>
    </NumberLocaleProvider>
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
  locale: string,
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
      name: memberName(m),
      order: m.sortOrder,
      removed: m.removed,
      net: balance.net,
    })
  }
  return {
    userId,
    groupId: dashboard.group.id,
    currency: dashboard.group.currency,
    locale,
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
  locale: string,
): EntryContext {
  return {
    userId,
    groupId: dashboard.group.id,
    currency: dashboard.group.currency,
    locale,
    meId,
    today: new Date().toISOString().slice(0, 10),
    members: dashboard.members.map((m) => ({
      id: m.id,
      name: memberName(m),
      order: m.sortOrder,
      active: !m.removed,
      avatar: { name: m.name, color: m.color },
      accountDeleted: m.accountDeleted,
    })),
    categories: dashboard.categories,
    splitTypes: dashboard.splitTypes,
    // Newest first; the current epoch is the newest rebase's (#20).
    currencyEpoch: dashboard.rebases[0]?.epoch ?? 0,
    rebases: dashboard.rebases.map(({ epoch, from, to, rate }) => ({
      epoch,
      from,
      to,
      rate,
    })),
  }
}

/** The request's query, repeated params kept (parseFilters drops them). */
function toSearch(
  params: Record<string, string | string[] | undefined>,
): URLSearchParams {
  const query = new URLSearchParams()
  for (const [key, value] of Object.entries(params)) {
    for (const v of Array.isArray(value) ? value : [value]) {
      if (v !== undefined) query.append(key, v)
    }
  }
  return query
}

/** "3 expenses, $123.45 · Food & Drink · paid by Alex" */
function resultMessage(
  expenses: readonly ExpenseItem[],
  currency: DashboardData['group']['currency'],
  description: string | null,
  locale: string,
): string {
  const n = expenses.length
  const count = `${n} expense${n === 1 ? '' : 's'}`
  const total = money(
    expenses.reduce((sum, e) => sum + e.groupAmount, 0n),
    currency,
    locale,
  )
  return description === null
    ? `All ${count}, ${total}`
    : `${count}, ${total} · ${description}`
}
