// Launch switches for routes that aren't live in production yet. While a
// flag is false, nothing links to its route, so the landing page never shows
// a CTA that 404s. Code constants, not env vars: each flips exactly once, in
// the PR that ships the route.

/** /guest: anonymous demo entry (#7). es-w07 flips this. */
export const GUEST_DEMO_LIVE = true

/** /sign-up and /sign-in: email accounts (#17). es-w17 flips this. */
export const SIGN_UP_LIVE = true

/**
 * Google sign-in and a guest saving their demo with Google (#18 part B).
 * On since 2026-12-16 so Avi can run the manual real-Google check on
 * production (D4); AUTH_FLOW_SECRET is set for Production. Only production
 * with the secret (or a local build on the local stack) offers Google
 * (googleSignInAvailable). Set to false to turn it off again.
 */
export const GOOGLE_SIGN_IN_LIVE = true
