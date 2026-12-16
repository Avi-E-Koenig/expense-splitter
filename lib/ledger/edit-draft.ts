/**
 * The pure parts of editing an expense (#11): the draft an expense opens
 * as, the members an edit may use, what blocks an edit for now, the
 * "balances will recompute" warning, and what a conflict would overwrite.
 */
import type { ActivityItem, ExpenseItem } from '@/lib/dashboard/rows'
import { isDay } from '@/lib/dashboard/filters'
import { formatDay, money } from '@/lib/dashboard/present'
import { amountToString } from '@/lib/money/decimal'
import { amountMinor } from '@/lib/expenses/draft'
import type { Draft, EntryContext } from '@/lib/expenses/types'

/**
 * Why this expense can't be edited (yet), or null when it can. Edits take
 * what save_expense takes: the group's currency and an equal split. A
 * foreign-currency or unequal expense waits for #12 / #10 rather than be
 * silently converted. Deleting is always possible.
 */
export function editBlock(
  item: ExpenseItem,
  ctx: Pick<EntryContext, 'currency'>,
): string | null {
  if (item.version === null) return 'Editing is not available yet.'
  if (item.currency !== ctx.currency) {
    return `This expense is in ${item.currency}; editing other currencies comes with multi-currency support.`
  }
  if (item.splitType !== 'equal') {
    return 'This expense has an unequal split; editing those comes with custom splits.'
  }
  return null
}

/**
 * The form's context for editing this expense: a member removed since
 * stays selectable if they are already on it (as payer or participant).
 * update_expense accepts them; a removed member not on it stays out.
 */
export function editContext(
  ctx: EntryContext,
  item: ExpenseItem,
): EntryContext {
  const onIt = new Set([item.payerId, ...item.splits.map((s) => s.memberId)])
  return {
    ...ctx,
    members: ctx.members.map((m) =>
      m.active || !onIt.has(m.id) ? m : { ...m, active: true },
    ),
  }
}

/** The draft an expense opens as (its category found by name). */
export function draftFromExpense(item: ExpenseItem, ctx: EntryContext): Draft {
  const category = ctx.categories.find((c) => c.name === item.category.name)
  return {
    amount: amountToString(item.amount, item.currency),
    description: item.description,
    payerId: item.payerId,
    participantIds: item.splits.map((s) => s.memberId),
    occurredOn: item.occurredOn,
    categoryId: category?.id ?? '',
    notes: item.notes ?? '',
    splitType: 'equal',
    splitInputs: {},
  }
}

/**
 * Settlements recorded after this expense: editing or deleting it changes
 * balances those settlements were based on.
 */
export function settledSince(
  item: ExpenseItem,
  activity: readonly ActivityItem[],
): number {
  return activity.filter(
    (a) => a.kind === 'settlement' && a.createdAt > item.createdAt,
  ).length
}

export interface FieldChange {
  label: string
  /** The value saved now (someone else's), which "Save mine" overwrites. */
  latest: string
  /** What this form would save. */
  mine: string
}

/**
 * The fields where the server's latest version differs from what this
 * form would save: exactly what "Save mine anyway" overwrites.
 */
export function conflictChanges(
  latest: ExpenseItem,
  draft: Draft,
  ctx: EntryContext,
): FieldChange[] {
  const name = (id: string) =>
    ctx.members.find((m) => m.id === id)?.name ?? 'Unknown member'
  const people = (ids: readonly string[]) =>
    ctx.members
      .filter((m) => ids.includes(m.id))
      .map((m) => m.name)
      .join(', ')
  const category = (id: string) =>
    ctx.categories.find((c) => c.id === id)?.name ?? ''
  // The form may hold anything mid-edit: never format what isn't a day.
  const day = (d: string) => (isDay(d) ? formatDay(d) : d.trim())
  const mineMinor = amountMinor(draft, ctx)
  const rows: [string, string, string][] = [
    [
      'Amount',
      money(latest.amount, latest.currency),
      mineMinor === null ? draft.amount.trim() : money(mineMinor, ctx.currency),
    ],
    ['Description', latest.description, draft.description.trim()],
    ['Paid by', name(latest.payerId), name(draft.payerId)],
    [
      'Split between',
      people(latest.splits.map((s) => s.memberId)),
      people(draft.participantIds),
    ],
    ['Date', day(latest.occurredOn), day(draft.occurredOn)],
    ['Category', latest.category.name, category(draft.categoryId)],
    ['Notes', latest.notes ?? '', draft.notes.trim()],
  ]
  return rows
    .filter(([, a, b]) => a !== b)
    .map(([label, latestValue, mine]) => ({
      label,
      latest: latestValue === '' ? '(none)' : latestValue,
      mine: mine === '' ? '(none)' : mine,
    }))
}
