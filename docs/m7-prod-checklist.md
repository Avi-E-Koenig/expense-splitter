# M7 production checklist (#22)

The M7 exit checklist from [spec #1](https://github.com/Avi-E-Koenig/expense-splitter/issues/1), run by hand on production, because production has Turnstile on and its only real inbox is Avi's.

What already runs automatically, and where, is in [acceptance.md](acceptance.md#22s-own-checklists). In short: every item has a local-stack test in CI; sign-up, confirmation and reset also run against hosted Auth on staging in every release; Google is covered only with a mocked Auth client, since the local stack and staging have no Google. **Two things have never run anywhere but by hand:** the real Google round trip (steps 6–8) and the consent-screen publication (step 5). Everything else here repeats an automated path on production.

**Who runs it:** Avi, in a private browser window, at https://split.avi-koenig.dev. The inbox is `owner@avi-koenig.dev`. Steps 1–4 need no Google; steps 5–8 do, after the consent screen is published.

**Where to tick:** fill in the Result column here (pass, or what happened instead) and the date, in a docs PR, and link it from #22. A failure: stop, note the step, and file an issue.

**Preflight, before step 1.** The run creates and deletes accounts for two addresses: `owner@avi-koenig.dev` and the Google account used in steps 6–8. Neither may exist beforehand, or a deletion step could remove a real account. With production's env loaded as in [auth.md](auth.md#hosted-acceptance-17):

```sh
node scripts/smoke-auth-user.mjs find owner@avi-koenig.dev   # must report no user
node scripts/smoke-auth-user.mjs find <your Google address>  # must report no user
```

If either finds a user, stop: don't run the checklist until that account has been dealt with on purpose.

**Only delete what this run created.** Each step that creates an account notes its user id here (`find <address>` right after it exists) before deleting it, and deletes only that id. After the last step, run both `find` commands again: both report no user. A guest from `/guest` that is not converted stays an ordinary anonymous demo user.

| account                               | created in step | user id | deleted (step) |
| ------------------------------------- | --------------- | ------- | -------------- |
| `owner@avi-koenig.dev`                | 1               |         | 3              |
| `owner@avi-koenig.dev` (from a guest) | 4               |         | 4              |
| Google                                | 6               |         | 6              |
| Google (from a guest)                 | 7               |         | 8              |

## Steps

| #   | Step                                                                                                                                                                                                                                                               | Expected                                                                                                                                                                                                                                     | Result | Date |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ | ---- |
| 1   | **Sign-up and verify.** On `/sign-up`, sign up with `owner@avi-koenig.dev` and a new password. Before opening the email, try to sign in on `/sign-in`. Then open the email's link.                                                                                 | The form submits without a visible challenge. The sign-in is refused ("Confirm your email first"). The email comes from "Expense Splitter" `<noreply@avi-koenig.dev>`; its link confirms and signs you in, and the header shows the address. |        |      |
| 2   | **Reset.** Sign out. On `/forgot-password`, ask for a reset of the same address. Open the email's link, set a new password, sign out. Sign in with the new password, sign out, then try the old one.                                                               | "Reset your password" arrives from the same sender. The link opens `/update-password`. The new password signs in; the old one gets "The email or password is wrong."                                                                         |        |      |
| 3   | **Account deletion.** Signed in as that account, open Settings → Delete account. Read the preview, type `DELETE`, confirm. Then try to sign in again.                                                                                                              | The preview lists the account's groups and what happens to each. After confirming you are signed out on the landing page. Signing in gets "The email or password is wrong." `smoke-auth-user.mjs find` reports no user.                      |        |      |
| 4   | **Guest → account by email.** On `/guest`, start the demo. Add one expense to Trip to Japan (any amount; note it). Click "Save your demo" in the header, save with `owner@avi-koenig.dev`. Open the email's link, confirm, and set a password.                     | "Check your inbox" until the link is opened. After it: "Set a password to finish", then the same five groups with your expense in Trip to Japan, and the header shows the address. Delete the account as in step 3.                          |        |      |
| 5   | **Publish the Google OAuth consent screen.** Google Cloud console → the project's OAuth consent screen (Google Auth Platform → Audience) → Publish app. Required before the FM submission: while it is in Testing, only listed test users can sign in with Google. | The publishing status reads "In production". The app asks only for the basic scopes (email, profile, openid). If Google asks for verification, note what it asks for here and in #22 before going on.                                        |        |      |
| 6   | **Google sign-in.** Signed out, on `/sign-in`, choose "Continue with Google" and finish with your Google account.                                                                                                                                                  | Back at the app, signed in; the header shows the Google address. Delete the account as in step 3 (Google accounts may be asked to sign in again first).                                                                                      |        |      |
| 7   | **Guest → account by Google, cancel first.** Start a new demo on `/guest` and add one expense. "Save your demo" → "Save with Google", then cancel at Google (close the consent screen with its Cancel, or go Back). Then "Save with Google" again and finish.      | After the cancel: back on `/sign-up` with "Nothing changed", still a guest, the expense still there. After finishing: signed in with the Google address, the same five groups and the expense. Keep this account for step 8.                 |        |      |
| 8   | **A Google account that already has an account.** In a second private window, start another demo, then "Save with Google" with the same Google account as step 7.                                                                                                  | A clear notice on `/sign-up` that this Google account already has an account; nothing is merged, and the guest's demo is unchanged. Then delete step 7's account as in step 3.                                                               |        |      |
| 9   | **CAPTCHA rejection on /guest.** From the repo, run `scripts/check-prod-auth.sh` with production's `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` in the env (its header explains what it sends).                                           | The script passes: anonymous sign-in and email sign-up without a CAPTCHA token are both refused (HTTP 400 `captcha_failed`), so no user is created. If it fails, follow the clean-up in its header.                                          |        |      |

Steps 6–8 also close #18's "one manual real-Google check".
