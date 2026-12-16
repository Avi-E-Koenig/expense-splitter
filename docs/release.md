# Releases

Production is https://split.avi-koenig.dev. It changes only through `.github/workflows/release.yml`, which runs on every push to `main`. Vercel's own deploys of `main` are switched off in `vercel.json`, so a merge can't put new code live before its migrations have run.

## Order

```
tests → migrate staging → smoke the candidate against staging → migrate production → deploy production → smoke production
```

- **tests:** the same checks as every pull request (`ci.yml`), including applying all migrations to a fresh local database.
- **migrate staging / production:** `scripts/db-push.sh <target>` runs `supabase db push` through the Supabase pooler (session mode, TLS verified against `supabase/prod-ca-2021.crt`). It refuses to run unless the GitHub environment's project ref matches the one committed in `supabase/targets.json` for that target. Right after the push, `scripts/post-migrate-check.sh` runs `supabase/checks/post-migrate.sql` through the same connection: read-only checks that what the migrations created exists with the right owner, attributes and privileges, plus a smoke case. A miss fails the job. The release dry run and the DB tests run the same file locally, and later migrations append their own block to it. The public and seed schemas are allow-listed: the check names every policy, trigger and function it expects there (with owner, `search_path`, definer flag and EXECUTE grants), so a migration that adds one must extend those lists in the same PR, or the check fails. It ends with a behavioural smoke: as `authenticated` with a JWT for a user who exists nowhere, `is_group_member` is false for an existing group and every ledger table and `group_balances` reads empty (transaction-local `SET ROLE`, nothing written).
- **smoke the candidate:** builds and starts this exact commit as a preview (`VERCEL_ENV=preview`) with staging's public values, so the build guard checks them before anything uses them. One read of staging's auth settings, after the script has checked the URL is staging's and the key is publishable, proves the connection and checks that sign-up, anonymous sign-in and Google are off (`scripts/check-staging-auth.sh`). `/api/health` must then answer 200 with `vercelEnv: preview`, staging's ref and no credential (`scripts/smoke.sh`).
- **hosted auth acceptance (#75):** then, against that candidate, `scripts/hosted-acceptance.sh` repeats #17's hand-run acceptance on staging. `scripts/check-auth-links.mjs` checks the email-link redirects read-only (a forged `redirect_to` falls back to the site URL, `/auth/callback` is allow-listed). The Playwright spec in `e2e-hosted/` creates one user, `e2e+rel-r<run id>-<attempt>@example.com`, with the admin API's `generate_link` (no email is sent; it returns the token hash the email would carry), and marks it `app_metadata.acceptance = true` (admin-only: users can't set app_metadata). It checks that the unconfirmed account can't sign in, that the confirmation link signs in through `/auth/callback` and `/auth/confirm`, that hosted Auth refuses a 7-character password, and that the reset link leads to a new password that works while the old one stops working. On exit, pass or fail, `scripts/hosted-admin.mjs cleanup` deletes that user, and any marked `e2e+rel-…@example.com` user over an hour old (a run that died first), and nobody else: an unmarked user is only ever deleted by its exact address, so a staging fixture with a similar address is safe. Failures print step names, paths and status codes, never a token hash, access token or password; Playwright traces, screenshots and videos are off and nothing is uploaded. Only this step holds staging's `SUPABASE_SECRET_KEY`; the candidate never sees it. Sign-in goes through the Auth API, not the form: a preview build has no Turnstile site key, so the form can't submit.
- **deploy:** `vercel deploy --prod` from an unmodified checkout of the same commit. Vercel builds it with the Production variables. The CLI comes from `tools/vercel-cli/package-lock.json`, installed outside the checkout (never uploaded) with install scripts off, in a step before any step holds `VERCEL_TOKEN`.
- **verify and smoke production:** `scripts/verify-prod-deploy.sh` checks through the Vercel API that the new deployment is this project's, production, ready and built from this commit, and that the canonical domain's alias points at it. Then the home page must answer and `/api/health` must answer 200 (its config checks pass). Production's health reports only `ok`. There is no separate liveness route: nothing on Vercel probes one. The release only waits for the server to answer at all, and `scripts/smoke.sh` judges the health response. Last, `scripts/check-prod-auth.sh --settings-only` reads production's public auth settings (email, Google and anonymous sign-in on, public sign-up on, email confirmation required: #45). It is one GET with the publishable key, the production environment's `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` variable. The script's CAPTCHA probes can create a user, so they stay maintainer-run. `scripts/check-auth-links.mjs production` then re-checks the email-link redirects and HSTS read-only: no key, no user, no write.

A failed job stops every job after it. A staging failure means production is never migrated, and a production migration failure means nothing is deployed. `scripts/check-release-order.mjs` keeps that chain intact (it runs in CI). `release-dry-run.yml` rehearses it with no credentials: run it from the Actions tab with `fail_at = migrate-staging` and that migration really fails on a local database, and every later job shows "skipped".

Releases run one at a time (`concurrency.queue: max`): a new run waits instead of cancelling the pending ones. The queue is ordered by when each run entered it, which is not guaranteed to match push order, and GitHub caps it at 100 waiting runs. Ordering is therefore not what keeps production safe. Right before each migration and before the deploy, `scripts/check-fresh.sh` refuses unless the commit is still the head of `main`, so an older run, a re-run or one that queued out of order stops instead of migrating or deploying over a newer release; that newer commit's own run does the work. The same check also runs first, before the tests (the `fresh` job), so a run that waited in the queue behind newer merges stops within seconds instead of spending about 10 minutes testing a commit it would refuse to ship.

## Environments and credentials

| GitHub environment | Branches  | Secrets                                       | Variables                                                                                                                       |
| ------------------ | --------- | --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `staging`          | main only | `SUPABASE_DB_PASSWORD`, `SUPABASE_SECRET_KEY` | `SUPABASE_PROJECT_REF`, `SUPABASE_DB_POOLER_HOST`, `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`           |
| `production`       | main only | `SUPABASE_DB_PASSWORD`, `VERCEL_TOKEN`        | `SUPABASE_PROJECT_REF`, `SUPABASE_DB_POOLER_HOST`, `VERCEL_ORG_ID`, `VERCEL_PROJECT_ID`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` |

Secrets are set with `scripts/setup-deploy-secrets.sh`, which reads the maintainer's private env file and prints names only. Staging's `SUPABASE_SECRET_KEY` (#75) is the exception: the maintainer pipes it from the Supabase CLI straight into GitHub, so it is never shown or stored:

```sh
npx supabase projects api-keys --remote=yzpbphrkwbdfpdheoold --reveal -o json \
  | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const k=JSON.parse(s).map(x=>x.api_key).filter(v=>/^sb_secret_/.test(v??""));if(k.length!==1){console.error("expected one sb_secret_ key, found "+k.length);process.exit(1)}process.stdout.write(k[0])})' \
  | gh secret set SUPABASE_SECRET_KEY --env staging
