# M0 exit checklist (#4)

Production auth infrastructure, proven without any app UI. Project: Supabase production `xzgnpsbtdyifmckzbkjz`, site `https://split.avi-koenig.dev`. Run on 2026-12-15. No secret or token value is recorded here or printed by the scripts.

## Configuration applied

`scripts/configure-prod-auth.sh <batch>` (Management API, maintainer-run, `CONFIRM=<ref>`), each batch GET-verified after the PATCH. Secrets come back as opaque digests (reported `HASHED`), so the functional checks below prove them.

| Batch | Settings                                                                                                                                                                                                                                                                                                    | Result   |
| ----- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| A     | Site URL `https://split.avi-koenig.dev`; redirect allow-list `https://split.avi-koenig.dev/auth/callback` only; Forward Email SMTP (`smtp.forwardemail.net:465`, sender `noreply@avi-koenig.dev`, "Expense Splitter")                                                                                       | Verified |
| B     | Google provider on (client "Expense Splitter web")                                                                                                                                                                                                                                                          | Verified |
| C     | CAPTCHA on (Turnstile); anonymous sign-in on; manual identity linking on                                                                                                                                                                                                                                    | Verified |
| D     | Email templates from `supabase/templates/` (confirmation, recovery, email change: token_hash links to `/auth/callback`); email rate limit 30/hour; password minimum 8; reauthentication for a password change from an old session (#17). Checks A/C first, backs up what it changes (`D-rollback` restores) | Pending  |

## Checks

| #   | Check                                                                                      | How                                                                                                                                 | Result                                                                                                                                          |
| --- | ------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Every provider credential is live                                                          | `node scripts/check-keys.mjs`: one harmless call per credential, PASS/FAIL + names only                                             | PASS, 10/10 (Turnstile, Google, SMTP login, Supabase prod publishable + secret, staging publishable, exchange rates, prod + staging DB, Vercel) |
| 2   | API sign-up delivers a real verification email from `noreply@avi-koenig.dev`               | `node scripts/smoke-auth-user.mjs signup owner@avi-koenig.dev`, then the Forward Email outbound log                                 | PASS: "Confirm your email address", status sent, recipient MX 250, DKIM signed, TLS, delivered in 2.2 s                                         |
| 3   | Google OAuth round-trip via Supabase's hosted authorize endpoint returns to the allow-list | `/auth/v1/authorize?provider=google&redirect_to=https://split.avi-koenig.dev/auth/callback` in a browser, maintainer clicks consent | PASS: landed on `/auth/callback` (404 until the app route exists, #7) with a Supabase session in the fragment (key names checked only)          |
| 4   | Turnstile siteverify rejects a bad token with the production secret                        | `scripts/check-keys.mjs` (Turnstile check: `invalid-input-response`)                                                                | PASS                                                                                                                                            |
| 5   | Anonymous sign-in (and email sign-up) without a CAPTCHA token is rejected                  | `scripts/check-prod-auth.sh` (publishable key); admin user count before/after                                                       | PASS: both HTTP 400 `captcha_failed`; prod users 0 → 0                                                                                          |
| 6   | Production HTTPS                                                                           | `split.avi-koenig.dev` served over HTTPS; `*.vercel.app` fallback 301s to it (#3)                                                   | PASS (#3)                                                                                                                                       |
| 7   | Migration → deploy ordering                                                                | `release.yml`: tests → migrate staging → smoke → migrate prod → deploy (#3)                                                         | PASS (#3)                                                                                                                                       |

`scripts/check-prod-auth.sh` also asserts the final settings (email, Google and anonymous sign-in on, public sign-up on, email confirmation required) and can be re-run by hand (never from CI: see its header for why).

Left to the app tickets (they need UI): guest → account linking, password reset email, published Google consent screen (before submission).

## Test data

Every smoke user is deleted right after its check, and the deletion is GET-verified (admin `GET /admin/users/<id>` → 404):

- email sign-up `owner@avi-koenig.dev`: user `885f83c2…`, deleted
- Google sign-in: user `cab1aa47…`, deleted (the browser tab holding its tokens was cleared first; deleting the user revokes its refresh tokens)
