// Launch switches for routes that aren't live in production yet. While a
// flag is false, nothing links to its route, so the landing page never shows
// a CTA that 404s. Code constants, not env vars: each flips exactly once, in
// the PR that ships the route.

/** /guest: anonymous demo entry (#7). es-w07 flips this. */
export const GUEST_DEMO_LIVE = false

/** /sign-up and /sign-in: email accounts (#17). es-w17 flips this. */
export const SIGN_UP_LIVE = false
