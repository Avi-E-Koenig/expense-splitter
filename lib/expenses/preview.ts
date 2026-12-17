/**
 * The live preview: each participant's share, computed in the browser with
 * the same allocate the database ports (#6), so it normally matches the
 * saved result exactly. The server still decides; reconcile.ts shows any
 * difference after the save.
 */
import { allocate } from '@/lib/money/allocate'
import { equalWeights } from '@/lib/money/weights'
import { amountMinor } from './draft'
import { SplitError, splitWeights } from './split-contract'
import { participantsInOrder, splitState } from './split-draft'
import type { Draft, EntryContext, SavedExpense } from './types'

export interface PreviewShare {
  memberId: string
  minor: bigint
}

/**
 * Shares in member order, or null while the draft can't be split (no valid
 * amount, nobody picked, someone no longer active).
 */
export function equalPreview(
  draft: Draft,
  ctx: EntryContext,
): PreviewShare[] | null {
  const total = amountMinor(draft, ctx)
  if (total === null) return null
  const chosen = new Set(draft.participantIds)
  const members = ctx.members
    .filter((m) => chosen.has(m.id))
    .sort((a, b) => a.order - b.order || (a.id < b.id ? -1 : 1))
  if (members.length === 0 || members.length !== chosen.size) return null
  if (members.some((m) => !m.active)) return null
  const shares = allocate(
    total,
    equalWeights(members.map((m) => ({ id: m.id, order: m.order }))),
    draft.payerId,
  )
  return members.map((m) => ({ memberId: m.id, minor: shares.get(m.id)! }))
}

/** The preview for the draft's split method (#10: non-equal too). */
export function draftPreview(
  draft: Draft,
  ctx: EntryContext,
): PreviewShare[] | null {
  return draft.splitType === 'equal'
    ? equalPreview(draft, ctx)
    : splitState(draft, ctx).preview
}

/**
 * What each participant owes of `converted` (the amount in the group
 * currency, #165): allocated by the same weights as the shares, never
 * derived from them (docs/fx.md §3 Allocation), as the write RPCs do. In
 * member order; null while the draft can't be split.
 */
export function owedPreview(
  draft: Draft,
  ctx: EntryContext,
  converted: bigint,
): PreviewShare[] | null {
  const total = amountMinor(draft, ctx)
  if (total === null || draft.participantIds.length === 0) return null
  const members = participantsInOrder(draft, ctx)
  if (members.length !== new Set(draft.participantIds).size) return null
  if (members.some((m) => !m.active)) return null
  let parts
  if (draft.splitType === 'equal') {
    parts = equalWeights(members.map((m) => ({ id: m.id, order: m.order })))
  } else {
    const rows = splitState(draft, ctx).rows
    if (rows === null) return null
    try {
      parts = splitWeights(draft.splitType, total, rows)
    } catch (error) {
      if (error instanceof SplitError) return null
      throw error
    }
  }
  const owed = allocate(converted, parts, draft.payerId)
  return members.map((m) => ({ memberId: m.id, minor: owed.get(m.id)! }))
}

export interface ShareDifference {
  memberId: string
  previewed: bigint | null
  saved: bigint | null
}

/**
 * Where the saved shares differ from the preview the user saw. Empty when
 * they agree (the normal case).
 */
export function previewDifferences(
  preview: readonly PreviewShare[] | null,
  saved: SavedExpense,
): ShareDifference[] {
  const before = new Map((preview ?? []).map((s) => [s.memberId, s.minor]))
  const after = new Map(
    saved.shares.map((s) => [s.member_id, BigInt(s.share_minor)]),
  )
  const ids = [...new Set([...before.keys(), ...after.keys()])]
  return ids
    .map((id) => ({
      memberId: id,
      previewed: before.get(id) ?? null,
      saved: after.get(id) ?? null,
    }))
    .filter((d) => d.previewed !== d.saved)
}
