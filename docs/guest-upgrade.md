# Guest → account, and Google sign-in (#18): plan

Status: **plan, for review**. No code yet. Decisions for Avi are marked **D1–D6**.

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
3. **It then lands on `/update-password?welcome=1`.** That page refuses guests today, but the user is no longer one, and the fresh session needs no reauthentication code.
   - The page asks for a password ("Set a password to finish").
   - Until one is set, the account works through email links (password reset), so leaving here loses nothing.
4. **Collisions:**
   - An email that already has an account gets `email_exists` from Auth. The answer is "That email already has an account. Sign in to it instead. Your demo stays in this browser as long as you don't sign in here."
   - It's refused, not merged (**D1**). Signing in to the other account replaces the guest session, and the existing `/auth/confirm` warning already says so.
5. **CAPTCHA:** Supabase's CAPTCHA guards sign-up, sign-in and anonymous sign-in. `PUT /user` (`updateUser`) isn't on that list; to verify in PR A against GoTrue.
   - Every guest already solved a Turnstile to exist.
   - Auth limits email changes per user (one per 60 s) and per project (`email_sent`, 30/h).
   - So one solved CAPTCHA buys at most one email a minute, from a project budget of 30 an hour. That budget is the real exposure: a few guests could use it up and block real sign-ups' emails.
   - **D2:** accept that, or add our own server-side Turnstile check on the convert action. The second needs `TURNSTILE_SECRET_KEY` in Vercel production, a new Sensitive variable that today lives only in Supabase.
6. **Guest state in the header** (`components/auth/auth-nav.tsx`): a guest sees "Guest · Save your demo", linking to `/sign-up`, and "Sign out".
   - This fixes the comment that a signed-in guest sees "Sign in". It's already the case today, through `getClaims()`.
7. **Privacy page:**
   - The "Keeping a guest's data by creating an account isn't available yet" line becomes how to do it.
   - The guest section also says what is kept: everything, under the same id.

## Google (PR B, flag off)

`NEXT_PUBLIC_GOOGLE_SIGN_IN` defaults to off. It's added to `.env.example` and `docs/env-inventory.md`, and it stays off until Avi's #106 (the OAuth client) is done. With the flag off, nothing renders and nothing calls Google.

- **Signed out:** "Continue with Google" on `/sign-in` and `/sign-up` calls `signInWithOAuth({ provider: 'google' })` and returns through `/auth/callback`, which the existing PKCE `code` path handles.
- **Guest:** "Save with Google" calls `linkIdentity({ provider: 'google' })`, the same uid. The callback checks:
  - the returned user's id equals the guest's id from before the redirect, carried in an httpOnly state cookie that the callback compares;
  - `is_anonymous` is false, after `refreshSession()`.
  - Any mismatch signs out the new session and says so.
- **Collisions:**
  - `identity_already_exists`: "That Google account is already used by another account. Sign in with Google instead." The guest stays as they were, with no merge.
  - **D3:** a Google account whose email matches an existing email/password account. Supabase links them automatically on a _sign-in_ only if that email is verified. On a guest's _link_, it would make two accounts share an email. Proposal: refuse that link as well.
- **Cancel or failure** (the user backs out at Google, or `error=access_denied`): the guest returns to where they were, with the session untouched. The callback's error path shows "Nothing changed".
- **Testing:** the local stack can't reach Google, and #18 asks for "a stub provider in automation".
  - **D4:** unit-test the actions and the callback with a mocked Auth client, covering the uid assertion, collisions and cancel. The e2e checks only that the flag-off state shows no button. Plus Avi's one manual real-Google check after #106.
  - The alternative is a local OIDC stub (for example, a Keycloak container behind `auth.external.keycloak`). That's a new CI service and a lot more weight; I don't recommend it.

## Gentle prompts (PR C, after #77/#78/#85)

- **Sidebar note:** in `group-nav.tsx`, for guests only, "Demo data stays in this browser. Save it as an account".
- **The nudge:** after the guest's third successful save or settlement in this browser, a dismissible banner says what an account unlocks. It counts in localStorage, merged with defaults on read; dismissal is stored there too.
  - It counts client-side because the guest's seeded data is also written under their own uid, so the server can't tell "their changes" apart cheaply.
- **D5:** the nudge's wording, and whether "three changes" counts edits and deletes (#11) or only new entries.

This PR touches `group-nav.tsx` and the save and settle success paths, which #77, #78 and #85 all change. So it goes last.

## Tests (local stack e2e, `auth-*` so the stack job runs it)

- **The email path:** guest → `/sign-up` → Mailpit `email_change` link → `/auth/confirm` POST → set a password → sign out → sign in with the password.
  - Asserts the uid is the same throughout (`identityOf`), the guest's groups are still listed, and `is_anonymous` is false.
- **Collision:** an email that already has an account is refused, and the guest is unchanged (same uid, still anonymous, groups intact).
- **Cancel:** a guest who asks for the email but never clicks the link is still a working guest. A second request before 60 s shows Auth's wait message.
- **A converted user** can't run `seed_guest` (the existing DB test should already cover this; I'll check), and `/guest` refuses them (already covered: I'll extend it to a converted user).
- **Unit:** the guest-aware sign-up action, the `/auth/confirm` uid check, the header's three states, the privacy text, and Google behind the flag (D4).

## Files and collisions with open PRs

| PR  | files                                                                                                                                                                                                                        | open PRs touching them                            |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------- |
| A   | `app/(account)/sign-up/*`, `app/(account)/actions.ts`, `app/(account)/update-password/*`, `app/auth/confirm/*`, `components/auth/auth-nav.tsx`, `app/privacy/page.tsx`, `docs/auth.md`, new `e2e/auth-guest-upgrade.spec.ts` | none                                              |
| B   | `app/(account)/sign-in/*`, `sign-up/*`, `app/auth/callback/route.ts`, a new `components/auth/google-button.tsx`, `.env.example`, `docs/env-inventory.md`                                                                     | none (`.env.example` is shared: it needs your OK) |
| C   | `app/groups/_components/group-nav.tsx`, the save and settle success paths                                                                                                                                                    | **#77, #78, #85**: wait for them                  |

`lib/auth/redirect.ts` (#85) isn't needed. `app/layout.tsx` isn't needed either: the header's guest state lives in `auth-nav.tsx`.

## Decisions for Avi

- **D1:** collisions are refused, never merged. Recommended: merging groups across two users would need a new RPC and is outside #18.
- **D2:** a server-side Turnstile check on conversion. Recommended: accept Auth's per-user email rate limit for now and revisit if abuse shows. The alternative needs `TURNSTILE_SECRET_KEY` in Vercel.
- **D3:** a guest linking a Google account whose email already has an email/password account. Recommended: refuse, and point them to signing in.
- **D4:** test Google by unit tests with a mocked client, plus one manual real-Google check after #106 (recommended), or a local OIDC stub in CI.
- **D5:** the nudge's wording, and what counts as a change.
- **D6:** after conversion, offer to set a password (recommended: email links alone keep the account usable) or require it before leaving the page.