```

The full inventory is in [env-inventory.md](env-inventory.md).

## Previews

Every pull request gets a Vercel preview, behind Vercel Authentication. Previews use the staging Supabase project with its URL and publishable key only: no secret key, database password or other credential.

**The boundary is configuration, not code.** Vercel's Preview environment holds only those two public values, and the credentials that reach production (database passwords, `VERCEL_TOKEN`) live in GitHub environments that accept `main` only. `next.config.ts` adds a build guard on top, as defense in depth: a hosted build on an unknown Vercel environment, a preview that points at production or at no project, a preview that holds a credential, or any build with a credential-like value in a `NEXT_PUBLIC_*` variable fails (`lib/deploy-env.ts`). It catches configuration mistakes; it cannot stop code that is already malicious, which could read variables at runtime. `/api/health` re-runs the same checks per request and answers 503 if they fail. On a preview it also reports its Supabase ref and whether a credential is present, for a manual check while signed in to Vercel.

**Vercel OIDC is off.** Vercel can issue every deployment a short-lived OIDC identity token, `VERCEL_OIDC_TOKEN`, which Vercel's own services accept (AI Gateway, private Blob stores, trusted-source protection bypass). The app uses none of them, so the project's OIDC token setting was turned off (2026-12-15, least privilege; reversible in the project's security settings). Vercel marks that API flag as deprecated, so a deployment may still receive the token: the build guard deliberately doesn't count it, and nothing here relies on its absence. If OIDC is ever needed, turn it back on and scope any trust to the production environment.

There is no automated post-deploy probe of previews. Reaching a protected preview from CI needs a Vercel "Protection Bypass for Automation" key, and Vercel always exposes one of those keys to every deployment as `VERCEL_AUTOMATION_BYPASS_SECRET`. That would put a credential into the previews. The build guard rejects that variable too, so adding a bypass key makes preview builds fail closed.

Staging has public sign-up and anonymous sign-in off and uses Supabase's built-in mailer, so only pre-provisioned test accounts can sign in. The release's acceptance makes its own throwaway users through the admin API and deletes them. Staging's site URL (`http://localhost:3100`, the CI candidate), redirect allow-list and password minimum (8) are set by `scripts/configure-staging-auth.mjs` (the maintainer runs `verify`, then `apply` with `CONFIRM=<staging ref>`; it backs up first, and `rollback` restores the backup). Email links from a preview stay unsupported, as before #75: a preview's own origin is not on staging's allow-list (only the CI candidate's `http://localhost:3100/auth/callback` is), so its links fall back to the localhost site URL. Guest seeding and account conversion are tested on the local stack. Staging may pause when idle (free plan): restore it from the Supabase dashboard before a release if the staging steps fail to connect.

