/**
 * Why an FX operation failed. Messages are built only from the code and an
 * allowlisted detail (an HTTP status or a known provider error-type), never
 * from a response body or a caught error's text: the API key travels in
 * the request's Authorization header, and either could echo it into a log.
 */
export type FxErrorCode =
  | 'NOT_ON_SERVER' // the provider client was loaded in a browser
  | 'MISSING_KEY' // CURRENCY_API_KEY not set
  | 'INVALID_KEY_FORMAT' // key is not plain alphanumeric
  | 'PROVIDER_TIMEOUT' // no answer within the timeout
  | 'PROVIDER_UNAVAILABLE' // network error, refused redirect, or HTTP 5xx
  | 'PROVIDER_REJECTED' // provider answered with an error (detail says which)
  | 'INVALID_RESPONSE' // answer failed the schema or bounds checks
  | 'INVALID_RATE' // a provider rate is not a usable positive decimal
  | 'CONVERTS_TO_ZERO' // a positive amount converts to 0 minor units

/** Provider error-types we pass on as `detail`; anything else is 'other'. */
export const KNOWN_PROVIDER_ERRORS = [
  'unsupported-code',
  'malformed-request',
  'invalid-key',
  'inactive-account',
  'quota-reached',
] as const

export class FxError extends Error {
  readonly code: FxErrorCode
  /** An HTTP status or a KNOWN_PROVIDER_ERRORS entry: safe to log. */
  readonly detail?: string

  constructor(code: FxErrorCode, detail?: string) {
    super(detail ? `${code} (${detail})` : code)
    this.name = 'FxError'
    this.code = code
    this.detail = detail
  }
}
