/**
 * The form's draft: defaults, client-side checks and the RPC request.
 *
 * The client checks only to give fast, specific messages; save_expense
 * re-checks everything (it is the authority). The messages here and in
 * outcome.ts say the same thing for the same problem.
 */
import { amountToString, parseAmount } from '@/lib/money/decimal'
import { MoneyInputError } from '@/lib/money/errors'
import { canonicalSplit, splitArgs } from './split-contract'
import { participantsInOrder, splitState } from './split-draft'
import type { Draft, DraftField, EntryContext, SaveExpenseArgs } from './types'

export const DESCRIPTION_MAX = 120
export const NOTES_MAX = 1000

/**
 * Defaults: you paid, everyone active except a deleted account (#28: still
 * choosable, never pre-ticked), today, the last category used. An edit
 * starts from the expense's own participants instead.
 */
export function defaultDraft(
  ctx: EntryContext,
  lastCategoryId: string | null,
): Draft {
  const other =
    ctx.categories.find((c) => c.name === 'Other') ?? ctx.categories[0]
  return {
    amount: '',
    description: '',
    payerId: ctx.meId,
    participantIds: ctx.members
      .filter((m) => m.active && !m.accountDeleted)
      .map((m) => m.id),
    occurredOn: ctx.today,
    // Only a category the group still has; otherwise Other.
    categoryId:
      (lastCategoryId &&
        ctx.categories.some((c) => c.id === lastCategoryId) &&
        lastCategoryId) ||
      other?.id ||
      '',
    notes: '',
    splitType: 'equal',
    splitInputs: {},
  }
}

/** Amount text → minor units, or null while it isn't a valid amount. */
export function amountMinor(draft: Draft, ctx: EntryContext): bigint | null {
  try {
    const minor = parseAmount(draft.amount.trim(), ctx.currency)
    return minor > 0n ? minor : null
  } catch (error) {
    if (error instanceof MoneyInputError) return null
    throw error
  }
}

function amountMessage(draft: Draft, ctx: EntryContext): string | null {
  const text = draft.amount.trim()
  if (text === '') return 'Enter an amount.'
  try {
    const minor = parseAmount(text, ctx.currency)
    return minor > 0n ? null : 'The amount must be more than zero.'
  } catch (error) {
    if (!(error instanceof MoneyInputError)) throw error
    switch (error.code) {
      case 'TOO_MANY_DECIMALS':
        return ctx.currency === 'JPY' || ctx.currency === 'KRW'
          ? `${ctx.currency} has no decimals.`
          : 'Too many decimal places.'
      case 'AMOUNT_OUT_OF_RANGE':
        return 'That amount is too large.'
      case 'NEGATIVE_NOT_ALLOWED':
        return 'The amount must be more than zero.'
      default:
        return 'Enter an amount like 12.50.'
    }
  }
}

export type FieldErrors = Partial<Record<DraftField, string>>

/** Every problem the client can see, by field; empty when it can save. */
export function validateDraft(draft: Draft, ctx: EntryContext): FieldErrors {
  const errors: FieldErrors = {}
  const amount = amountMessage(draft, ctx)
  if (amount) errors.amount = amount

  const description = draft.description.trim()
  if (description === '') errors.description = 'Add a description.'
  else if (description.length > DESCRIPTION_MAX) {
    errors.description = `Keep the description under ${DESCRIPTION_MAX + 1} characters.`
  }

  const active = new Set(ctx.members.filter((m) => m.active).map((m) => m.id))
  if (!active.has(draft.payerId)) errors.payerId = 'Choose who paid.'
  if (draft.participantIds.length === 0) {
    errors.participantIds = 'Pick at least one person to split with.'
  } else if (draft.participantIds.some((id) => !active.has(id))) {
    errors.participantIds = 'Someone you picked is no longer in the group.'
  }

  if (draft.splitType !== 'equal' && !errors.participantIds) {
    if (!(ctx.splitTypes ?? ['equal']).includes(draft.splitType)) {
      errors.split = "This group can't split that way yet."
    } else if (!errors.amount) {
      const split = splitState(draft, ctx)
      if (Object.keys(split.memberErrors).length > 0) {
        errors.split = 'Check the highlighted values.'
      } else if (split.summary) errors.split = split.summary
    }
  }

  if (!/^\d{4}-\d{2}-\d{2}$/.test(draft.occurredOn)) {
    errors.occurredOn = 'Choose a date.'
  } else if (draft.occurredOn < '0001-01-01' || draft.occurredOn > ctx.today) {
    errors.occurredOn = "The date can't be in the future."
  }

  if (!ctx.categories.some((c) => c.id === draft.categoryId)) {
    errors.categoryId = 'Choose a category.'
  }
  if (draft.notes.trim().length > NOTES_MAX) {
    errors.notes = `Keep notes under ${NOTES_MAX + 1} characters.`
  }
  return errors
}