## Migrations must stay backward-compatible

The live app, and previews, can run for a while against a newer schema: migrations land before the deploy, and a failed deploy leaves the new schema under the old code. Every migration must therefore work with the code that is live before it ("expand, then contract"):

- Add columns as nullable or with a default. Add tables and functions before the code that uses them.
- Remove or rename in a later release, once no live code reads the old name.
- Never edit a migration that has run anywhere: add a new one.

## Recovery

**Staging migration or smoke failed.** Nothing reached production. A failed staging migration can be partly applied, as described for production below: check staging's history and schema the same way, then fix forward in a new PR. If staging itself is broken (for example paused), restore it, then re-run the failed jobs from the Actions tab. If the hosted acceptance failed, its log names the step. A run cancelled mid-step can leave its user behind: the next release deletes it once it is an hour old. To delete it now without knowing its address, while no release is running, run `node scripts/hosted-admin.mjs cleanup --all-marked` with staging's `NEXT_PUBLIC_SUPABASE_URL` and `SUPABASE_SECRET_KEY` in the env (it deletes marked `e2e+rel-` users only). A run cancelled between creating its user and marking it leaves an unmarked user, which neither the sweep nor `--all-marked` touches. Delete that one by its exact address, which comes from the cancelled run's ID and attempt (both in the run's URL and summary): `node scripts/hosted-admin.mjs cleanup e2e+rel-r<run id>-<attempt>@example.com`, with the same env.

**Production migration failed.** Nothing was deployed. Don't assume the whole batch rolled back: `db push` applies pending migrations in version order, one file at a time, so files before the failing one stay applied and recorded, and a statement that can't run in a transaction (such as `create index concurrently`) can leave the failing file half-applied. The failed file stays pending, and every later `db push` retries it first. **A new migration can't fix it:** it sits behind the failed one and never runs.

1. List what each history records: `supabase migration list --remote=<db-url>` for production and for staging (the same pooler URL and `PGPASSWORD` that `scripts/db-push.sh` uses).
2. Check the schema itself for the failing file's objects (tables, columns, indexes, policies) to see whether any of it landed.
3. Reconcile, depending on what you found:
   - **Not recorded anywhere, nothing landed:** fix the failing file itself in a new PR. Editing it is safe only because no history has it as applied: check both projects first.
   - **Not recorded, partly landed:** make the failing file idempotent (`if not exists`, `create or replace`, guarded `alter`s) so the retry finishes the job, and release it.
   - **Recorded as applied in staging but failed in production:** don't edit it (staging would silently diverge). Make the production schema match what the file does, then record it without running it: `supabase migration repair <version> --status applied --remote=<db-url>`. Then release again.
4. Never edit a migration recorded as applied anywhere, and never `repair --status reverted` to "retry": that only deletes the history row, it doesn't undo the schema. Never hand-edit the production schema except to complete a reconciliation as above, recorded in the PR.

The live app keeps running on whatever applied, which is safe as long as migrations stay backward-compatible.

