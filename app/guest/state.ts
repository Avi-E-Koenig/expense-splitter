/** What the guest form's action reports back (a success redirects instead). */
export type GuestError =
  'captcha' | 'rate_limited' | 'account' | 'changed' | 'unavailable' | 'failed'
export type GuestState = { error: GuestError | null }

export const INITIAL_STATE: GuestState = { error: null }

export const GUEST_ERRORS: Record<GuestError, string> = {
  captcha:
    'The human check didn’t go through. Wait for it to finish, then try again.',
  rate_limited:
    'Too many demos were started from your network. Try again in an hour.',
  account:
    'You’re signed in with an account, so there’s no guest demo to start.',
  changed:
    'Who’s signed in here changed since this page opened (another tab, perhaps). Reload the page, then choose again.',
  unavailable:
    'We couldn’t check your session just now. Nothing was changed. Try again in a moment.',
  failed: 'Something went wrong starting the demo. Try again.',
}

/**
 * What the form sends: `start` (nobody signed in: a new guest), `fresh`
 * (replace this browser's guest with a new one) or `seed` (this guest has
 * no demo groups yet: seed them, no new sign-in).
 */
export const GUEST_MODES = ['start', 'fresh', 'seed'] as const
export type GuestMode = (typeof GUEST_MODES)[number]

/** The seen user and session when nobody was signed in. */
export const NOBODY = 'none'

/** sessionStorage key: this browser session started (or continued) a demo. */
export const DEMO_MARKER = 'guest-demo'
