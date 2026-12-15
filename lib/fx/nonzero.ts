/**
 * Rule (#12): a positive amount that converts to 0 is rejected for NEW
 * writes. 0.004 KWD at a tiny rate can round to 0 JPY; saving it would
 * record an expense that moves no money in the group's currency.
 *
 * Only new writes: rows already stored stay readable, and a re-conversion
 * of old data (a rebase, #20) has its own rules. The DB part of #12 adds a
 * matching check; this helper is the app-side gate and its tests.
 */
import { convertMinor, type Rational } from '../money/convert'
import type { CurrencyCode } from '../money/currencies'
import { FxError } from './errors'

/** Throws CONVERTS_TO_ZERO when amount > 0 but converted is 0. */
export function assertNonZeroConversion(
  amountMinor: bigint,
  convertedMinor: bigint,
): bigint {
  if (typeof amountMinor !== 'bigint' || typeof convertedMinor !== 'bigint') {
    throw new TypeError('amounts must be bigint minor units')
  }
  if (amountMinor > 0n && convertedMinor === 0n) {
    throw new FxError('CONVERTS_TO_ZERO')
  }
  return convertedMinor
}

/** convertMinor for a new expense or settlement, with the rule applied. */
export function convertForNewWrite(
  amountMinor: bigint,
  rate: Rational,
  from: CurrencyCode,
  to: CurrencyCode,
): bigint {
  return assertNonZeroConversion(
    amountMinor,
    convertMinor(amountMinor, rate, from, to),
  )
}