**Migration applied, post-migrate check failed.** The migration ran and is recorded; the check found it didn't leave what it should (a missing grant revoke, a wrong attribute, a smoke case that fails). Nothing after that job ran. Read the job log for the check's message, then fix forward: a new migration if the schema is wrong, or a corrected check if the check is. If this happened on staging, production was never touched.

**Migration succeeded, deploy failed.** The database is ahead of the live code, which is safe because migrations are backward-compatible. Re-run the failed `deploy-production` job: the migration step is idempotent, since `db push` applies only what's missing. If `main` has moved on, `check-fresh.sh` refuses the old run on purpose, and the newer release deploys instead.

**Bad deploy, app broken.** `vercel rollback` (or "Instant Rollback" in the dashboard) restores the previous build in seconds. **Rollback restores code, not the schema:** the database keeps the newer migrations, which the previous build tolerates because they are backward-compatible. Fix the code forward and release again.

**FX rates not refreshing (#12).** The Vercel cron calls `GET /api/fx/refresh` daily at 01:00 UTC (any time in that hour). A manual run, by Avi, obeys the same lease, due-time, cooldown, breaker and budget rules as the cron, so it can't overspend:

```sh
curl -sS -H "Authorization: Bearer $(cat ~/.config/expense-splitter/cron_secret)" https://split.avi-koenig.dev/api/fx/refresh
```

Add `?check=1` to verify the secret and that the other two variables are present without claiming anything (`node scripts/check-keys.mjs` runs that check too). What each answer means (the body never carries an error's text or a value):

| HTTP | `result`         | meaning                                                                                                                                                                                                                                          |
| ---- | ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 204  | (check mode)     | the secret matches and `CURRENCY_API_KEY` and the secret-key config are present                                                                                                                                                                  |
| 200  | `refreshed`      | a new snapshot is stored (`quotes`: how many currencies it carried)                                                                                                                                                                              |
| 200  | `skipped`        | nothing to do now: the newest snapshot isn't due, the last attempt was under 15 minutes ago, the breaker is open, another run holds the lease, or this month's 60 attempts are spent                                                             |
| 401  | `unauthorized`   | wrong or missing `Authorization: Bearer`                                                                                                                                                                                                         |
| 409  | `lease-lost`     | the run outlived its 60 s lease; the next run starts over                                                                                                                                                                                        |
| 500  | `error`          | a DB call failed (`step` says which); nothing was stored                                                                                                                                                                                         |
| 502  | `failed`         | the provider or the snapshot was refused; `code` says why. `breaker: true` (quota or credential: `quota-reached`, `invalid-key`, `inactive-account`, `MISSING_KEY`, `INVALID_KEY_FORMAT`) blocks runs for 24 h; otherwise retry after 15 minutes |
| 503  | `not-configured` | `CRON_SECRET` is not set, or `missing` names the variables that aren't                                                                                                                                                                           |
| 503  | `disabled`       | the launch switch `FX_REFRESHER_LIVE` (`lib/features.ts`) is off                                                                                                                                                                                 |

The state (last attempt, failures, breaker, this month's count) is in `public.fx_refresh_state`, readable only by the owner. Rates that stay unrefreshed show as outdated after the provider's next update plus 3 h; writes keep working on the stale pair or a manual rate.

**A migration itself was wrong.** Never reverse it automatically or delete it from the history. Write a new forward migration that corrects it, test it locally (`npm run db:reset`), and release it like any other change.

## Vercel setup notes

- On a brand-new Vercel project with no production deployment yet, the **first CLI deploy goes to production**, even a plain `vercel deploy` without `--prod`, and it gets a public `<project>-<suffix>.vercel.app` alias. That happened once while this pipeline was being set up (a placeholder build of `main`, no environment variables). The first release replaces it. Never test with a CLI deploy on a fresh project.
- The project's Ignored Build Step skips Git-triggered production builds. It does not apply to CLI deploys, so it doesn't block `vercel deploy --prod` from the release workflow. It guarded `main` until `vercel.json` (production deploys of `main` off) was merged. It stays on purpose (#41): a second layer if `vercel.json` ever stops blocking `main`, which would otherwise ship before its migrations ran, and it also skips Git-triggered production builds from any other branch.
- `expense-splitter.vercel.app` belongs to another account. This project's fallback is `expense-splitter-one-pi.vercel.app`, which redirects (301) to the custom domain. Preview URLs don't redirect.
