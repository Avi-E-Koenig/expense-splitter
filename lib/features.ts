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
 * Off until Avi's manual real-Google check on production (D4); Avi flips
 * it. While false, no Google button renders and the Google actions refuse
 * before calling Auth.
 */
export const GOOGLE_SIGN_IN_LIVE = false

/**
 * /api/fx/refresh: the daily rate refresher (#12 step 2, docs/fx.md §4).
 * While false, an authorised real run answers 503 `disabled` without
 * claiming or calling the provider; `?check=1` still works, so the
 * production secrets can be verified first. vercel.json's cron calls the
 * route daily either way. Flipping it on is Avi's call.
 */
export const FX_REFRESHER_LIVE = false