/** The fields in the order the form shows them: first error gets focus. */
export const FIELD_ORDER: DraftField[] = [
  'amount',
  'description',
  'payerId',
  'participantIds',
  'split',
  'occurredOn',
  'categoryId',
  'notes',
]

export function firstErrorField(errors: FieldErrors): DraftField | null {
  return FIELD_ORDER.find((f) => errors[f]) ?? null
}

/**
 * The RPC request for a valid draft. Participants in the group's member
 * order (stable, and the server sorts them anyway for the hash).
 */
export function toRequest(
  draft: Draft,
  ctx: EntryContext,
  requestId: string,
): SaveExpenseArgs {
  const minor = amountMinor(draft, ctx)
  if (minor === null)
    throw new Error('toRequest: the draft has no valid amount')
  const participants = participantsInOrder(draft, ctx)
  const notes = draft.notes.trim()
  let split = {}
  if (draft.splitType !== 'equal') {
    const rows = splitState(draft, ctx).rows
    if (rows === null) throw new Error('toRequest: the split is not valid')
    split = splitArgs(draft.splitType, rows)
  }
  return {
    p_group_id: ctx.groupId,
    p_request_id: requestId,
    p_amount_minor: minor.toString(),
    p_currency: ctx.currency,
    p_payer_member_id: draft.payerId,
    p_participant_ids: participants.map((m) => m.id),
    p_occurred_on: draft.occurredOn,
    p_category_id: draft.categoryId,
    p_description: draft.description.trim(),
    p_notes: notes === '' ? null : notes,
    ...split,
  }
}

/**
 * The payload without its request id, as one string: two requests with the
 * same fingerprint are the same save. Used to tell "retry" from "changed".
 */
export function fingerprint(args: SaveExpenseArgs): string {
  // The server's hash: uuid-sorted pairs, each value as its integer weight
  // (#10), so "33.3" and "33.30" are the same save.
  let split: ReturnType<typeof canonicalSplit>
  try {
    split = canonicalSplit(
      args.p_split_type ?? 'equal',
      args.p_participant_ids,
      args.p_split_values ?? [],
    )
  } catch {
    // A request the server would refuse matches only itself.
    return JSON.stringify({ ...args, p_request_id: null })
  }
  return JSON.stringify({
    ...args,
    p_request_id: null,
    p_participant_ids: split.participants,
    p_split_values: args.p_split_values ? split.split_values : null,
  })
}

/** The draft a stored request came from (to restore an unconfirmed save). */
export function draftFromRequest(
  args: SaveExpenseArgs,
  ctx: EntryContext,
): Draft {
  return {
    amount: amountToString(BigInt(args.p_amount_minor), ctx.currency),
    description: args.p_description,
    payerId: args.p_payer_member_id,
    participantIds: [...args.p_participant_ids],
    occurredOn: args.p_occurred_on,
    categoryId: args.p_category_id,
    notes: args.p_notes ?? '',
    splitType: args.p_split_type ?? 'equal',
    splitInputs: Object.fromEntries(
      (args.p_split_values ?? []).map((v, i) => [
        args.p_participant_ids[i],
        args.p_split_type === 'exact'
          ? amountToString(BigInt(v), ctx.currency)
          : v,
      ]),
    ),
  }
}
