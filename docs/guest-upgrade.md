# Guest → account, and Google sign-in (#18): plan

Status: **plan, decided** (Avi, 2026-12-16). PR A (email) is in progress. The decisions are under [Decisions](#decisions).

## What #18 asks

- A guest converts to a permanent account, keeping the same user id and everything they changed. The test asserts the uid is unchanged.
- Sign-up is by email and password, or by Google.
- Google links the identity, refreshes the session and asserts the uid.
- An identity that already belongs to someone else gets a clear message. There is no merge.
- Cancelling or failing keeps the guest's progress.
- `/guest` never replaces a permanent session. This already ships: `app/guest/actions.ts:73` and `page.tsx:50`.
- Gentle prompts:
  - a quiet sidebar note;
  - a nudge after the third change, which can be dismissed.
- From the #18 comments:
  - Test identity collisions.
  - The header shows a guest state instead of "Sign in".
  - Account deletion must allow for access JWTs staying valid until they expire (#28, not here).

## Data continuity

Conversion never creates a user. It adds an identity to the anonymous user, so `auth.uid()` is unchanged. Nothing in the data needs to move:

- membership and RLS (`members.user_id`);
- the guest's seeded groups;
- #27's `profiles.user_id`.

The database already reads anonymity from `auth.users.is_anonymous`, not from the JWT alone (`seed_guest`, `group_writes.sql:848`). So a converted user can't re-seed, even with a stale token.

**No schema is needed. There's nothing for L1's queue.**

## Email and password (PR A)

Per Supabase's anonymous-user flow, an anonymous user gains an email, then a password. **To verify against the local stack's Auth in PR A's first e2e, before building on it:**

- whether `updateUser({ email, password })` in one call is refused for an anonymous user;
- whether the change email goes only to the new address. The user has no old address, so `double_confirm_changes` shouldn't apply.

The flow:

1. **`/sign-up` becomes guest-aware.** For a guest, the page reads "Save your demo as an account" and asks for an email only.
   - The action calls `updateUser({ email }, { emailRedirectTo: …/auth/callback })`.
   - It uses `getUser()` first, not claims: this is a conversion, per `docs/auth.md`.
   - The result says "Check your inbox". Nothing has changed yet, and the guest keeps working as before.
2. **The emailed link** is `type=email_change`. It goes through the existing `/auth/confirm` POST page, which already lists `email_change` in `LINK_TYPES`.
   - The page says it will save the demo to that email.
   - After `verifyOtp`, the session is refreshed, so the JWT's `is_anonymous` is false. The action then asserts the uid is unchanged, and a mismatch signs nothing in.
3. **It then lands on `/update-password?welcome=1`, and a password is required (D6).** That page refuses guests today, but the user is no longer one.
   - The page asks for a password ("Set a password to finish"), and offers only that or "Sign out".
   - There is no magic-link sign-in, so without a password the only way back in would be "Forgot password". Until one is set, the account can't be used:
     - The convert action sends `updateUser({ email, data: { password_pending: true } })`, one write. Saving the password sends `password_pending: null` in the same `updateUser` call.
     - The proxy (`lib/supabase/proxy.ts`) sends a signed-in, non-anonymous session whose `user_metadata.password_pending` is true from any page except `/update-password`, `/auth/*` and `/privacy` to `/update-password?welcome=1`. This is UX, not a security boundary: `user_metadata` is user-writable, and clearing it only skips one's own password.
   - **An abandoned flow** (the email is confirmed, but no password is set):
     - The same browser, on the next visit: the session is still valid, so every page lands on `/update-password?welcome=1` until a password is set.
     - The session is gone (another device, cleared cookies): password sign-in can't work. The sign-in error points to "Forgot password"; its link signs them in and lands on `/update-password`, and saving clears the flag.
     - A guest who asked for the email but never opened it is still a guest: the gate needs `is_anonymous` false, so the flag does nothing.
   - Whether the converted session needs a reauthentication code for the password (`secure_password_change`, for a guest session older than 24 hours) is settled by PR A's first e2e. The existing code step handles it either way.
4. **Collisions:**
   - An email that already has an account gets `email_exists` from Auth. The answer is "That email already has an account. Sign in to it instead. Your demo stays in this browser as long as you don't sign in here."
   - It's refused, never merged (**D1**). Signing in to the other account replaces the guest session, and the existing `/auth/confirm` warning already says so.
5. **CAPTCHA:** Supabase's CAPTCHA guards sign-up, sign-in and anonymous sign-in. `PUT /user` (`updateUser`) isn't on that list; to verify in PR A against GoTrue.
   - Every guest already solved a Turnstile to exist.
   - Auth limits email changes per user (one per 60 s) and per project (`email_sent`, 30/h).
   - So one solved CAPTCHA buys at most one email a minute, from a project budget of 30 an hour. That budget is the real exposure: a few guests could use it up and block real sign-ups' emails.
   - **D2, decided:** accept that and watch; no server-side CAPTCHA for now. **Risk:** guests converting can spend the project's 30-an-hour email budget, delaying real sign-up and reset emails. If it shows up in Auth's logs (`over_email_send_rate_limit` on sign-up or reset), add a server-side Turnstile check on the convert action (needs `TURNSTILE_SECRET_KEY` in Vercel production).
6. **Guest state in the header** (`components/auth/auth-nav.tsx`): a guest sees "Guest · Save your demo", linking to `/sign-up`, and no "Sign out" (see Decisions).
   - This fixes the comment that a signed-in guest sees "Sign in". It's already the case today, through `getClaims()`.
7. **Privacy page:**
   - The "Keeping a guest's data by creating an account isn't available yet" line becomes how to do it.
   - The guest section also says what is kept: everything, under the same id.

## Google (PR B, flag off)

`NEXT_PUBLIC_GOOGLE_SIGN_IN` defaults to off. It's added to `.env.example` and `docs/env-inventory.md`, and it stays off until Avi's #106 (the OAuth client) is done. With the flag off, nothing renders and nothing calls Google.

**As built:** the flag is the code constant `GOOGLE_SIGN_IN_LIVE` in `lib/features.ts`, like the other launch switches, not an env var. Avi flips it after the manual check. The flow record is signed with a new server-only secret, `AUTH_FLOW_SECRET` (Avi's decision, review round 2), which is in `.env.example` and `docs/env-inventory.md`; production can't build without it once the flag is on. Details are in [auth.md](auth.md#google-sign-in-18-part-b).

- **Signed out:** "Continue with Google" on `/sign-in` and `/sign-up` calls `signInWithOAuth({ provider: 'google' })` and returns through `/auth/callback`, which the existing PKCE `code` path handles.
- **Guest:** "Save with Google" calls `linkIdentity({ provider: 'google' })`, the same uid. The callback checks:
  - the returned user's id equals the guest's id from before the redirect, carried in an httpOnly state cookie that the callback compares;
  - `is_anonymous` is false, after `refreshSession()`.
  - Any mismatch signs out the new session and says so.
- **Collisions:**
  - `identity_already_exists`: "That Google account is already used by another account. Sign in with Google instead." The guest stays as they were, with no merge.
  - **D3, decided:** a Google account whose email matches an existing email/password account. Supabase links them automatically on a _sign-in_ only if that email is verified. On a guest's _link_, it would make two accounts share an email: refused, and the guest is unchanged.
- **The callback also clears `password_pending`** (D6): a guest who asked for an email, then linked Google instead, must not be sent to set a password.
- **Cancel or failure** (the user backs out at Google, or `error=access_denied`): the guest returns to where they were, with the session untouched. The callback's error path shows "Nothing changed".
- **Testing:** the local stack can't reach Google, and #18 asks for "a stub provider in automation".
  - **D4, decided:** unit-test the actions and the callback with a mocked Auth client, covering the uid assertion, collisions and cancel. The e2e checks only that the flag-off state shows no button. Plus Avi's one manual real-Google check after #106.

## Gentle prompts (PR C, after #77/#78/#85)

Both say Avi's wording (D5, below): "You're using a guest account. Save it with Google or email to keep your groups on any device." Both link "Save your demo" to `/sign-up`, like the header, which offers email and Google. Code: `lib/guest/nudge.ts`, `app/groups/_components/guest-prompt.tsx`.

- **Why it matters:** a guest's data is stored in the database under an anonymous user, but only this browser's session can reach it. Clearing cookies or switching devices loses it; saving as an account keeps it.
- **Sidebar note:** in `group-nav.tsx`, for guests only, always shown (dismissing the nudge doesn't hide it).
- **The nudge:** a dismissible banner at the top of every group page, from the guest's third change in this browser until they dismiss it.
  - **A change** is a ledger write the server confirmed: an expense added, edited or deleted, a payment recorded or deleted. A retry that succeeds counts once; an unknown outcome counts nothing. Each write path calls `noteLedgerChange`; `GuestChangeCounter`, mounted in the groups layout for guests only, counts it. So an account's writes are never stored.
  - It counts client-side because the guest's seeded data is also written under their own uid, so the server can't tell "their changes" apart cheaply.
  - **Storage:** localStorage `expense-splitter:guest-nudge:<uid>` = `{ changes, dismissed }`, per user and per browser, merged field by field with the defaults on read. Another tab's dismissal applies here too (`storage` event).
  - **Accessibility:** it never takes focus. When a change makes it appear, a polite live region (mounted from the start) announces the text; a page that loads with it showing doesn't announce it. Dismissing moves focus to the page's heading, since the button goes away.

This PR touches `group-nav.tsx` and the save and settle success paths, which #77, #78 and #85 all change. So it goes last.

## Tests (local stack e2e, `auth-*` so the stack job runs it)

- **The email path:** guest → `/sign-up` → Mailpit `email_change` link → `/auth/confirm` POST → set a password → sign out → sign in with the password.
  - Asserts the uid is the same throughout (`identityOf`), the guest's groups are still listed, and `is_anonymous` is false.
- **Abandoned (D6):** after the link, leaving the password page and opening `/` or a group lands back on `/update-password?welcome=1`; after a reset link and a saved password, the app opens normally.
- **Collision:** an email that already has an account is refused, and the guest is unchanged (same uid, still anonymous, groups intact).
- **Cancel:** a guest who asks for the email but never clicks the link is still a working guest. A second request before 60 s shows Auth's wait message.
- **A converted user** can't run `seed_guest` (the existing DB test should already cover this; I'll check), and `/guest` refuses them (already covered: I'll extend it to a converted user).
- **Unit:** the guest-aware sign-up action, the `/auth/confirm` uid check, the header's three states, the privacy text, and Google behind the flag (D4).

## Files and collisions with open PRs

| PR  | files                                                                                                                                                                                                                                                                                                                                    | open PRs touching them                            |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------- |
| A   | `app/(account)/sign-up/*`, `app/(account)/actions.ts`, `app/(account)/update-password/*`, `app/auth/confirm/*`, `components/auth/auth-nav.tsx`, `app/privacy/page.tsx`, `docs/auth.md`, new `e2e/auth-guest-upgrade.spec.ts`, `lib/supabase/proxy.ts` (the D6 gate), `supabase/templates/email_change.html` (a guest has no old address) | none; the proxy is shared: it needs your OK       |
| B   | `app/(account)/sign-in/*`, `sign-up/*`, `app/auth/callback/route.ts`, a new `components/auth/google-button.tsx`, `.env.example`, `docs/env-inventory.md`                                                                                                                                                                                 | none (`.env.example` is shared: it needs your OK) |
| C   | `app/groups/_components/group-nav.tsx`, the save and settle success paths                                                                                                                                                                                                                                                                | **#77, #78, #85**: wait for them                  |

`lib/auth/redirect.ts` (#85) isn't needed. `app/layout.tsx` isn't needed either: the header's guest state lives in `auth-nav.tsx`.

## Decisions

Avi, 2026-12-16.

- **D1:** collisions are refused, never merged. The guest is unchanged. The refusal says plainly that the address has an account, unlike sign-up, which hides it. Accepted (2026-12-16): only a guest who passed the CAPTCHA can ask, Auth rate-limits it, and a silent "check your inbox" would be a dead end.
- **Header:** a guest gets "Save your demo" and no "Sign out", since one click would lose the demo. Accepted, replacing the plan's "Sign out" in step 6.
- **D2:** no server-side Turnstile on conversion for now. Accept Auth's per-user email limit and watch for the email-budget risk (above).
- **D3:** a guest linking a Google account whose email already has an email/password account is refused, with a pointer to signing in.
- **D4:** Google is tested by unit tests with a mocked Auth client, plus one manual real-Google check after #106.
- **D5 (2026-12-17):** Avi approved the wording above for both prompts. The orchestrator's brief counts edits and deletes as changes, not only new entries, and settled the placement, the count scope, the note staying after a dismissal and the link label.
- **D6:** a password is required after conversion. The account can't be used until it's set (above, step 3).
- `NEXT_PUBLIC_GOOGLE_SIGN_IN` goes in `.env.example`, default off.
