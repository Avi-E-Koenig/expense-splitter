/**
 * The entry forms' view of a rate (docs/fx.md §7): the market pair that
 * `fx_pair` returns (the write RPCs resolve with the same function, so the
 * preview and the write agree), or a manual rate the member typed.
 *
 * Pure: the forms fetch the pair (app/groups/[id]/fx-actions.ts) and pass
 * it in with the time it was judged at, so these need no clock.
 *
 * Money stays exact: rates are decimal strings parsed to fractions, amounts
 * bigint minor units, and a converted amount is rounded once, half-even
 * (lib/money/convert.ts, money.convert's TS twin).
 */
import {
  convertMinor,
  minorUnitFactor,
  multiplyRates,
  roundHalfEven,
  type Rational,
} from '../money/convert'
import { MAX_ABS_AMOUNT_MINOR, parseDecimal } from '../money/decimal'
import { MoneyInputError } from '../money/errors'
import type { CurrencyCode } from '../money/currencies'
import { isFarFrom, validateManualRate } from './manual'
import { rateStatus } from './policy'
import { isStoredRate, type FxSource } from './write-contract'

/** fx_pair's answer for a foreign pair, parsed. */
export interface FxQuote {
  /** Stored domain (> 0, ≤ 1e9, ≤ 12 decimals): "1 from = rate to". */
  rate: string
  providerUpdatedAt: Date
  nextUpdateAt: Date
}

/** What the form knows about the market pair it needs. */
export type QuoteState =
  | { kind: 'loading' }
  /** The read failed (offline, a 5xx): the save resolves the rate anyway. */
  | { kind: 'error' }
  /** fx_pair had nothing: a manual rate is required. */
  | { kind: 'missing' }
  | { kind: 'ready'; quote: FxQuote; checkedAt: Date }

/**
 * fx_pair's JSON for a foreign pair → FxQuote, or null when it has none or
 * the answer is malformed (treated as no market rate, never trusted).
 */
export function parseFxPair(value: unknown): FxQuote | null {
  if (!value || typeof value !== 'object') return null
  const v = value as Record<string, unknown>
  if (!isStoredRate(v.rate)) return null
  const time = (x: unknown) => {
    if (typeof x !== 'string') return null
    const ms = Date.parse(x)
    return Number.isNaN(ms) ? null : new Date(ms)
  }
  const providerUpdatedAt = time(v.provider_updated_at)
  const nextUpdateAt = time(v.next_update_at)
  if (!providerUpdatedAt || !nextUpdateAt) return null
  return { rate: v.rate, providerUpdatedAt, nextUpdateAt }
}

/**
 * A rate in the stored domain as an exact fraction. Not parseRate: that is
 * the manual-entry rule (< 1e9), and a server rate may be exactly 1e9
 * (docs/fx.md §3, Rate domains).
 */
export function storedRate(text: string): Rational {
  if (!isStoredRate(text)) throw new MoneyInputError('RATE_NOT_POSITIVE')
  const { coefficient, scale } = parseDecimal(text, {
    maxScale: 12,
    allowNegative: false,
  })
  return { num: coefficient, den: 10n ** BigInt(scale) }
}

/**
 * `minor` FROM converted to TO at `rate` (stored-domain text), rounded
 * once, half-even. null when the result leaves one transaction's range.
 */
export function convertAt(
  minor: bigint,
  rate: string,
  from: CurrencyCode,
  to: CurrencyCode,
): bigint | null {
  try {
    return convertMinor(minor, storedRate(rate), from, to)
  } catch (error) {
    if (error instanceof MoneyInputError) return null
    throw error
  }
}

/**
 * True when no positive payment in `from` converts to a positive amount
 * within `cap` (group minor units, > 0) at `rate` (docs/fx.md §6, the
 * RPC's NO_PAYMENT_FITS): the largest x in [1, one transaction's max] with
 * conv(x) ≤ cap doesn't exist or converts to 0. Exact, unchecked
 * conversion (money.convert_exact) and a binary search over x, as
 * money.max_original does: conv is non-decreasing in x.
 */
