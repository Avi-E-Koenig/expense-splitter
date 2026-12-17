# Auth plumbing (#17)

How app code talks to Supabase Auth. Production settings are in [m0-checklist.md](m0-checklist.md); the local stack mirrors them (`supabase/config.jsonc`: CAPTCHA, email confirmation, anonymous sign-in and manual linking on).

## Clients

All use the publishable key, so RLS applies: **RLS is the security boundary**, not the app code. The session lives in cookies (`sb-<ref>-auth-token`), shared by browser and server. Create server clients per request.

| Where             | Import (`@/lib/supabase/...`)              | Cookie writes                                                                 |
| ----------------- | ------------------------------------------ | ----------------------------------------------------------------------------- |
| Client Components | `createClient()` from `browser`            | Browser cookies                                                               |
| Server Components | `createReadOnlyClient()` from `server`     | Dropped (the proxy refreshes before render)                                   |
| Server Actions    | `createActionClient()` from `server`       | Via next/headers; a failure throws                                            |
| Route Handlers    | `createRouteClient(request)` from `server` | Queued: return `apply(response)` to copy cookies and no-store headers onto it |

Who is signed in:

- Navigation and display: `(await supabase.auth.getClaims()).data?.claims` (`sub` is the user id). It verifies the JWT locally. Never `getSession()` on the server: it trusts the cookie.
- Anything that deletes data, converts a guest or relies on a verified identity: `supabase.auth.getUser()` (asks Auth, so a deleted or banned user fails) or a database check under RLS.

Calling a database function: `const { data, error } = await supabase.rpc('function_name', { arg: value })`.

## CAPTCHA (Turnstile)

`<Turnstile onToken={setToken} action="guest" ref={turnstileRef} />` from `@/components/turnstile`. Pass the token to Auth. Disable the submit button while the request runs, and reset in `finally`, success or not (a token is single-use):

```ts
try {
  await supabase.auth.signInAnonymously({ options: { captchaToken: token } })
} finally {
  turnstileRef.current?.reset()
}
```

The widget reports `null` when its token expires, errors or unmounts, and shows its own load error.

