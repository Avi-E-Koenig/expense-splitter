# Environment variable inventory

Every variable and external setting the project uses: **names, purpose and where each is set, never values.** Real values live only in Avi's private env file and in the dashboards listed below. `.env.example` is the local template.

Rules:

- **Public** variables (`NEXT_PUBLIC_*`) are inlined into the browser bundle: never put a secret in one.
- Builds, unit tests, e2e tests and Vercel previews never need production credentials. Local development and CI use the local Supabase stack and Cloudflare's Turnstile test keys.
- Preview deployments use a separate staging Supabase project, never production, and get its URL and publishable key only: no secret key, database password or other credential (#3). `next.config.ts` fails a preview build that breaks this, and `/api/health` answers 503 (`lib/deploy-env.ts`). That guard is defense in depth; the project's Vercel OIDC token is turned off (see [release.md](release.md#previews)).
- Each variable is introduced, and validated, by the ticket that first uses it.

## App (Next.js)

| Variable                               | Scope  | Purpose                                                                                                                                                            | Local / CI                                                                           | Vercel Production             | Vercel Preview           | Ticket |
| -------------------------------------- | ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------ | ----------------------------- | ------------------------ | ------ |
| `NEXT_PUBLIC_SUPABASE_URL`             | Public | Supabase API URL                                                                                                                                                   | `http://127.0.0.1:54321`                                                             | Hosted project URL            | Staging project URL      | #3     |
| `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | Public | Supabase client key (RLS applies)                                                                                                                                  | `npm run db:status`                                                                  | Set                           | Staging project key      | #3     |
| `NEXT_PUBLIC_TURNSTILE_SITE_KEY`       | Public | Turnstile widget on guest entry and sign-up                                                                                                                        | Cloudflare test key                                                                  | Production widget             | Not set (no guest entry) | #3, #7 |
| `SUPABASE_SECRET_KEY`                  | Server | Trusted operations only: FX refresher (#12), account deletion (#28). The guest seed runs as the user (`seed_guest()`)                                              | `npm run db:status`                                                                  | Set (Sensitive): #12          | **Never**                | #7     |
| `CURRENCY_API_KEY`                     | Server | ExchangeRate-API key for the FX refresher                                                                                                                          | Optional (tests stub rates)                                                          | Set (Sensitive): #12          | **Never**                | #11    |
| `CRON_SECRET`                          | Server | Authorises the Vercel cron call to the FX refresher                                                                                                                | Any string                                                                           | Set (Sensitive): #12          | **Never**                | #11    |
| `AUTH_FLOW_SECRET`                     | Server | Signs the Google and email flow records (HMAC, at least 32 bytes; `openssl rand -base64 32`). The build requires it in production once `GOOGLE_SIGN_IN_LIVE` is on | Only to try Google or an email `?code=` link; CI generates a throwaway value per run | **Set before the flag flips** | **Never**                | #18    |

Test-only (never in an app deployment): `E2E_SUPABASE=1` and `MAILPIT_URL` let the auth e2e specs run against a local stack ([auth.md](auth.md#tests)).

## Supabase dashboard (hosted project, set by Avi)

Supabase reads these itself: they are never app variables.

| Setting                                                                                                      | Where                     | Purpose                                             | Ticket |
| ------------------------------------------------------------------------------------------------------------ | ------------------------- | --------------------------------------------------- | ------ |
| SMTP host, port, user, password (`SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD` in the private file) | Auth → SMTP               | Forward Email SMTP, sender `noreply@avi-koenig.dev` | #4     |
| Google client ID and secret (`GOOGLE_OAUTH_CLIENT_ID`, `GOOGLE_OAUTH_CLIENT_SECRET`)                         | Auth → Providers → Google | Google sign-in                                      | #4     |
| Turnstile secret key (`TURNSTILE_SECRET_KEY`)                                                                | Auth → Bot protection     | CAPTCHA on sign-up and anonymous sign-in            | #4     |
| Site URL + redirect allow-list                                                                               | Auth → URL configuration  | OAuth and email link redirects                      | #4     |

Locally, `supabase/config.jsonc` holds the equivalent settings (CAPTCHA with Cloudflare's public always-pass test secret, never a real one) and Mailpit catches every email (no SMTP credentials). See [auth.md](auth.md).

## Staging Supabase project (set by Avi)

Same settings as production except: public sign-up **off**, anonymous sign-in **off**, no Google provider, no CAPTCHA (nothing public to protect, and Cloudflare's always-pass keys are banned on hosted environments), and Supabase's built-in mailer (no SMTP). `scripts/check-staging-auth.sh` checks the first three on every release.

## GitHub Actions (set with `scripts/setup-deploy-secrets.sh`; names only)

Both environments accept deployments from `main` only. No account-wide Supabase access token: migrations connect with the target's own database password.

| Name                                            | Kind   | Where                           | Purpose                                                                                                                                                   |
| ----------------------------------------------- | ------ | ------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `SUPABASE_DB_PASSWORD`                          | Secret | env `staging`, env `production` | Migrations (`scripts/db-push.sh`), one password per project                                                                                               |
| `SUPABASE_PROJECT_REF`                          | Var    | env `staging`, env `production` | Must equal the ref in `supabase/targets.json`                                                                                                             |
| `SUPABASE_DB_POOLER_HOST`                       | Var    | env `staging`, env `production` | Pooler host for migrations                                                                                                                                |
| `NEXT_PUBLIC_SUPABASE_URL`, `…_PUBLISHABLE_KEY` | Var    | env `staging`                   | Build the release candidate against staging                                                                                                               |
| `SUPABASE_SECRET_KEY`                           | Secret | env `staging`                   | Hosted auth acceptance (#75): test users via the admin API. Staging's key only; set once by the maintainer (release.md), not by `setup-deploy-secrets.sh` |
| `VERCEL_TOKEN`                                  | Secret | env `production`                | `vercel deploy --prod` after migrations                                                                                                                   |
| `VERCEL_ORG_ID`, `VERCEL_PROJECT_ID`            | Var    | env `production`                | Which Vercel project to deploy                                                                                                                            |
| `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`          | Var    | env `production`                | The release's read-only auth settings check (#45)                                                                                                         |

The pull-request workflow (`.github/workflows/ci.yml`) and the release dry run use no secrets. In the release, staging's `SUPABASE_SECRET_KEY` is set on the hosted acceptance step only. There is deliberately no Vercel automation-bypass secret (see release.md, Previews). The release process is in [release.md](release.md).

## Private file only

| Name                                                                               | Purpose                                                                        |
| ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| `SUPABASE_DB_POOLER_HOST`                                                          | Pooler host for running migrations or `psql` by hand against production        |
| `STAGING_SUPABASE_DB_PASSWORD`                                                     | Staging database password (copied to the `staging` GitHub environment)         |
| `STAGING_NEXT_PUBLIC_SUPABASE_URL`, `STAGING_NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | Staging public values (copied to Vercel Preview and the `staging` environment) |
| `VERCEL_TOKEN`                                                                     | Vercel token for the release workflow (copied to the `production` environment) |
