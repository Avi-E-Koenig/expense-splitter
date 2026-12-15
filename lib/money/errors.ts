/*
 * The SQL port (schema `money`, supabase/migrations) raises these codes as
 * the error message, plus two SQL-only ones for inputs bigint can't hold:
 * - NULL_INPUT: a null where a value is required; checked before all else.
 * - NOT_AN_INTEGER: numeric NaN, ±Infinity or a fraction where an integer
 *   is required. Rate parts report RATE_NOT_POSITIVE instead.
 */

/** Why a money value (amount, rate, currency) was rejected at the edge. */
export type MoneyInputErrorCode =
  | 'NOT_A_STRING' // a number, null, object… where a string must arrive
  | 'INVALID_DECIMAL' // not a plain decimal string like "12.34"
  | 'TOO_LONG' // input longer than the edge allows
  | 'TOO_MANY_DECIMALS' // more decimals than the currency/rate allows
  | 'NEGATIVE_NOT_ALLOWED'
  | 'UNSUPPORTED_CURRENCY'
  | 'RATE_NOT_POSITIVE'
  | 'AMOUNT_OUT_OF_RANGE'

/** Thrown by the money helpers. Tests assert on `code`, not on message. */
export class MoneyInputError extends Error {
  readonly code: MoneyInputErrorCode

  constructor(code: MoneyInputErrorCode, message?: string) {
    super(message ?? code)
    this.name = 'MoneyInputError'
    this.code = code
  }
}