export function noPaymentFits(
  cap: bigint,
  rate: string,
  from: CurrencyCode,
  to: CurrencyCode,
): boolean {
  const f = minorUnitFactor(storedRate(rate), from, to)
  const conv = (x: bigint) => roundHalfEven(x * f.num, f.den)
  let lo = 0n // conv(lo) ≤ cap (conv(0) = 0)
  let hi = MAX_ABS_AMOUNT_MINOR + 1n // beyond the range
  while (hi - lo > 1n) {
    const mid = (lo + hi) / 2n
    if (conv(mid) <= cap) lo = mid
    else hi = mid
  }
  return lo === 0n || conv(lo) === 0n
}

/** What a typed manual rate's refusal says, by lib/money's code. */
export function manualRateMessage(code: string | null | undefined): string {
  switch (code) {
    case 'TOO_MANY_DECIMALS':
      return 'A rate can have at most 12 decimal places.'
    case 'TOO_LONG':
      return 'That rate is too large: at most 9 digits before the decimal point.'
    case 'RATE_NOT_POSITIVE':
      return 'The rate must be more than zero.'
    default:
      return 'Enter a rate like 0.0067: digits, with an optional decimal point.'
  }
}

/**
 * An edited expense's saved rate (#165, docs/fx.md §5 "Edits"): kept by
 * update_expense while the expense stays in `currency` and no manual rate
 * is sent, whatever the cache holds now. `quote` is the group currency it
 * was saved against: after a rebase (#20) it is a former one, and the
 * amount is converted on from there at read time (§9).
 */
export interface KeptRate {
  currency: CurrencyCode
  /** Stored domain: 1 currency = rate quote. */
  rate: string
  quote: CurrencyCode
  source: FxSource | null
  /** The market snapshot's provider time, for a market rate. */
  providerTs: string | null
  staleAtSave: boolean
  /**
   * 1 quote = onward × today's group currency: the rebases since the
   * expense's epoch, multiplied (#20, docs/fx.md §9). Exactly 1/1 when
   * saved at the current epoch, which alone allows a direct conversion
   * (matching currency codes don't: USD→EUR→USD composes). null when it
   * can't be known (an older read, a rebase missing from the list).
   */
  onward: Rational | null
  /**
   * Saved at today's epoch: the only case a kept rate converts directly.
   * Decided by the epochs, never by the onward product (an exact
   * reciprocal round trip, USD→EUR 0.8 then 1.25, multiplies to 1 and is
   * still a currency change, #173).
   */
  sameEpoch: boolean
}

const ONE: Rational = { num: 1n, den: 1n }

/**
 * The composed rate from `fromEpoch` to `toEpoch` (#20): the product of
 * each later rebase's rate, exact. 1/1 for the same epoch; null when a
 * step is missing from `rebases` or malformed.
 */
export function onwardRate(
  rebases: readonly { epoch: number; rate: string }[],
  fromEpoch: number,
  toEpoch: number,
): Rational | null {
  if (fromEpoch === toEpoch) return ONE
  if (fromEpoch > toEpoch) return null
  let rate = ONE
  for (let e = fromEpoch + 1; e <= toEpoch; e++) {
    const step = rebases.find((r) => r.epoch === e)
    if (!step || !isStoredRate(step.rate)) return null
    rate = multiplyRates(rate, storedRate(step.rate))
  }
  return rate
}

/**
 * A kept rate converts straight into today's group currency only when it
 * was saved at today's epoch.
 */
export function keptIsDirect(kept: KeptRate, to: CurrencyCode): boolean {
  return kept.quote === to && kept.sameEpoch
}

