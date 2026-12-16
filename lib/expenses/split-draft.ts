/**
 * The form side of non-equal splits (#10): defaults when the method
 * changes, the live readout, plain messages and the preview. The checks
 * are split-contract.ts's (the server's), so a draft this accepts is one
 * save_expense accepts; this only adds what to say about it.
 */
import { allocate } from '@/lib/money/allocate'
import { minorUnits } from '@/lib/money/currencies'
import { amountToString, parseAmount } from '@/lib/money/decimal'
import { MoneyInputError } from '@/lib/money/errors'
import { formatMoney } from '@/lib/money/format'
import {
  PERCENT_PATTERN,
  equalWeights,
  percentToBasisPoints,
} from '@/lib/money/weights'
import { amountMinor, draftCurrency } from './draft'
import {
  SHARES_MAX,
  SplitError,
  splitWeights,
  type SplitRow,
  type SplitType,
} from './split-contract'
import type { PreviewShare } from './preview'
import type { Draft, EntryContext } from './types'

/** The participants, in member order: the order of p_participant_ids. */
export function participantsInOrder(draft: Draft, ctx: EntryContext) {
  const chosen = new Set(draft.participantIds)
  return ctx.members
    .filter((m) => chosen.has(m.id))
    .sort((a, b) => a.order - b.order || (a.id < b.id ? -1 : 1))
}

/** basis points → "33.33", "95", "0.5". */
export function percentText(bp: bigint): string {
  const sign = bp < 0n ? '-' : ''
  const abs = bp < 0n ? -bp : bp
  const fraction = String(abs % 100n)
    .padStart(2, '0')
    .replace(/0+$/, '')
  return `${sign}${abs / 100n}${fraction ? `.${fraction}` : ''}`
}

/**
 * A valid starting point for a method: one share each, an even split of
 * 100% (largest remainder, as allocate does), or the equal amounts when
 * there is an amount.
 */
export function splitDefaults(
  type: SplitType,
  draft: Draft,
  groupCtx: EntryContext,
): Record<string, string> {
  // Amounts are in the expense's own currency (#12).
  const ctx = { ...groupCtx, currency: draftCurrency(draft, groupCtx) }
  const members = participantsInOrder(draft, ctx)
  const parts = equalWeights(members.map((m) => ({ id: m.id, order: m.order })))
  const each = (f: (id: string) => string) =>
    Object.fromEntries(members.map((m) => [m.id, f(m.id)]))
  if (type === 'shares') return each(() => '1')
  if (members.length === 0 || type === 'equal') return each(() => '')
  if (type === 'percentage') {
    const bp = allocate(10000n, parts, draft.payerId)
    return each((id) => percentText(bp.get(id)!))
  }
  const total = amountMinor(draft, ctx)
  if (total === null) return each(() => '')
  const shares = allocate(total, parts, draft.payerId)
  return each((id) => amountToString(shares.get(id)!, ctx.currency))
}

export interface SplitState {
  /** The wire values, when the split is valid. */
  rows: SplitRow[] | null
  /** A message per participant whose value can't be read. */
  memberErrors: Record<string, string>
  /** The whole-split problem (totals), once every value reads. */
  summary: string | null
  /** The live allocated/remaining line. */
  readout: string
  preview: PreviewShare[] | null
}

/** An amount example the currency accepts: 12.50, 12.500, or 1250. */
function amountExample(ctx: EntryContext): string {
  const digits = minorUnits(ctx.currency)
  return digits === 0 ? '1250' : `12.${'50'.padEnd(digits, '0')}`
}

function message(type: Exclude<SplitType, 'equal'>, ctx: EntryContext): string {
  if (type === 'exact') return `Enter an amount like ${amountExample(ctx)}.`
  if (type === 'percentage') {
    return 'Use a percentage from 0 to 100, like 33.33 (at most 2 decimals).'
  }
  return `Use a whole number of shares from 0 to ${SHARES_MAX}.`
}

/** One typed value → its wire value, or null when it can't be read. */
function wireValue(
  type: Exclude<SplitType, 'equal'>,
  typed: string,
  ctx: EntryContext,
): string | null {
  const text = typed.trim() === '' ? '0' : typed.trim()
  if (type === 'exact') {
    try {
      return parseAmount(text, ctx.currency).toString()
    } catch (error) {
      if (error instanceof MoneyInputError) return null
      throw error
    }
  }
  if (type === 'percentage') {
    // Over 100% is this member's own error, as the server has it: the
    // totals message would otherwise blame the whole split.
    return PERCENT_PATTERN.test(text) && percentToBasisPoints(text) <= 10000n
      ? text
      : null
  }
  return /^\d{1,4}$/.test(text) && BigInt(text) <= SHARES_MAX
    ? String(BigInt(text))
    : null
}

export function splitState(draft: Draft, groupCtx: EntryContext): SplitState {
  // Amounts are in the expense's own currency (#12).
  const ctx = { ...groupCtx, currency: draftCurrency(draft, groupCtx) }
  const type = draft.splitType
  const members = participantsInOrder(draft, ctx)
  const empty = {
    rows: null,
    memberErrors: {},
    summary: null,
    readout: '',
    preview: null,
  }
  if (type === 'equal') return empty

  const memberErrors: Record<string, string> = {}
  const rows: SplitRow[] = []
  for (const m of members) {
    const value = wireValue(type, draft.splitInputs[m.id] ?? '', ctx)
    if (value === null) memberErrors[m.id] = message(type, ctx)
    // An unreadable value counts as 0 in the readout.
    rows.push({ id: m.id, order: m.order, value: value ?? '0' })
  }
  const total = amountMinor(draft, ctx)
  const money = (v: bigint) => formatMoney(v, ctx.currency)
  const sum = rows.reduce(
    (s, r) =>
      s +
      (type === 'percentage' ? percentToBasisPoints(r.value) : BigInt(r.value)),
    0n,
  )
  const gap = (left: bigint, fmt: (v: bigint) => string) =>
    left === 0n
      ? 'all allocated'
      : left > 0n
        ? `${fmt(left)} left`
        : `${fmt(-left)} too much`

  let readout: string
  if (type === 'exact') {
    readout =
      total === null
        ? `Allocated ${money(sum)}`
        : `Allocated ${money(sum)} of ${money(total)} · ${gap(total - sum, money)}`
  } else if (type === 'percentage') {
    const pct = (v: bigint) => `${percentText(v)}%`
    readout = `${pct(sum)} of 100% · ${gap(10000n - sum, pct)}`
  } else {
    readout = `${sum} ${sum === 1n ? 'share' : 'shares'} in total`
  }

  if (
    Object.keys(memberErrors).length > 0 ||
    members.length === 0 ||
    total === null
  ) {
    return { rows: null, memberErrors, summary: null, readout, preview: null }
  }
  try {
    const parts = splitWeights(type, total, rows)
    const shares = allocate(total, parts, draft.payerId)
    return {
      rows,
      memberErrors,
      summary: null,
      readout,
      preview: members.map((m) => ({
        memberId: m.id,
        minor: shares.get(m.id)!,
      })),
    }
  } catch (error) {
    if (!(error instanceof SplitError)) throw error
    const summary =
      error.code === 'EXACT_SUM_MISMATCH'
        ? `Amounts must add up to ${money(total)}. Currently: ${money(sum)}.`
        : error.code === 'PERCENT_NOT_100'
          ? `Percentages must add up to 100%. Currently: ${percentText(sum)}%.`
          : 'Give at least one person a share.'
    return { rows: null, memberErrors, summary, readout, preview: null }
  }
}
