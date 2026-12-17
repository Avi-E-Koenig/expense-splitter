# Expense Splitter: Avi E. Koenig

A full-stack group expense app: log shared costs in any of 13 currencies, split them four ways with a live preview, see where you stand in each group, and settle up in a few suggested payments, with every amount recomputed and checked by the database.

**Challenge:** [Expense Splitter on Frontend Mentor](https://www.frontendmentor.io/challenges/expense-splitter) (Guru, product challenge)

- **Live site:** https://split.avi-koenig.dev
- **Demo, no sign-up:** https://split.avi-koenig.dev/guest (one click opens a seeded demo with five groups, starting on Trip to Japan)
- **Solution:** [Expense Splitter on Frontend Mentor](https://www.frontendmentor.io/solutions/expense-splitter-nextjs-supabase-exact-multi-currency-money-qoII_NaNEm)
- **Repository:** https://github.com/Avi-E-Koenig/expense-splitter

![The Trip to Japan dashboard at 1440px in light mode: the group list on the left, the activity list with yen and euro expenses in the middle, and "You are owed +$216.46" with member balances on the right](docs/screenshots/dashboard-desktop-light.webp)

<details>
<summary>More screenshots: landing, dark mode, mobile, settle-up</summary>

![The landing page at 1440px: "Split expenses. Settle up. Stay friends.", Try as guest and Sign up buttons, and an illustrative Trip to Japan card](docs/screenshots/landing-desktop-light.webp)

![The same Trip to Japan dashboard in dark mode](docs/screenshots/dashboard-desktop-dark.webp)

<img src="docs/screenshots/dashboard-mobile-light.webp" alt="Trip to Japan on a 375px phone: the group switcher, the title, Add expense, and the balance card 'You are owed +$216.46' above the fold" width="375"> <img src="docs/screenshots/add-expense-mobile-light.webp" alt="The add-expense sheet on a 375px phone: 60.00 USD for Ramen lunch, previewed as $15.00 each for four people, with 'Alex Chen paid, split equally, 4 of 4' behind Details" width="375">

<img src="docs/screenshots/settle-up-light.webp" alt="Suggested settlements: three payments with Record buttons, then direct debts after netting (6 payments) beside the complete settlement plan (3 payments), each drawn as a graph" width="320">

</details>

## Contents

- [Built with](#built-with)
- [Design decisions](#design-decisions)
- [Engineering stories](#engineering-stories)
- [Architecture](#architecture)
- [Testing](#testing)
- [Performance](#performance)
- [Accessibility](#accessibility)
- [Release pipeline](#release-pipeline)
- [What tripped us up](#what-tripped-us-up)
- [What I learned](#what-i-learned)
- [Continued development](#continued-development)
- [Known limitations](#known-limitations)
- [Local development](#local-development)
- [AI collaboration](#ai-collaboration)

## Built with

| Layer          | Technology                                                                                                        |
| -------------- | ----------------------------------------------------------------------------------------------------------------- |
| Framework      | Next.js 16 (App Router, Server Components, Server Actions), React 19, TypeScript (strict)                         |
| Database       | Supabase Postgres: Row Level Security for reads, `SECURITY DEFINER` functions for every write                     |
| Authentication | Supabase Auth: email and password, Google, anonymous guests; Cloudflare Turnstile; mail from Forward Email SMTP   |
| Hosting        | Vercel, released by GitHub Actions (migrations first)                                                             |
| Styling        | Tailwind CSS v4 on Frontend Mentor's starter tokens, Manrope and IBM Plex Mono with tabular figures, Lucide icons |
| Currency API   | ExchangeRate-API, fetched once a day by a Vercel cron into append-only snapshots                                  |
| Charts         | Hand-built SVG (own scales and shapes in `lib/charts/`), no chart library                                         |
| Tests          | Vitest, fast-check, Testing Library, Playwright with axe-core, a database suite against the local Supabase stack  |

## Design decisions

The brief leaves three features to the designer. Each one below follows the template's questions: the problem, the approach, and why.

### Expense entry

**Problem:** the common case (I paid, split equally between everyone) must take seconds on a phone, while exact amounts, percentages, shares and foreign currencies stay possible.

**Approach:** one adaptive form, a slide-up sheet on mobile and a side pane on desktop, reachable by URL so back and deep links work. The amount comes first, with its currency beside it. Everything else has a default: you paid, every active member is in, the group currency, today, the last category you used. The payer, participants and split type sit behind a one-line summary ("Alex Chen paid, split equally, 4 of 4"). The preview under the amount shows each person's share as you type, so the leftover cent is visible before you save. Advanced splits have an allocated/remaining readout and plain-language validation that blocks Save until it adds up. A foreign amount shows the converted value, the rate with its direction and how fresh it is, and the rate can be overridden, on a new expense and when editing one.

**Why:** a second "detailed mode" doubles what there is to learn. Progressive disclosure keeps the fast path to an amount, a description and Save.

### Group dashboard

**Problem:** one screen has to answer "where do I stand", "who owes whom", "what happened" and "where did the money go" without overload on mobile.

**Approach:** a single page in that order: your position card ("You are owed +$216.46", with colour, an icon, a sign and words), member balances, suggested settlements, then the activity list, the charts and category totals. On mobile the position card is above the fold. On desktop the position and settle-up column sits beside the activity, and the group list, with your net in each group, is a sidebar. The activity list loads 25 rows at a time with "Load more"; totals and balances always cover the whole ledger.

**Why:** what to do next comes first; history and analysis are for scrolling to.

### Settlement flow

**Problem:** make paying back clear, trustworthy and quick to record, including partial payments and payments in another currency.

**Approach:** suggestions are cards ("Jordan Park pays Alex Chen (you) $216.46 · Record"). Recording is inline, with the amount prefilled and editable; the result is announced, and a partial payment shows what is left. Under the suggestions, direct debts after netting and cycle cancellation are drawn beside the simplified plan ("6 payments → 3"), and "How we got this" explains the amounts from net balances. Leftovers under the equivalent of USD 1 show as "small balance left", still settleable by hand. Outside USD groups that needs a fresh USD rate; without one, every suggestion stays visible. A fully settled group gets a designed "All settled up!" that respects reduced motion and is announced to screen readers.

**Why:** the comparison is the trust step: you can see where each suggested number comes from before you send real money.

### Other choices

- **Dark and light themes**, following the OS until you toggle it, applied before first paint so there is no flash.
- **Guest mode** is the portfolio entry: one click from the landing into five realistic groups (FM's sample data), with a quiet prompt to save the demo as an account that keeps the same data.
- **Differentiators:** debt simplification (story 3 below) and interactive charts: spending over time, a category donut and paid-versus-share bars, each with a table view, focusable data points and PNG export.

## Engineering stories

The rule behind all four: **TypeScript previews, Postgres decides.** The browser computes previews with a pure module, [`lib/money/`](lib/money/). The database recomputes every financial write from the user's raw inputs and never trusts a client-computed amount.

### 1. Multi-currency precision

- **Integer minor units** per ISO 4217 (JPY 0 decimals, KWD 3), carried as `bigint` in TypeScript and as decimal strings across every boundary. No financial calculation uses floats; only chart rendering turns amounts into JS numbers, for drawing.
- **Every split reduces to weights** and is allocated by largest remainder with a fixed tie-break: the payer first, if the payer is in the split, then member order, then id. So an equal split's leftover cent goes to a participating payer, and every allocation sums exactly to the total ([`allocate.ts`](lib/money/allocate.ts)).
- **One rounding, half-even**, in exact rational arithmetic ([`convert.ts`](lib/money/convert.ts)). Postgres's `round()` rounds half away from zero and its `numeric` division keeps about 16 significant digits, so the SQL side implements half-even itself and scales by multiplication.
- **Rate snapshots:** an expense or settlement stores the rate it was converted at and its source (market, manual or sample data). A provider-sourced market rate also stores its provider time and whether it was stale when saved; a manual rate has no provider time.
  - **Editing:** by default, an expense that keeps its foreign currency keeps its stored rate, whatever the cache holds now. The exception: a manual rate typed in the editor replaces it. Changing the currency resolves a rate afresh.
  - **Stale rates:** a market rate is used even when it is out of date. The form marks it as outdated, and the row records that it was stale at save. With no rate at all, the user must enter one.
  - **Market snapshots** hold the supported currencies from one provider answer, stored append-only. A cross rate comes from a single snapshot and is rounded once.
- **Read-time composition:** balances are derived, never stored, and after a currency change each row's group amount is composed from its own epoch when it is read ([story 4](#4-audited-currency-rebasing)).
- **The TypeScript and SQL implementations are tested against each other** on generated inputs ([`test/db/money.diff.test.ts`](test/db/money.diff.test.ts)), so disagreements in conversion or allocation on those inputs fail the test.

Details: [`docs/fx.md`](docs/fx.md).

### 2. Authorisation enforced in the database

- **Reads go through RLS.** Every table has RLS on, with `SELECT` policies only. Group-private data (groups, members, expenses, splits, settlements, rebases) is readable only by the group's active members ([`…_rls.sql`](supabase/migrations/20261215160915_rls.sql)). Market FX snapshots are readable by any signed-in user, a profile only by its owner, and guest seed records by no one. A member's private email column is never selectable.
- **No API role can insert, update or delete** a financial row. Every write is a `SECURITY DEFINER` function with an empty `search_path` that takes the user's inputs only, then:
  1. takes a per-group transaction lock;
  2. checks that the caller is an active member;
  3. for ledger writes (expenses, settlements, rebases), looks up the request id: an idempotency receipt holds a hash of the normalised inputs, so a retried or double-tapped save returns the first result instead of writing twice. This comes before the version check, so a retry still replays after the expense was edited or deleted in between;
  4. then checks ownership, limits and the expense's version;
  5. recomputes conversion and allocation and writes, all or nothing.
- **Settlements are capped by net positions** read under the same lock, so two payments that each fit alone but together exceed the cap can't both land.
- **The release checks it:** after each migration, a read-only check names every policy, function, owner and grant it expects, and smoke-tests as a user who belongs to nothing.

Details: [`docs/ledger-writes.md`](docs/ledger-writes.md), [`docs/auth.md`](docs/auth.md).

### 3. Debt simplification, and its honest limits

[`simplify.ts`](lib/money/simplify.ts) is greedy: the largest creditor is paid by the largest debtor, which zeroes at least one of them, so a group with _n_ non-zero balances needs at most _n − 1_ payments. Property tests check that every member's net is preserved.

**It is not guaranteed minimal.** Finding the fewest payments is NP-hard in general (it hides a subset-sum problem), and greedy can miss a plan where two subgroups settle among themselves. The UI says "few payments", not "fewest". The comparison view, [`directDebts`](lib/money/simplify.ts), shows the ledger's own debts after pairwise netting and cycle cancellation, so the saving is visible: Trip to Japan goes from 6 payments to 3.

### 4. Audited currency rebasing

An owner can change a group's currency after expenses exist, through a preview and a confirm ([`…_currency_rebase.sql`](supabase/migrations/20261217100000_currency_rebase.sql)):

- **Rows are kept as entered.** A rebase never rewrites an expense or settlement; each keeps its amount, currency, rate and epoch.
- **Composed at read time.** A row's group amount is its stored amount at its epoch times the rates of every later rebase, as an exact fraction, rounded once. Recomputing from the originals means no rounding drift accumulates. A row in the new currency counts its exact original amount.
- **Still zero-sum:** each expense's composed total is re-allocated across its splits by the same largest-remainder rule, and the function asserts the group still sums to zero.
- **The preview shows every member's balance before and after**, and lists settled balances that rounding would reopen; the owner confirms anyway or cancels. A confirm refuses a stale preview (any write since, or a moved rate).
- **Edits across a rebase:** an edit opened before a rebase still works, with each row converted from its own epoch. The editor sends the epoch it was reviewed at, and if the group was rebased in between, the database refuses the save under the group lock ([`…_update_expense_expected_epoch.sql`](supabase/migrations/20261217130000_update_expense_expected_epoch.sql)). The user then checks the amount and rate in the new currency, so a typed rate is never applied to the wrong currency.
- **Audit trail:** each rebase is a row members can read: both currencies, the rate and its source (market snapshot or manual), who and when, and every member's net before and after. At most 10 per group, which keeps the exact arithmetic bounded.

Details: [`docs/fx.md` §9](docs/fx.md#9-currency-rebasing-20-what-12-must-keep-possible).

## Architecture

```mermaid
flowchart LR
  subgraph Browser
    UI["React client components<br/>lib/money previews"]
  end
  subgraph Vercel
    N["Next.js 16<br/>Server Components + Server Actions"]
    FX["GET /api/fx/refresh<br/>(daily cron)"]
  end
  subgraph Supabase
    AUTH["Auth<br/>email, Google, anonymous"]
    PG[("Postgres<br/>RLS reads<br/>SECURITY DEFINER writes")]
  end
  UI -- "actions, navigation" --> N
  UI -- "Turnstile token" --> AUTH
  N -- "user's session, publishable key" --> PG
  N -- "session cookies" --> AUTH
  FX -- "Bearer key" --> RATES["ExchangeRate-API"]
  FX -- "secret key, refresher RPCs only" --> PG
  AUTH -- "SMTP" --> MAIL["Forward Email"]
  GHA["GitHub Actions<br/>release.yml"] -- "db push: staging, then production" --> PG
  GHA -- "vercel deploy --prod" --> N
```

- The app talks to the database as the signed-in user, so RLS and the write functions decide what's allowed. Only the rate refresher holds a secret key, and it uses it for its three functions.
- A group page reads one `get_group_snapshot` document, a single SQL statement, so the activity list and the balances always come from the same moment.
- Code map: `app/` (routes, Server Actions), `lib/money/` (the pure money domain), `lib/fx/`, `lib/dashboard/`, `lib/settlements/`, `components/`, `supabase/migrations/`, `test/db/`, `e2e/`.

## Testing

Counts from the release run of `main` at `5339765` (2026-12-17, [run 50086971417](https://github.com/Avi-E-Koenig/expense-splitter/actions/runs/50086971417)):

| Kind                           | Count                                    | What they cover                                                                                                                        |
| ------------------------------ | ---------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| Unit and component (Vitest)    | 2,953 in 146 files                       | Money as properties with fast-check (allocations sum to the total, zero-sum balances, tie-breaks, 0/2/3-decimal currencies), FX, forms |
| Database (Vitest, local stack) | 1,094 in 25 files                        | Write functions and RLS called as real users: forged amounts, cross-group access, replays, concurrency, limits, rebases, TS vs SQL     |
| End-to-end, full stack         | 292 in Chromium                          | Guest, sign-up, reset, Google (stubbed), entry, edits, settling, filters, charts, rebase, account deletion, axe on each state          |
| End-to-end, browser only       | 104 runs in Chromium, Firefox and WebKit | Landing, theme without a flash, Turnstile, keyboard paths, reflow at 320px with 200% text                                              |
| Hosted acceptance              | 1 spec per release, on staging           | Confirmation, sign-in, password rules and reset against real hosted Auth                                                               |

Every user story in the spec and every core FM criterion is traced to its test in [`docs/acceptance.md`](docs/acceptance.md), with the gaps listed and sized.

## Performance

Lighthouse 13.8.0 on production, mobile form factor with simulated throttling, headless Chrome in incognito, **median of 3 runs** per page, 2026-12-17 ([`scripts/lighthouse.mjs`](scripts/lighthouse.mjs)):

| Page       | Performance | Accessibility | Best practices |
| ---------- | ----------- | ------------- | -------------- |
| `/`        | 100         | 100           | 100            |
| `/guest`\* | 100         | 100           | 100            |
| `/privacy` | 100         | 100           | 100            |

\* Measured before one-click start ([#170](https://github.com/Avi-E-Koenig/expense-splitter/pull/170)). Loading `/guest` now starts a demo, so a Lighthouse run against production would create guests, and it hasn't been re-run.

SEO wasn't measured (the spec's bar covers these three). The landing is interactive in a median of 0.97 s (simulated).

Lighthouse can't reach the signed-in group page, so a Playwright spec measures it. These are CI measurements against the local stack, not a hosted deployment:

- **Throttled mobile profile:** the dashboard painted in 1.7–2.2 s against a 3 s target. Layout shift there is asserted below 0.1 and measured 0.0005. Before the metric-matched font fallbacks ([#168](https://github.com/Avi-E-Koenig/expense-splitter/issues/168)), the same runs measured 0.06–0.18. Story 130 is Met.
- **Unthrottled:** CLS 0.
- **Adding an expense** on a 4× slower CPU: the optimistic row shows 37–59 ms after Save, and the server's confirmation arrives in 139–222 ms.

Conditions and every run: [`docs/perf.md`](docs/perf.md).

## Accessibility

- axe-core (WCAG 2.2 A/AA) runs on each state in the end-to-end suite: dialogs, sheets, errors, charts, both themes.
- Keyboard: a skip link, visible focus, focus trapped and restored in sheets and dialogs; the main paths run in Chromium, Firefox and WebKit.
- 44px touch targets at 375px; no sideways scroll at 320px with 200% text.
- Amounts never rely on colour alone (sign, icon and words). Currency codes are expanded for screen readers. Saves, settlements and "All settled up!" are announced through always-mounted live regions.
- Charts have table equivalents and focusable data points. Reduced motion turns every non-essential animation off.
- **Not done yet:** a scripted screen-reader pass (Orca or VoiceOver) over the main flows.

## Release pipeline

Production changes only through [`release.yml`](.github/workflows/release.yml), on every push to `main`:

```
tests → migrate staging → smoke the candidate against staging → hosted auth acceptance
      → migrate production → deploy → verify and smoke production
```

- Vercel's own deploys of `main` are off, so code can't go live before its migrations.
- A read-only check follows each migration. Migrations must stay backward-compatible ("expand, then contract"), because a failed deploy leaves the new schema under the old code.
- A release whose commit is no longer `main`'s head refuses to migrate or deploy, so a queued or re-run job can't ship over a newer release.
- Pull request previews run against a separate staging project with public values only; a build guard fails any preview that holds a credential.

Order, safeguards and recovery: [`docs/release.md`](docs/release.md).

## What tripped us up

- **Rounding across two languages.** TypeScript and SQL had to agree to the minor unit. Postgres rounds half away from zero and loses digits in `numeric` division, so the SQL side has its own half-even rounding, and a differential test runs both on generated inputs, JPY and KWD included.
- **Writes whose outcome is unknown.** A save that times out may still have committed. Every ledger write carries a client request id and the database keeps a receipt per id. The receipt is checked before the expense's version, so the retry returns the first result instead of saving twice, even if the expense was edited or deleted in between.
- **Dialogs with a save in flight.** Review kept finding races: a sheet that closed or reopened while its save was pending, a refusal message shown against a newer revision. Each became a rule (a pending write owns its form; refusals are keyed to the revision) with a test.
- **Flaky end-to-end tests on a shared stack.** Specs that signed up guests while another spec counted them interfered, so `e2e/dashboard.setup.ts` now creates the shared guests before any test runs. A retry once hid a layout-shift regression by measuring a warmer page, so the perf spec runs with retries off.

## What I learned

- **Put each rule where it can't be skipped.** Validating money in the browser felt like enough until I listed what a modified client could send. Moving every financial write into Postgres functions that check membership themselves turned the UI into a preview, and let the tests call the database as a real user would.
- **Exact money is a set of decisions, not a library.** Integer minor units, one rounding at a named point, and an independent reference to test against did more than a decimal type would have.
- **Write races down as a table.** Concurrency bugs kept arriving one review round at a time until the tests listed the combinations (fresh or retried, committed or not, before or after a rebase). After that, review found design gaps rather than missed cases.
- **Directing AI agents is a spec-and-review job.** The quality came from numbered stories traced to tests and a second model reviewing every pull request, not from the first draft of the code.

## Continued development

- Page the activity list in SQL, which first means computing balances and charts there ([#175](https://github.com/Avi-E-Koenig/expense-splitter/issues/175)).
- Production monitoring: a scheduled synthetic check of the critical flows ([#169](https://github.com/Avi-E-Koenig/expense-splitter/issues/169)).
- A scripted screen-reader pass.
- After a guest signs up, ask whether to keep the demo groups ([#162](https://github.com/Avi-E-Koenig/expense-splitter/issues/162)), and limit amount decimals per currency as you type ([#163](https://github.com/Avi-E-Koenig/expense-splitter/issues/163)).

## Known limitations

- **The server reads the whole ledger** for each group page and each "Load more". The list is paged in the browser, but balances, charts and direct debts are computed from every row. Paging in SQL means moving those summaries into SQL first: [#175](https://github.com/Avi-E-Koenig/expense-splitter/issues/175). The database caps expenses at 1,000 per group, but settlements have no count limit.
- **No automatic guest cleanup.** Guest data stays in the database, as the privacy page says. There is no retention job.
- **No production monitoring** beyond the release's smoke checks yet: planned in [#169](https://github.com/Avi-E-Koenig/expense-splitter/issues/169).
- **No scripted screen-reader pass** has been run.
- The real Google round trip is checked by hand on production; the automated tests use a stubbed provider.
- Concurrent editors don't see each other's changes live; an edit against a stale version gets a conflict screen instead.
- One payer per expense.

## Local development

Requirements: Node.js 24 (`nvm use`), and Docker running for the local Supabase stack (on WSL: Docker Desktop with WSL integration). Everything else, the Supabase CLI included, is pinned in `package.json`.

```sh
npm ci
cp .env.example .env.local
npm run db:start        # local Supabase + Mailpit; migrations apply on start
npm run db:status       # copy the local URL and keys into .env.local
npm run dev             # http://localhost:3000, then open /guest
```

`npm run db:stop` stops the stack; `npm run db:reset` rebuilds the database from the migrations. Locally, Turnstile uses Cloudflare's always-pass test key and Mailpit catches auth emails. Development and tests never need production credentials.

| Service              | URL                                                     |
| -------------------- | ------------------------------------------------------- |
| App (`next dev`)     | http://localhost:3000 (`npm run dev -- --port <n>`)     |
| Supabase API         | http://127.0.0.1:54321                                  |
| Postgres             | postgresql://postgres:postgres@127.0.0.1:54322/postgres |
| Supabase Studio      | http://127.0.0.1:54323                                  |
| Mailpit (test inbox) | http://127.0.0.1:54324                                  |
| E2E server           | http://localhost:3100 (`PORT=<n> npm run test:e2e`)     |

The Supabase ports come from `supabase/config.jsonc`. To run a second stack side by side, change them there (and `project_id`) in that checkout only.

| Script                                     | What it does                                           |
| ------------------------------------------ | ------------------------------------------------------ |
| `npm run dev`                              | Next.js dev server                                     |
| `npm run build` / `start`                  | Production build / serve it                            |
| `npm run lint`                             | ESLint                                                 |
| `npm run typecheck`                        | Route types (`next typegen`) + `tsc`                   |
| `npm test`                                 | Vitest unit and component tests                        |
| `npm run test:e2e`                         | Playwright + axe against a production build, 3 engines |
| `npm run test:db`                          | Database tests (TS-vs-SQL money parity); stack running |
| `npm run format[:check]`                   | Prettier                                               |
| `npm run db:start`/`stop`/`reset`/`status` | Local Supabase stack                                   |

First e2e run: `npx playwright install chromium firefox webkit`. The full-stack specs also need `E2E_SUPABASE=1` and the local keys in the environment, as [`ci.yml`](.github/workflows/ci.yml) sets them.

**Environment variables:** `.env.example` is the template. [`docs/env-inventory.md`](docs/env-inventory.md) lists every variable, dashboard setting and CI secret with its purpose and where it is set (names only, never values).

**Design tokens:** `starter/tokens.css` and `starter/tailwind.css` from Frontend Mentor's brand kit are imported unchanged by `app/globals.css`, so colours, type and spacing have one source.

## AI collaboration

I directed this project and made the decisions: scope, the architecture ("TypeScript previews, Postgres decides"), the money rules, the UX trade-offs, what to cut, and every merge. **Claude Code agents wrote the code**, the tests and these docs, ticket by ticket from the spec in [issue #1](https://github.com/Avi-E-Koenig/expense-splitter/issues/1). **GPT reviewed every pull request** before it merged, and its findings were fixed or filed as issues. I didn't type most of the lines; I reviewed the work, asked for changes, and can explain the design and its trade-offs.

What worked: a written spec with numbered stories, acceptance traced to tests, and a second model reviewing the first one's work. Review caught real bugs that the tests had passed, such as the dialog races above and session responses that could be cached.

## Author

- Frontend Mentor: [@Avi-E-Koenig](https://www.frontendmentor.io/profile/Avi-E-Koenig)
- GitHub: [@Avi-E-Koenig](https://github.com/Avi-E-Koenig)