/** The rate a foreign entry would use, and how the form should show it. */
export type RateView =
  /** The group's own currency: no rate at all. */
  | { kind: 'identity' }
  | {
      kind: 'foreign'
      quote: QuoteState
      /**
       * fresh or stale market pair; missing when there is none; kept: an
       * edit keeps its saved rate (`kept`), the market pair is only shown
       * against a typed one.
       */
      status: 'fresh' | 'stale' | 'missing' | 'unknown' | 'kept'
      /**
       * An edit's saved rate for this currency: in use when status is
       * kept, else what clearing the typed rate goes back to.
       */
      kept?: KeptRate
      /** The typed rate, if any, and its problem. */
      manual: {
        text: string
        /** Canonical text, when valid. */
        canonical: string | null
        error: string | null
        /** Beyond 0.01×–100× of the market rate (a warning, not a block). */
        farFromMarket: boolean
      } | null
      /**
       * The rate a save would use now, against the group currency: manual
       * if typed and valid, else the kept one (null when it is against a
       * former group currency), else market.
       */
      rate: string | null
      /**
       * The amount in today's group currency, when known: at that rate,
       * or (a kept rate from an earlier epoch) converted at the saved rate,
       * then composed through the rebases since, rounded once more, as the
       * server does (docs/fx.md §9).
       */
      converted: bigint | null
      /**
       * A kept rate from an earlier epoch: the amount in its own quote
       * currency at that epoch (what update_expense stores), else absent.
       */
      stored?: bigint | null
    }

/**
 * The form's rate view for `minor` (null while the amount isn't valid) in
 * `from`, for a group in `to`. `kept`: an edited expense's saved rate,
 * used while `from` is still its currency and nothing is typed.
 */
export function rateView(input: {
  from: CurrencyCode
  to: CurrencyCode
  minor: bigint | null
  manualText: string
  quote: QuoteState
  kept?: KeptRate
}): RateView {
  const { from, to, minor, quote } = input
  if (from === to) return { kind: 'identity' }
  const market = quote.kind === 'ready' ? quote.quote.rate : null
  // The saved rate applies to its own currency only: another currency
  // (or back to the group's) is resolved afresh by the server.
  const saved = input.kept?.currency === from ? input.kept : undefined
  const kept = input.manualText === '' ? saved : undefined
  if (kept) {
    if (keptIsDirect(kept, to)) {
      return {
        kind: 'foreign',
        quote,
        status: 'kept',
        kept,
        manual: null,
        rate: kept.rate,
        converted:
          minor !== null ? convertAt(minor, kept.rate, from, to) : null,
      }
    }
    // Saved at an earlier epoch (#20): there is no rate to today's
    // currency. Stored at the saved rate in its own quote currency, then
    // composed onward: two roundings, as update_expense and the read do.
    const stored =
      minor !== null ? convertAt(minor, kept.rate, from, kept.quote) : null
    let converted: bigint | null = null
    if (stored !== null && kept.onward !== null) {
      try {
        converted = convertMinor(stored, kept.onward, kept.quote, to)
      } catch (error) {
        if (!(error instanceof MoneyInputError)) throw error
      }
    }
    return {
      kind: 'foreign',
      quote,
      status: 'kept',
      kept,
      manual: null,
      rate: null,
      converted,
      stored,
    }
  }
  const status =
    quote.kind === 'ready'
      ? rateStatus(quote.quote, quote.checkedAt) === 'fresh'
        ? 'fresh'
        : 'stale'
      : quote.kind === 'missing'
        ? 'missing'
        : 'unknown'
  // Validated as typed: " 0.5 " is refused here as by the RPC (§3); only
  // an empty field means "no manual rate".
  const text = input.manualText
  let manual: Extract<RateView, { kind: 'foreign' }>['manual'] = null
  if (text !== '') {
    try {
      const valid = validateManualRate(text)
      manual = {
        text,
        canonical: valid.text,
        error: null,
        farFromMarket:
          market !== null && isFarFrom(valid.rate, storedRate(market)),
      }
    } catch (error) {
      if (!(error instanceof MoneyInputError)) throw error
      manual = {
        text,
        canonical: null,
        error: manualRateMessage(error.code),
        farFromMarket: false,
      }
    }
  }
  const rate = manual ? manual.canonical : market
  return {
    kind: 'foreign',
    quote,
    status,
    ...(saved && { kept: saved }),
    manual,
    rate,
    converted:
      rate !== null && minor !== null ? convertAt(minor, rate, from, to) : null,
  }
}

/**
 * The rate problem that blocks a save, or null: a typed rate that isn't
 * valid, or no rate at all when the market has none.
 */
export function rateError(view: RateView): string | null {
  if (view.kind === 'identity') return null
  if (view.manual?.error) return view.manual.error
  if (!view.manual && view.status === 'missing') {
    return 'There is no market rate for this currency. Enter the rate you used.'
  }
  return null
}
