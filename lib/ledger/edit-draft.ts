/**
 * The pure parts of editing an expense (#11): the draft an expense opens
 * as, the members an edit may use, what blocks an edit for now, the
 * "balances will recompute" warning, and what a conflict would overwrite.
 */
import type { ExpenseItem } from '@/lib/dashboard/rows'
import { isDay } from '@/lib/dashboard/filters'
import { formatDay, money } from '@/lib/dashboard/present'
import { amountToString } from '@/lib/money/decimal'
import { amountMinor } from '@/lib/expenses/draft'
import {
  splitInputFromSnapshot,
  type SplitType,
} from '@/lib/expenses/split-contract'
import { participantsInOrder } from '@/lib/expenses/split-draft'
import type { Draft, EntryContext } from '@/lib/expenses/types'
import { SPLIT_NOT_EDITABLE_MESSAGE } from './edit-contract'

/** Edit is offered, disabled, with this when the split type isn't editable. */
export const SPLIT_TYPE_BLOCK = 'Only equal splits can be edited for now.'
/** As update_expense's SPLIT_TYPE_NOT_EDITABLE: an unreadable stored split. */
const SPLIT_NOT_EDITABLE = SPLIT_NOT_EDITABLE_MESSAGE

/**
 * Why this expense can't be edited (yet), or null when it can. Edits take
 * the group's currency only: a foreign-currency expense keeps its saved
 * rate, and editing it (and any currency change across a group-currency
 * rebase) waits for #20 rather than be silently repriced. And a split
 * type the server lists in capabilities.split_types (equal always). A
 * stored split the form can't show as typed is blocked too, rather than
 * opened with values it would silently change. Deleting is always
 * possible.
 */
export function editBlock(
  item: ExpenseItem,
  ctx: Pick<EntryContext, 'currency' | 'splitTypes'>,
): string | null {
  if (item.currency !== ctx.currency) {
    return `This expense is in ${item.currency}. Editing expenses in another currency isn't available yet; you can delete it and add it again.`
  }
  if (
    item.splitType !== 'equal' &&
    !(ctx.splitTypes ?? ['equal']).includes(item.splitType)
  ) {
    return SPLIT_TYPE_BLOCK
  }
  if (splitInputsOf(item) === null) return SPLIT_NOT_EDITABLE
  return null
}

/**
 * The form's per-member split inputs for a stored expense ({} for equal),
 * or null when any stored input_value can't be what the form produced.
 */
export function splitInputsOf(
  item: ExpenseItem,
): Record<string, string> | null {
  if (item.splitType === 'equal') return {}
  const inputs: Record<string, string> = {}
  for (const s of item.splits) {
    const text = splitInputFromSnapshot(
      item.splitType,
      s.inputValue ?? null,
      item.currency,
    )
    if (text === null) return null
    inputs[s.memberId] = text
  }
  return inputs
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
    splitType: item.splitType,
    // editBlock refuses an unreadable split before the form opens.
    splitInputs: splitInputsOf(item) ?? {},
  }
}

/**
 * Settlements recorded after this expense: editing or deleting it changes
 * balances those settlements were based on. `settlementTimes`: every
 * settlement's created_at in the whole ledger (activity-page.ts
 * ledgerSummary; the list may hold only some of them, #166).
 */
export function settledSince(
  item: ExpenseItem,
  settlementTimes: readonly string[],
): number {
  return settlementTimes.filter((t) => t > item.createdAt).length
}

const SPLIT_LABEL: Record<Exclude<SplitType, 'equal'>, string> = {
  exact: 'Exact amounts',
  percentage: 'Percentages',
  shares: 'Shares',
}
const SPLIT_UNIT: Record<Exclude<SplitType, 'equal'>, string> = {
  exact: '',
  percentage: '%',
  shares: ' shares',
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
  /** The page's number locale (#27); the app default without one. */
  locale?: string,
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
  // In member order, as the form lists them; each value as the form shows
  // a stored one, so "50" and "50.0" aren't a difference.
  const split = (
    type: SplitType,
    ids: readonly string[],
    value: (id: string) => string,
  ) => {
    if (type === 'equal') return 'Equally'
    const members = participantsInOrder(
      { ...draft, participantIds: [...ids] },
      ctx,
    )
    return `${SPLIT_LABEL[type]}: ${members
      .map((m) => `${m.name} ${value(m.id)}${SPLIT_UNIT[type]}`)
      .join(', ')}`
  }
  const latestInputs = splitInputsOf(latest) ?? {}
  const shown = (raw: string | undefined) => {
    const typed = (raw ?? '').trim()
    return splitInputFromSnapshot(draft.splitType, typed, ctx.currency) ?? typed
  }
  const rows: [string, string, string][] = [
    [
      'Amount',
      money(latest.amount, latest.currency, locale),
      mineMinor === null
        ? draft.amount.trim()
        : money(mineMinor, ctx.currency, locale),
    ],
    ['Description', latest.description, draft.description.trim()],
    ['Paid by', name(latest.payerId), name(draft.payerId)],
    [
      'Split between',
      people(latest.splits.map((s) => s.memberId)),
      people(draft.participantIds),
    ],
    [
      'Split',
      split(
        latest.splitType,
        latest.splits.map((s) => s.memberId),
        (id) => latestInputs[id] ?? '',
      ),
      split(draft.splitType, draft.participantIds, (id) =>
        shown(draft.splitInputs[id]),
      ),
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