`/guest` (#167): for a visitor with no session, `GuestForm`'s `autoStart` submits the form once, with the first token, so "Try as guest" on the landing is the only click; the landing itself stays free of Turnstile. That one automatic attempt is per page: after a refusal or failure, the message takes focus and the next token waits for the button. A guest or an account gets nothing automatic.

Without a token Auth answers 400 `captcha_failed`, locally too. Locally and in CI the site key is Cloudflare's always-pass test key (`.env.example`) and the stack's secret is the matching test secret; any API test can send the token `XXXX.DUMMY.TOKEN.XXXX`.

## Proxy and redirects

- `proxy.ts` (Next 16's name for middleware) refreshes the session on every page request, `/auth/confirm` included (its page reads the session with the read-only client). Only `/auth/callback` is skipped: it writes its own cookies. Visitors without a session cookie skip the Supabase call.
- Protected routes: add the prefix to `PROTECTED_PREFIXES` in `lib/auth/redirect.ts`. Signed-out visitors go to `/sign-in?next=<path>`.
- After sign-in, redirect with `safeNext(next)`: only a same-origin path passes, anything else becomes `/`.

## Email links: `/auth/callback` and `/auth/confirm`

Our email templates (`supabase/templates/`, used by the local stack and set in production by `scripts/configure-prod-auth.sh D`) link straight to `{{ .SiteURL }}/auth/callback?token_hash={{ .TokenHash }}&type=<signup|recovery|email_change>`, so a link works on any device. They carry no `next`: a sign-up or email change lands on `/` (which sends an account on to its groups, #130), a reset on `/update-password`. Locally the site URL is `http://127.0.0.1:3000`; e2e opens the link's path on its own server (`appEmailLink`). Don't let Prettier format the templates: wrapping can split a `{{ action }}`.

`/auth/callback` is the only redirect URL on the production allow-list. It accepts:

- `?code=…`: OAuth and PKCE email links opened in the same browser. Exchanged at once: only the browser holding the code verifier can. A Google round trip is told apart by its flow cookie (below).
- **The email flow record (#133):** an email PKCE flow (a sign-up, a reset, a guest's email save) leaves its verifier in the fixed `<key>-code-verifier` cookie, which the generic `?code=` exchange reads. That cookie isn't httpOnly, so anyone who can write this browser's cookies could put another flow's verifier there (a Google one) and have its code exchanged without the Google checks. So each of those actions, once Auth accepted the request, also sets `es-email-flow` (`lib/auth/email-flow.ts`): httpOnly, SameSite Lax, Path `/auth/callback`, 24 hours (Auth's longest link lifetime), holding an expiry and an HMAC under `AUTH_FLOW_SECRET` over the fixed cookie's name and a hash of its value. The generic path exchanges only when the record opens against the fixed verifier it would spend. Otherwise nothing is exchanged: `/sign-in?error=link`, and the record and the unproven fixed verifier are expired. Without the secret no record is set or opened, so nothing is exchanged there. Our templates use `token_hash`, so only Supabase's default templates (a rollback) send email codes here. One record per browser, like the fixed key: a newer email flow replaces both. The email flow record prevents verifier-only substitution. Transplanting an attacker's valid record and matching verifier stays within the accepted cookie-writing login-CSRF threat model.
- `?token_hash=…&type=…`: email links that work on any device. **Not used on GET** (a mail scanner or a forged link would sign someone in): forwarded to `/auth/confirm`, which signs in only when its button POSTs, and first says what continuing replaces if someone (an account or a guest) is signed in. The button sends who was signed in at render; if that changed by the press, nothing is verified and the page asks again.
- A failed code exchange clears only the spent PKCE verifier cookie (and the email flow record), never an existing session.
- Anything else (a Supabase `?error=`, a repeated parameter, both a code and a token, a type other than `signup`, `recovery` or `email_change`): `/sign-in?error=link`, never echoing Supabase's message.

A verified link goes to `next` (made safe), and a password reset always to `/update-password`. A caller's `type` counts only when `verifyOtp` checks it with the token. Production redirects use the canonical origin `https://split.avi-koenig.dev`, not the request's Host.

## Account pages

`/sign-up`, `/sign-in`, `/forgot-password`, `/update-password` (route group `app/(account)/`), and sign-out as a POST from the header. Server actions in `app/(account)/actions.ts`; messages in `lib/auth/forms.ts`.

- **Enumeration-resistant UI** (not enumeration-proof). Sign-in: one "The email or password is wrong." Reset: always "If an account exists…". Sign-up: local Auth answers a repeat sign-up with `user_already_exists` (confirmed address) or `over_email_send_rate_limit` (unconfirmed, inside `max_frequency`), so both read as "Check your inbox", like a new address. What the UI hides, the public Auth API still reveals: anyone can call `/auth/v1/signup` with the publishable key and read `user_already_exists`, and response timing differs. On hosted Auth a repeat sign-up showed "Check your inbox" and sent no second email (2026-12-15, below); the raw API answer was not captured.
- CAPTCHA forms (sign-up, sign-in, reset: Auth requires a token for all three) use `useCaptchaAction` (`components/auth/`).
- New passwords: 8 characters minimum, counted in code points as Auth counts them (`minimum_password_length` 8 locally, `password_min_length` 8 in batch D), 72 UTF-8 bytes maximum (bcrypt ignores the rest).
- `/update-password` is bound to the account it showed: hidden `user` and `session` fields, which the action compares with the verified claims before anything changes (a guest is refused). `secure_password_change` is on (batch D: `security_update_password_require_reauthentication`): a session older than Auth's window (24 hours) gets `reauthentication_needed`, so the action calls `reauthenticate()` (Auth emails a 6-digit code) and the form asks for it and sends it as `nonce`. A fresh recovery session needs no code. The code step stays through recoverable errors; "Send a new code" emails another (Auth rate-limits it per user, and the button waits 60 s). Typed passwords are cleared after a save and when the account shown is gone.
- Sign-up and the reset request also pass `emailRedirectTo` / `redirectTo` (the callback, on the canonical origin in production). Our templates ignore it; Supabase's default templates use it, so rolling back batch D's templates keeps both flows working. A PKCE code from a reset (supabase-js marks it `recovery`) lands on `/update-password`.
- Rate limits: the actions call Auth from the server, so every visitor shares the server's IP bucket for Auth's per-IP limits (sign-in, sign-up, verify, token refresh). Fine at this scale; per-IP limiting of our own would need the client IP (`x-forwarded-for`) and a store.
- A sign-in without `next` lands on `landingPath()`: the account's home, `groupsHome()` in `lib/auth/last-group.ts` (this device's last-visited group while it's still visible, else the first group, else `/groups/new`).
- **`/` is the landing page only for visitors and guests (#130).** The proxy sends an account's `GET /` to `/groups` (uncached), and `app/groups/route.ts` sends that on to `groupsHome()`. "An account" means the verified claims say `is_anonymous: false`; a missing flag keeps the landing page. Never decide this from `amr`: a converted guest keeps its `anonymous` entry. The password gate (D6, below) comes first. A Server Action's `redirect('/')` renders `/` in the same response without the proxy, so actions that end signed in to an account (the email-link confirm, sign-in with `next=/`) go through `accountDestination()` instead. `groupsHome()` doesn't claim email invites (#19): the group page it leads to claims them, so its sidebar still says "You were added to …".
- `currentClaims()` (`lib/auth/session.ts`) skips Supabase when there is no `sb-` cookie.
- Session cookies are `Secure` on every Vercel deployment (`lib/supabase/cookie-options.ts`), with @supabase/ssr's Path `/`, SameSite Lax and 400-day lifetime. Keep `user_metadata` small: it rides in the JWT, and around 16 KB of cookies exceeds Node's request header limit.
- Supabase reports some failed links in the URL fragment (`/#error=…&error_code=otp_expired`); `HashError` in the root layout shows a message and drops the fragment.

## A guest saves the demo (#18)

The plan and decisions are in [guest-upgrade.md](guest-upgrade.md). The same user gains an email, so `auth.uid()`, membership and every row stay.

- `/sign-up` for a guest asks for an email only. `saveGuest` checks the guest the page showed with `getUser()`, then calls `updateUser({ email, data: { password_pending: true } })`. There's no CAPTCHA: PUT /user isn't behind it, and the guest solved one to exist. An address that already has an account is refused, plainly, and nothing is merged (D1). This is the one place the UI says an address has an account, on purpose: only a guest, who passed the CAPTCHA, can ask, Auth rate-limits it, and a silent "check your inbox" would leave the guest waiting for an email that never comes. Auth would accept a password in the same call; the app doesn't send one.
- The link (`email_change`, one email, to the new address only) goes through `/auth/confirm`. After `verifyOtp`, `getUser()` must name the same id; another user's session is signed out again. Then `/update-password?welcome=1`.
- **The password is required (D6).** While `user_metadata.password_pending` is true on a non-anonymous session, the proxy (`lib/auth/password-pending.ts`) sends every page load (GET or HEAD), except `/update-password`, `/auth/*`, `/privacy` and `/api/*`, to `/update-password?welcome=1`. This is UX, not a security boundary: the flag is user-writable. Saving the password sends `password_pending: null` in the same write (Auth deletes the key) and refreshes the session, so the proxy stops at once. Verifying the link issues a fresh session, so no reauthentication code is asked, however old the guest's session was.
- **Abandoned:** with the session still in the browser, every page leads back to the password page. Without it, password sign-in fails; its message points to "Forgot your password?", whose link finishes the save.
- The header shows a guest "Save your demo" and no "Sign out": signing a guest out loses the demo.
- The `email_change` template has a branch for a guest, who has no old address. Production gets it from batch D: re-run it after a template change.

## Google sign-in (#18 part B)

Behind `GOOGLE_SIGN_IN_LIVE` in `lib/features.ts`, a code constant, off until Avi's manual real-Google check on production. While it's off, no Google button renders, the actions refuse before calling Auth, and the privacy page says the button isn't in the app yet. The provider itself is on in production (batch B).

- **Signed out:** "Continue with Google" on `/sign-in` and `/sign-up` posts `continueWithGoogle` (`app/(account)/google-actions.ts`): `signInWithOAuth` with PKCE, `redirectTo` exactly the callback. The action leaves only for our project's `/auth/v1/authorize`.
- **A guest:** "Save with Google" on `/sign-up` posts `saveGuestWithGoogle`. It checks the guest the page showed with `getUser()`, then calls `linkIdentity`, which adds Google to the same user. It leaves only for `https://accounts.google.com`.
- **The flow cookie:** before leaving, the action sets `es-google-flow` (httpOnly, SameSite Lax, Path `/auth/callback`, 10 minutes). It holds the mode, `next`, for a link the guest's id, the PKCE flow id supabase-js returned and an expiry, signed with an HMAC under **`AUTH_FLOW_SECRET`**. The MAC also covers a hash of the flow's verifier cookie. The key must be a server secret: @supabase/ssr's cookies aren't httpOnly, so the browser can read and replace the verifier. A record that was edited, re-pointed at another flow, carries a substituted verifier, is expired or was signed with another secret doesn't open. `redirect_to` carries no query, so the allow-list never has to match one.
- **`AUTH_FLOW_SECRET`:** server-only, at least 32 bytes (`openssl rand -base64 32`), never logged. `deployEnvProblems` fails a production build without it once `GOOGLE_SIGN_IN_LIVE` is on. A preview may hold no credential, so Google is unavailable on previews: `googleSignInAvailable` (flag on, secret set, Vercel production or a local build against the local stack) decides for the sign-in and sign-up pages, the privacy copy and both actions, so a preview never shows the button or the Google copy. Without it the actions start nothing and the callback opens no record. CI's local-stack job generates a throwaway value per run. Set by Avi in Vercel Production; GitHub doesn't need it (`vercel deploy --prod` builds with Vercel's environment).
- **The fixed verifier:** supabase-js mirrors every new flow's verifier into `<key>-code-verifier`, which an exchange without a flow id reads. The callback's generic `?code=` path is such an exchange and runs no guest checks, so the Google actions put that cookie (and its chunks) back to what it held before, or remove it, on every exit after Auth was called. That includes a failed start: supabase-js writes the verifier before it asks Auth for the start URL. A failed start also rolls back its own slot and pending-index entry (an evicted flow comes back): the index holds at most 5 flows, so leftovers could push out a real pending one. A Google code that reaches the generic path, its record gone, then has no verifier to spend, and a Google verifier someone writes back into the fixed key has no email flow record over it, so it is never spent there either (#133).
- **`/auth/callback` with the cookie** (`lib/auth/google-flow.ts`):
  - A record that doesn't open goes to `/sign-in?google=failed`. Nothing is exchanged, no session cookie is written, and no verifier is touched, since its flow id isn't trusted.
  - `?error=…`: back to `/sign-in` or `/sign-up` with `?google=taken|email|failed`; no session is touched. Auth sends `error_code` in the query (`identity_already_exists` → taken, `email_exists` → email, D3). Anything else, a cancel at Google included, reads "Nothing changed". Only a single `error_code` is read, and the description is never shown.
  - `?code=…`: exchanged with the record's flow id only.
    - A sign-in keeps the session.
    - A link clears `password_pending` (D6), always refreshes the session, and keeps it only if both the exchanged and the refreshed user are the guest from the record with `is_anonymous` `false`.
    - Otherwise the new session is revoked (`admin.signOut`), and its cookies are never written. A transient revoke failure is retried up to three times, and a persistent one is logged without the token.
    - If the exchange passed but the refresh didn't, Auth has already converted the account. The answer is `/sign-in?google=unfinished` ("may have worked … sign in with Google"), not "Nothing changed".
  - A refusal expires only this flow's verifier: its slot, the fixed key only while it mirrors that slot, and its id in the pending-flow index (rewritten with the other ids, removed once empty), as supabase-js's `removePKCEVerifier` does. Another tab's flow and an unrelated reset stay. The expiry is explicit because @supabase/ssr buffers supabase-js's removal until an auth event, and a failed exchange emits none.
  - Every Google response is `private, no-store` and deletes the record (Path `/auth/callback`, Max-Age 0). An email link (`token_hash`) leaves the record in place, so a Google code after it still gets the Google checks.
- **Notices:** a `?google=` outcome renders as `ArrivalNotice`, which takes focus on arrival.
- **Testing (D4):** the local stack has no Google provider, so the actions and the callback are unit-tested with a mocked Auth client. `e2e/auth-google.spec.ts` checks that nothing Google renders with the flag off, and that the callback's refusal paths (with a seeded verifier and a sealed record) leave a real guest as it was and take the record and the verifier out of the browser. The real round trip is Avi's one manual check on production.

## Hosted acceptance (#17)

#17 is done only when these pass on production. Batch D, which Avi runs:

1. `scripts/configure-prod-auth.sh D-inspect` (read-only). It exits 1 if any field is `null` or `MISSING`: then stop, because restoring an unset field by writing null is unproven on hosted Auth. D and both rollbacks refuse nulls too. `ALLOW_NULL_BACKUP=1` overrides that, and only after the staging null-probe (#17, step 1) shows that writing null restores the default.
2. `scripts/configure-prod-auth.sh D` (it saves a backup and prints the rollback commands), then `D-verify` (read-only).
3. If emails go wrong, roll back with `D-rollback-templates`: it restores only the subjects and templates and keeps the password policy. Use the full `D-rollback` (with `ALLOW_SECURITY_DOWNGRADE=1`) only to undo the password policy on purpose.

Test users: real addresses, signed up through the app. Afterwards delete each one. Users made in the UI aren't marked as smoke accounts, so authorise them by email at run time:

```sh
node scripts/smoke-auth-user.mjs find <email>    # prints the user id
SMOKE_EMAILS=<email> CONFIRM=xzgnpsbtdyifmckzbkjz node scripts/smoke-auth-user.mjs delete <user-id>
```

`delete` takes the id, not the email, refuses without `CONFIRM` (the production ref) and a smoke authorisation, and GET-verifies the user is gone (404).

Results on production, 2026-12-15 (batch D applied 19:33Z; `D-verify` passed):

- [x] Sign-up: the confirmation email arrived from `noreply@avi-koenig.dev` with the batch D template; its `token_hash` link went `/auth/callback?…&type=signup` → `/auth/confirm` → "Confirm and sign in", which signed the account in. Before confirming, a password sign-in was refused ("Confirm your email first"). The real Turnstile widget passed without a challenge.
- [x] Duplicate sign-up: the UI showed "Check your inbox", no session was set, and no second email arrived. The UI masks `user_already_exists` too, so what hosted Auth answered underneath was not verified.
- [x] Recovery: the reset email arrived; its link went `/auth/callback?…&type=recovery` → `/auth/confirm` → `/update-password`, and the new password saved. Not run on production: signing in with the new password and refusing the old one (the test user was deleted first). Covered locally by `e2e/auth-accounts.spec.ts` (CI, local stack).
- [x] Recovery sender: the "Reset your password" email (2026-12-15, received 19:37:57Z) came from "Expense Splitter" `<noreply@avi-koenig.dev>` with the batch D template, verified by the orchestrator reading the inbox.
- [x] Old-session password change: accepted on local evidence (Avi's decision). The run did not wait 24 hours or age a production session; `e2e/auth-password.spec.ts` ages one and reads the code from Mailpit (CI, local stack). On production, `security_update_password_require_reauthentication` is on (`D-verify`).
- [x] Password policy: accepted on configuration evidence (Avi's decision). `D-verify` reads `password_min_length` = 8 from production Auth. The direct API call with a 7-character password was not run.
- [x] Redirect allow-list: `/auth/v1/verify` with a bogus token and `redirect_to=https://evil.example/…` answered 303 to `https://split.avi-koenig.dev/` (the site URL fallback); the allowed callback is followed.
- [x] Headers: HSTS `max-age=63072000`; session cookies `Secure`, `SameSite=Lax`, `Path=/`.

The test user was deleted with `smoke-auth-user.mjs delete` (GET 404), and `find` reports no user.

Since #75 every release repeats the account half of this on staging (sign-in refused before confirming, the confirmation and reset links, new password in and old one out, the 7-character refusal through the API) and re-checks production's redirects and HSTS read-only after the deploy. See "hosted auth acceptance" in [release.md](release.md).

## Tests

`e2e/auth-*.spec.ts` need a local stack: `E2E_SUPABASE=1`, `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` and `MAILPIT_URL` (from `npx supabase status -o env`). Without `E2E_SUPABASE=1` they skip; CI runs them in the "Local Supabase stack" job.
