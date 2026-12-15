/** Why a money value (amount, rate, currency) was rejected at the edge. */
export type MoneyInputErrorCode =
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
