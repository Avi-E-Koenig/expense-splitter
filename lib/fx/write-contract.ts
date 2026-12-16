/**
 * The FX part of the write RPCs' wire contract (docs/fx.md §5):
 * save_expense, update_expense and record_settlement.
 *
 * - In: one optional argument, `p_manual_rate`, the rate as typed
 *   ("1 currency = rate group currency"). Sent only when the member typed
 *   one; the RPC validates it with the manual-entry rule (the form's
 *   lib/fx/manual.ts) and decides everything else itself: the source, the
 *   market rate, the converted amounts. There is no parameter to forge.
 * - Out: the authoritative rate, its source, the provider time and the
 *   stale-at-save flag. A receipt stored before #12's write RPCs has none
 *   of the four (a replay returns it as stored), so they are all present
 *   or all absent, never partly.
 */
import { MoneyInputError } from '../money/errors'
import { parseDecimal } from '../money/decimal'

export type FxSource = 'market' | 'manual' | 'seed'

/** The optional argument every FX-aware write takes. */
export interface ManualRateArg {
  p_manual_rate?: string
}

/** What a write answers about its rate (absent on a legacy replay). */
export interface WriteFx {
  /** Stored domain: > 0, ≤ 1e9, at most 12 decimals, canonical text. */
  fx_rate: string
  fx_source: FxSource
  /** The market snapshot's provider time; null for identity or manual. */
  fx_provider_ts: string | null
  /** The market pair was stale when used (always false for manual). */
  fx_stale_at_save: boolean
}

const FX_KEYS = [
  'fx_rate',
  'fx_source',
  'fx_provider_ts',
  'fx_stale_at_save',
] as const

/**
 * How many keys the manual-rate argument takes in an action's arguments:
 * 0 (absent), 1 (a string), or null (present but not a string). The RPC
 * checks the grammar; this only guarantees the shape.
 */
export function manualRateArgShape(a: Record<string, unknown>): 0 | 1 | null {
  if (!Object.hasOwn(a, 'p_manual_rate')) return 0
  return typeof a.p_manual_rate === 'string' ? 1 : null
}

/** A rate in the stored domain: > 0, ≤ 1e9, at most 12 decimals. */
export function isStoredRate(v: unknown): v is string {
  if (typeof v !== 'string') return false
  try {
    const { coefficient, scale } = parseDecimal(v, {
      maxScale: 12,
      allowNegative: false,
    })
    return (
      coefficient > 0n && coefficient * 10n ** BigInt(12 - scale) <= 10n ** 21n
    )
  } catch (e) {
    if (e instanceof MoneyInputError) return false
    throw e
  }
}

/**
 * A write's FX fields: all four well-formed, or none at all (a receipt
 * from before #12). A manual or identity rate carries no provider time
 * and is never stale.
 */
export function hasValidFx(r: Record<string, unknown>): boolean {
  const present = FX_KEYS.filter((k) => Object.hasOwn(r, k)).length
  if (present === 0) return true
  if (present !== FX_KEYS.length) return false
  const ts = r.fx_provider_ts
  const source = r.fx_source
  return (
    isStoredRate(r.fx_rate) &&
    (source === 'market' || source === 'manual' || source === 'seed') &&
    (ts === null ||
      (typeof ts === 'string' && !Number.isNaN(Date.parse(ts)))) &&
    typeof r.fx_stale_at_save === 'boolean' &&
    (!r.fx_stale_at_save || (source === 'market' && ts !== null))
  )
}
