# Environment variable inventory

Every variable and external setting the project uses: **names, purpose and where each is set, never values.** Real values live only in Avi's private env file and in the dashboards listed below. `.env.example` is the local template.

Rules:

- **Public** variables (`NEXT_PUBLIC_*`) are inlined into the browser bundle: never put a secret in one.
- Builds, unit tests, e2e tests and Vercel previews never need production credentials. Local development and CI use the local Supabase stack and Cloudflare's Turnstile test keys.
- Preview deployments use a separate staging Supabase project, never production, and get no secret key and no database password (read-only visual mode, #3).
- Each variable is introduced, and validated, by the ticket that first uses it.

## App (Next.js)

| Variable                               | Scope  | Purpose                                                             | Local / CI                  | Vercel Production  | Vercel Preview            | Ticket |
| -------------------------------------- | ------ | ------------------------------------------------------------------- | --------------------------- | ------------------ | ------------------------- | ------ |
| `NEXT_PUBLIC_SUPABASE_URL`             | Public | Supabase API URL                                                    | `http://127.0.0.1:54321`    | Hosted project URL | Staging project URL (#3)  | #4, #7 |
| `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | Public | Supabase client key (RLS applies)                                   | `npm run db:status`         | Set                | Staging project key (#3)  | #4, #7 |
| `NEXT_PUBLIC_TURNSTILE_SITE_KEY`       | Public | Turnstile widget on guest entry and sign-up                         | Cloudflare test key         | Production widget  | Not set (guest entry off) | #3, #7 |
| `SUPABASE_SECRET_KEY`                  | Server | Trusted operations only: guest seed, FX refresher, account deletion | `npm run db:status`         | Set                | **Never**                 | #7     |
| `CURRENCY_API_KEY`                     | Server | ExchangeRate-API key for the FX refresher                           | Optional (tests stub rates) | Set                | **Never**                 | #11    |
| `CURRENCY_API_BASE_URL`                | Server | ExchangeRate-API base URL                                           | Placeholder                 | Set                | Not set                   | #11    |
| `CRON_SECRET`                          | Server | Authorises the Vercel cron call to the FX refresher                 | Any string                  | Set                | **Never**                 | #11    |
| `APP_MODE`                             | Server | `preview` = read-only visual mode (writes and auth off)             | Unset                       | Unset              | `preview`                 | #3     |

## Supabase dashboard (hosted project, set by Avi)

Supabase reads these itself: they are never app variables.

| Setting                                                                                                      | Where                     | Purpose                                             | Ticket |
| ------------------------------------------------------------------------------------------------------------ | ------------------------- | --------------------------------------------------- | ------ |
| SMTP host, port, user, password (`SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD` in the private file) | Auth → SMTP               | Forward Email SMTP, sender `noreply@avi-koenig.dev` | #4     |
| Google client ID and secret (`GOOGLE_OAUTH_CLIENT_ID`, `GOOGLE_OAUTH_CLIENT_SECRET`)                         | Auth → Providers → Google | Google sign-in                                      | #4     |
| Turnstile secret key (`TURNSTILE_SECRET_KEY`)                                                                | Auth → Bot protection     | CAPTCHA on sign-up and anonymous sign-in            | #4     |
| Site URL + redirect allow-list                                                                               | Auth → URL configuration  | OAuth and email link redirects                      | #4     |

Locally, `supabase/config.jsonc` holds the equivalent settings and Mailpit catches every email (no SMTP credentials).

## CI (GitHub Actions secrets, set by Avi)

| Secret                                               | Purpose                                          | Ticket |
| ---------------------------------------------------- | ------------------------------------------------ | ------ |
| `SUPABASE_ACCESS_TOKEN`                              | Supabase CLI auth for `supabase db push` on main | #3     |
| `SUPABASE_DB_PASSWORD`                               | Database password for migrations                 | #3     |
| `SUPABASE_PROJECT_ID`                                | Project ref the CLI links to                     | #3     |
| `VERCEL_TOKEN`, `VERCEL_ORG_ID`, `VERCEL_PROJECT_ID` | Production deploy after migrations succeed       | #3     |

The pull-request workflow (`.github/workflows/ci.yml`) uses no secrets.

## Private file only

| Name                      | Purpose                                                                 |
| ------------------------- | ----------------------------------------------------------------------- |
| `SUPABASE_DB_POOLER_HOST` | Pooler host for running migrations or `psql` by hand against production |
