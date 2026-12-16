/**
 * ExchangeRate-API's v6 origin. A fixed infrastructure constant, so it
 * lives in code, not in an env var: the API key is sent with every request
 * (as `Authorization: Bearer`), and a configurable base URL would be a way
 * to send the key somewhere else.
 * scripts/check-keys.mjs imports this too (plain .mjs, so Node loads it with no build step), so
 * the app and the key check can't disagree.
 */
export const EXCHANGE_RATE_API_BASE = 'https://v6.exchangerate-api.com/v6'
