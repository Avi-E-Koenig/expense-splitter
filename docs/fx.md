# Exchange rates (#12): plan and contract

Status: **contract**. Built so far: `lib/fx/` (#50), the cache and `fx_pair` (#125), the refresher (§4: `fx_refresh_state`, its three RPCs, the cron route, Bearer auth), and the write RPCs (§5–6, `20261216120000_fx_write_rpcs.sql`) with `lib/fx/cross.ts` and its differential test (§3). Still to build: the UI (§7). Three PRs, all "Part of #12":

1. **DB** (the schema slot, after #114): tables, RPCs, tests. It rewrites `save_expense`, `record_settlement` and `update_expense`, whose earlier changes (#76, #10's split types, #11's edits) are already on main.
2. **Refresher**: the route that fills the cache.
3. **UI**: preview, override, freshness, rows and details.

All three are owned by one desktop worker (W20) since the laptop lanes retired.

Decisions taken (orchestrator, 2026-12-16):

- One provider call a day, base USD. Every other pair is derived.
- Bearer authentication, so the key is never in a URL.

Approved (2026-12-16):

- The Vercel cron entry in `vercel.json` (Avi).
- The `proxy.ts` matcher exclusion for `api/fx`, kept minimal and with a proxy test (orchestrator).
- `CURRENCY_API_BASE_URL` is already gone from Vercel.

Done (Avi, 2026-12-16): the three production variables (§0) exist, Sensitive and Production only, checked by name in the Vercel project (values never read).

No new dependency and no paid plan.

## Spec coverage

- Stories 67–71, 73, 81, 84, 87, 88, 97, 103, 110, 127 (currency names), 131 (the trusted daily job).
- #12's acceptance criteria and the GPT review of #50 (comment on #12).

## 0. Env provisioning (before the refresher ships)

**Found 2026-12-16** (the orchestrator's read-only check of the Vercel project):

- Production had none of the three variables the refresher needs. `docs/env-inventory.md` had said "Set" for all three; main corrected that to "Not set yet", and this PR marks them set now that Avi has added them (below).
- No app code uses a secret key today:
  - the guest seed runs as the signed-in user, through `seed_guest()`;
  - `lib/supabase/` has only the session clients (`server.ts`, `browser.ts`, `proxy.ts`);
  - `SUPABASE_SECRET_KEY` is used only by `scripts/check-keys.mjs` and `scripts/smoke-auth-user.mjs`, run locally from Avi's env file.

| variable              | target              | what it is                                                                                                                                                                  | made by                                                    |
| --------------------- | ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| `CRON_SECRET`         | **Production only** | 32 random bytes, hex. Vercel's cron sends it as `Authorization: Bearer …`; the route compares digests.                                                                      | Avi, generated straight into a private file                |
| `CURRENCY_API_KEY`    | **Production only** | The ExchangeRate-API key (already held privately).                                                                                                                          | Avi                                                        |
| `SUPABASE_SECRET_KEY` | **Production only** | A **dedicated** Supabase secret key named `vercel-fx-refresher`, so it can be revoked without touching the others. The refresher uses it only for the three refresher RPCs. | Avi, in the Supabase dashboard (API keys → new secret key) |

All three are marked **Sensitive** in Vercel, which means write-only: nobody can read them back. What is actually enforced in code (`lib/deploy-env.ts`): a **preview** build that has any of them fails, and any `NEXT_PUBLIC_*` credential fails every build. A **local** build may hold them (the local stack's secret key, a test `CRON_SECRET`), and nothing checks that production has them: that is the job of the check below.

**How Avi adds them** (done once on 2026-12-16; kept for rotation). These are Avi's commands. Neither the orchestrator nor any worker ever sees a value, and **a value must never be typed into a `!` command**, because `!` output lands in the conversation.

1. **`CRON_SECRET`**: generate it straight into a private file, and pipe it from there. The value is never printed, so this one is safe as a `!` command:
   ```sh
   umask 077; mkdir -p ~/.config/expense-splitter
   openssl rand -hex 32 > ~/.config/expense-splitter/cron_secret
   npx vercel@<pinned> env add CRON_SECRET production --sensitive < ~/.config/expense-splitter/cron_secret
   ```
   Manual recovery (§4) reads the same file: `curl -H "Authorization: Bearer $(cat ~/.config/expense-splitter/cron_secret)" …`.
2. **`CURRENCY_API_KEY`** and **`SUPABASE_SECRET_KEY`**: in the Vercel dashboard (Settings → Environment Variables → Production only, Sensitive), or `vercel env add … production --sensitive` in Avi's **own** terminal. Never as a `!` command, because a CLI prompt may echo what is pasted.
3. **Redeploy** production (release.yml) so the new values reach the functions.

**Checks** (`scripts/check-keys.mjs`, run by Avi from his private env file, values never printed):

- **`CURRENCY_API_KEY`**: the existing entry moves to `GET /v6/latest/USD` with `Authorization: Bearer` (§1).
- **`SUPABASE_SECRET_KEY`**: the existing entry stays.
- **`CRON_SECRET`** (new):
  - Format check: 64 hex characters.
  - Then `GET https://split.avi-koenig.dev/api/fx/refresh?check=1` with the bearer. In check mode the route checks the secret and whether its three variables are present, and answers 204, or 503 naming the missing variable. It claims no lease, calls no provider and spends no budget.
  - What that proves: `CRON_SECRET` is the deployed value, and the other two are **present**. It does not prove `CURRENCY_API_KEY` or `SUPABASE_SECRET_KEY` are valid; the `check-keys.mjs` entries above (run from Avi's env file) and the first real run do that.

**`.env.example`** already lists all three (local: the stack's secret key, an optional API key since tests stub the provider, and any string for `CRON_SECRET`). The refresher PR adds a comment there pointing to this section.

**Service-role client: new.**

- `lib/supabase/admin.ts`: `import 'server-only'`, `createClient` from `@supabase/supabase-js` (already a dependency, so nothing new).
- Options: `auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false }`, no cookies.
- It is built per request, inside the refresher route only.
- A unit test pins that nothing outside `app/api/fx/` imports it.

## 1. Provider

ExchangeRate-API v6, `GET https://v6.exchangerate-api.com/v6/latest/USD` with `Authorization: Bearer <CURRENCY_API_KEY>` ([docs](https://www.exchangerate-api.com/docs/authentication)).

- The key goes in the header only, never in the path. Done in the refresher PR: `lib/fx/provider.ts` (`fetchLatestRates`) and `scripts/check-keys.mjs` both send `Authorization: Bearer`, and the URL carries no credential.
- Its test changes with it: the `provider.test.ts` assertion that the URL is `…/${KEY}/latest/USD` is replaced by two checks: the URL is exactly `…/latest/USD` and contains no credential, and the request carries exactly `Authorization: Bearer <key>`.
- `redirect: 'error'`, `cache: 'no-store'`.
- `lib/fx/provider.ts` keeps its strict parsing, size cap and redacted `FxError`.
- One call a day ≈ 31 a month on the 1,500 free tier. The budget in §4 caps every trigger.

## 2. Storage: whole snapshots, never mixed

A snapshot is one provider answer: its `time_last_update_unix`, its `time_next_update_unix` and the USD→X rates it carried. Snapshots are append-only.

```
fx_snapshots(
  id bigint identity primary key,
  provider_updated_at timestamptz not null unique check (isfinite(...)),
  next_update_at timestamptz not null check (isfinite(...)),  -- stored capped (policy.ts)
  fetched_at timestamptz not null default now() check (isfinite(...)),
  check (next_update_at between provider_updated_at and provider_updated_at + 25 h)
)
fx_snapshot_rates(
  snapshot_id bigint not null references fx_snapshots,
  quote text collate "C" not null
    check (quote <> 'USD' and money.minor_units(quote) >= 0),
  rate numeric not null  -- 1 USD = rate quote; same checks as expenses.fx_rate
    check (rate <> 'NaN' and rate > 0 and rate <= 1000000000 and scale(rate) <= 12),
  primary key (snapshot_id, quote)
)
```

USD itself is implicit (rate 1) and never stored (`quote <> 'USD'`). `quote` is `COLLATE "C"` so `fx_pair`'s byte-wise lookups use the primary key. This is what #125 builds.

**Pair rule:**

- The rate for A→B comes from **the newest snapshot that holds both legs**. Both legs always come from that one snapshot, and the pair's freshness is that snapshot's times.
- When the newest snapshot omits a leg, the pair falls back to the last snapshot that had both, with **that** snapshot's (older) freshness. A stale leg is never shown as fresh.
- Snapshots are kept (≈ 12 rate rows a day). Pruning, if ever, keeps for **every supported pair** the newest **complete** snapshot for it, i.e. the newest one holding both legs (for a USD pair, the one leg). Keeping only the newest snapshot per quote is not enough: after partial answers, two quotes' newest snapshots can differ, and the pair would lose its whole-snapshot fallback.

**Reads:**

- RLS gives `authenticated` SELECT on both tables (market rates aren't secret; guests are authenticated). No API role has any write grant.
- The app reads rates only through `fx_pair` (§3), so the preview and the write share one SQL path: the **preview shows and converts with the rate `fx_pair` returns**.
- `fx_pair` is `SECURITY DEFINER`, `STABLE`, read-only, `search_path ''`, executable by `authenticated`. It needs `money.round_half_even`, and the `money` schema is owner-only, as with #27.

## 3. Cross rates: exact, rounded once

Each stored leg has at most 12 decimals, so it is an integer coefficient over 10¹²: `usd[A] = a / 10¹²` and `usd[B] = b / 10¹²`.

- **The rate**:
  - A→B = b / a, rounded **once**, half-even, to 12 decimals: `r = money.round_half_even(b × 10¹², a)`, then `rate = r × 0.000000000001` (`money.cross_rate`). Integers only in, which is what `round_half_even` takes.
  - Bounds: legs are in (0, 1e9] with ≤ 12 decimals, so `a, b ∈ [1, 10²¹]`, `b × 10¹² ≤ 10³³` and `r ≤ 10³³`; all exact in `numeric`. The scaling is a **multiplication**, never `÷ 10¹²`: Postgres numeric division keeps only about 16 significant digits (`999999999123456789012 / 10¹²` gives `999999999.12345679`).
  - A = USD: the rate is `usd[B]` exactly.
  - B = USD: `10¹² / a`, rounded the same way.
  - Same currency: 1.
- **Rejected**: a rounded rate of 0 or above 1e9 counts as no rate (`missing`), never a clamped one. Exactly 1e9 is a rate.
- **Rate domains**, one per use, the same in every layer:
  - **Stored** (columns, `fx_pair` output): > 0, **≤ 1e9 inclusive**, ≤ 12 decimals. A server rate is never re-validated with the entry rule below: the client parses rates it receives with the stored domain. Today `lib/money/convert.ts` `parseRate` (9 integer digits) rejects exactly 1e9; the **later #12 PR** adds that stored-domain parse for server rates.
  - **Manual entry** (decided by Avi, 2026-12-16): > 0, **< 1e9** (at most 9 integer digits), ≤ 12 decimals, plain digits with an optional fraction (`0.5`; `.5`, `+1`, exponents and spaces are refused, as `lib/money/decimal.ts` does), at most 24 characters. The SQL validation of `p_manual_rate` (§5) applies exactly this strict rule, so the form and the RPC refuse the same strings.
  - **Provider input** is a different grammar, raw JSON number text: `lib/fx/rate-text.ts` accepts scientific notation (`1.5e-7`) and quantizes decimals past 12, half-even. Its **normalized output** is a plain decimal in the entry domain (> 0, < 1e9, ≤ 12 decimals), and only that output reaches `fx_apply_snapshot` (which re-checks it with the column rule). The strict grammar above is for manual entry only; it is never applied to the raw provider text.
- **Conversion**: that stored 12-decimal rate is what goes on the row (`fx_rate`) and into `money.convert(amount, rate × 10¹², 10¹², from, to)`. The rate shown, stored and used is the same number. The row keeps it as entered; after a currency rebase, group-currency figures are composed at read time (§9).
- **Allocation**:
  - The original total is allocated by the weights (shares, original currency).
  - The converted total is converted **once**, then allocated by the **same** weights (owed, group currency).
  - Neither allocation is derived from the other.
- **TS mirror**: `lib/fx/cross.ts` exists **only for the differential property test** against `money.cross_rate` (as convert and allocate are tested today). The preview never computes a cross rate itself: it uses `fx_pair`'s.
- **Boundary tests**:
  - half-even ties at the 12th decimal;
  - 0-decimal (JPY, KRW) and 3-decimal (KWD, BHD) currencies, both ways;
  - maximum amounts (999,999,999,999,999 minor) at extreme rates;
  - a positive amount that converts to 0, which is rejected for new writes (`AMOUNT_CONVERTS_TO_ZERO`).

## 4. Refresher

`GET /api/fx/refresh` is a Node route handler, run by the Vercel cron (approved) or by hand. `?check=1` only verifies the secret and the variables (§0).

**Launch switch:** `FX_REFRESHER_LIVE` in `lib/features.ts`, on since 2026-12-17. While it is false an authorised real run answers 503 `disabled` without claiming or calling the provider, and `?check=1` still works, so the production variables can be checked first. The cron entry is in `vercel.json` either way. Turning it on is Avi's call. The answers and their meanings are in `docs/release.md` (Recovery).

### The endpoint

- **Fails closed**: with no `CRON_SECRET` set it answers 503, without calling anything.
- **Secret check**: `Authorization: Bearer <CRON_SECRET>` is compared as SHA-256 digests with `timingSafeEqual`, so the comparison is fixed-length.
- **Responses**: `Cache-Control: no-store`. The body is a small status JSON and never echoes an error's text.
- **Excluded from session upkeep**: `api/fx` is added to the `proxy.ts` matcher's exclusions. Approved; minimal, with a proxy test like #70's.

### A run

1. **Claim.** `fx_claim_refresh(p_lease_seconds)` returns a **unique token** or null. It returns null when:
   - a live lease exists;
   - the breaker is open;
   - the newest snapshot isn't due (`nextRefreshAt` in DB terms);
   - the last attempt was less than 15 minutes ago;
   - this month's attempt budget is spent.

   A successful claim counts the attempt: `attempts_month` and `month_key` are persisted, so the budget holds across every trigger. The budget is **60 a month**, a code constant: daily runs plus retries, far below 1,500. Every check uses the DB clock (`now()`).

2. **Fetch** USD with Bearer auth.
3. **Apply.** `fx_apply_snapshot(p_token, p_provider_updated_at, p_next_update_at, p_rates jsonb)` does all of this in one transaction:
   - checks that the token matches and that its lease hasn't expired in DB time;
   - rejects a `provider_updated_at` more than 5 minutes ahead of `now()`;
   - rejects one not newer than the newest stored (no out-of-order or duplicate snapshot);
   - caps `next_update_at` at updated + 25 h;
   - filters the quotes:
     - Only supported codes (`money.minor_units`) are kept. Unknown codes are **ignored**, not an error: the v6 answer carries about 160 codes. `provider.ts` already sends only supported ones, so this is a second line of defence.
     - **USD is dropped before the insert** (the answer carries `USD: 1`; the column refuses it).
     - A supported quote that is **missing** doesn't fail the snapshot. What is there gets stored, and pairs fall back by the rule in §2.
     - A supported quote with an **invalid** rate rejects the whole snapshot, as `provider.ts` does: one tampered value means none is trusted.
     - A snapshot with no supported **non-USD** quote is rejected (USD doesn't count);
   - inserts the snapshot and its rates, updates the state (`last_success_at`, failures reset) and releases the lease.
4. **Or on failure**, `fx_record_failure(p_token, p_code)` (same token rule) records the code. Two kinds, never mixed:
   - **Quota or credential errors** (`quota-reached`, `invalid-key`, `inactive-account`, `MISSING_KEY`, `INVALID_KEY_FORMAT`) open the **breaker for 24 h**.
   - **Anything else** (timeout, outage, 5xx, a refused redirect, an invalid answer) is **transient**: no breaker, only the 15-minute retry cooldown, subject to the budget.

**Clock and untrusted snapshots** (GPT review of #134):

- Every refresher RPC reads `clock_timestamp()` after it holds the state row's lock, never `now()` (the transaction's start). So a call that waited past a lease's expiry sees the lease as expired.
- A stored snapshot dated more than 5 minutes ahead of the clock (a bad row, or a clock that went back) is untrusted, as in `policy.ts`. The claim's due check, the apply's ordering check and `fx_pair` all skip it, so the next real answer is accepted and served instead of being refused on every run.
- When a real answer is applied past it, the untrusted row is quarantined for good: listed in `fx_snapshot_quarantine` (with the snapshot that superseded it), which the same three queries skip. It stays out once the clock catches up. `fx_snapshots.quarantined` mirrors that list (kept in step by a composite FK and the post-migrate check), so the provider time is unique among live snapshots only (a partial unique index replaces #125's `UNIQUE`). A real answer dated exactly at a quarantined row's time is therefore stored and served (review round 3). History stays append-only; the table is RLS-on with no policy and no grant (the orchestrator's call, round 2 of the GPT review).

Every refresher RPC is `service_role` only. That's a deliberate carve-out in the post-migrate privilege check, which today forbids `service_role` EXECUTE on every public function: these three are allow-listed by name. Authenticated tests show that users can't call them and can't write either table.

### Schedule

- The provider updates about 00:00 UTC. Hobby crons are daily, with **hourly** precision.
- The cron is `0 1 * * *`, so it fires between 01:00 and 01:59.
- A run that fires before the update would see "not due" and lose a day. To prevent that:
  - the cron sits an hour after the update;
  - `STALE_GRACE_MS` grows from 1 h to **3 h** (refresher PR), so the hour of jitter never shows "outdated".

### Manual recovery

`curl -H "Authorization: Bearer $CRON_SECRET" https://split.avi-koenig.dev/api/fx/refresh`, run by Avi. It obeys the same lease, due-time and budget rules. This goes in `docs/release.md` with what each status answer means.

### State

`fx_refresh_state` is a singleton (service_role only):

| column          | what it holds                 |
| --------------- | ----------------------------- |
| lease_token     | the live claim's token        |
| lease_until     | when that claim expires       |
| last_attempt_at | the last claim                |
| last_success_at | the last applied snapshot     |
| failures        | consecutive failures          |
| breaker_until   | when the breaker closes again |
| last_error_code | the last failure's code       |
| month_key       | the month the budget counts   |
| attempts_month  | attempts so far in that month |

## 5. Writes: `save_expense`, `record_settlement` (and #11's update)

**New parameter** `p_manual_rate text default null`: a decimal string, validated in SQL with the **entry** domain of §3 (the same rule as the form), canonicalised (no leading or trailing zeros), with direction "1 currency = rate group currency".

**Order inside the RPC:**

1. Arguments.
2. **The group lock.**
3. Membership.
4. **Receipt lookup.**
5. Group checks.
6. **Rate resolution.**
7. Convert, allocate, write.

Resolving after the receipt lookup means a replay returns the stored result whatever the cache holds now. That holds after a refresh, after the snapshot it used has expired, and after it is deleted.

**Request hash:**

- Unchanged (`'v', 1`, same keys) when `p_manual_rate` is null, so existing receipts still match.
- When present, the key `manual_rate` is added with the canonical text.
- Tests: a legacy receipt without FX fields replays, and a manual rate written as `0.50` or `0.5` hashes the same (`.5` is refused before hashing, §3).

**Resolution:**

1. **Expense in the group currency**: rate 1, source `market`, no timestamp. A manual rate here is **rejected** (`FX_RATE_NOT_ALLOWED`).
2. Foreign currency, a manual rate is given: source `manual`, no provider timestamp. **The cache is never touched.**
3. Foreign currency, a pair exists in the cache (§2–3): source `market`, `fx_provider_ts` = that snapshot's `provider_updated_at`. A stale pair is still used.
4. Otherwise: `FX_RATE_REQUIRED`.

**Stale at save is stored, not reconstructed.** The RPC decides whether the market pair it used was stale (the `lib/fx/policy.ts` rule, mirrored in SQL on the DB clock) and stores that **boolean beside the rate** on the expense or settlement row (false for identity and manual rates). The details view (§7) shows that stored value; it is never recomputed later from `fx_provider_ts`, because the rule and the clock it was judged against would no longer be the same. The column goes on `expenses`/`settlements` in the write-RPC PR, not on the FX tables.

**Source is decided by the server.** The signature has no source, converted amount, rate-for-market or allocation parameter. There is nothing to forge, and a test passes extra JSON fields to prove it.

**Edits (#11's update RPC):**

Two different "same currency" cases, kept apart:

- **Expense currency unchanged, and it is the group currency**: the rate stays 1. A manual rate is rejected (`FX_RATE_NOT_ALLOWED`), as for a new expense.
- **Expense currency unchanged, and it is foreign**: the stored rate, source, `fx_provider_ts` and stale-at-save flag are all kept, whatever the cache holds (story 87).
  - With a new manual rate: the stored rate is replaced by it (source `manual`, stale-at-save false). Only a foreign-currency expense can take one.
- **Currency changed**: resolved afresh as above (story 88), with a fresh stale-at-save flag.

**Response** (adds to today's): the authoritative `fx_rate` (text), `fx_source`, `fx_provider_ts`, `group_amount_minor`, and each member's `share_minor` and `owed_minor`. Every bigint is a string, so nothing is lost in JSON. The client compares these with its preview and announces any difference (story 73).

## 6. Foreign settlements and the net cap

The cap is in the group currency. Balances aggregate past the transaction limit (`group_balances` nets in bigint, up to 2⁶³ − 1), so the **effective cap** is `min(|payer net|, recipient net, 999,999,999,999,999)`: one settlement is a transaction. A payment in another currency must fit after its half-even conversion.

- **Settle in full** is offered only when the whole balance fits one transaction (`min(|payer net|, recipient net) ≤ 999,999,999,999,999`). Otherwise the form offers the effective cap and says more payments are needed.

- **`max_original`** is the largest payment-currency minor amount `x` with `1 ≤ conv(x) ≤ cap` and `1 ≤ x ≤ 999,999,999,999,999`, where `cap ≤ 999,999,999,999,999` (group minor units) too.
  - `conv(x)` is exactly `money.convert`'s formula: `round_half_even(x × num, den)`, with the rate as `num / den` (`rate × 10¹² / 10¹²`) and the currency scales folded in (`num × 10^(exp(group) − exp(payment))`, or `den × 10^(exp(payment) − exp(group))` when negative). It is evaluated without `convert`'s range check, so a too-large `x` just doesn't fit instead of raising.
  - **No closed form.** `floor(cap / rate)` is wrong near ties: at rate 0.01 (same scales) and cap 2, `x = 250` converts to 2.5 → **2** (half-even) and fits, so the max is 250, not 200.
  - **Exact bounded binary search** over `x ∈ [1, 999,999,999,999,999]`: `conv` is non-decreasing in `x`, so search the largest `x` with `conv(x) ≤ cap`. At most 50 steps (⌈log₂ 10¹⁵⌉), each in exact `numeric`; a code-level step bound raises if exceeded.
  - It is returned as the `AMOUNT_EXCEEDS_BALANCE` detail, **in the payment's currency**. For a group-currency payment that equals today's cap, so nothing breaks. The settle UI (and #11's code) must read the detail in the payment currency from now on.
- **`NO_PAYMENT_FITS`**: only when **no** positive payment converts to a positive amount within the cap, i.e. the largest `x` with `conv(x) ≤ cap` has `conv(x) = 0` (or doesn't exist). A small `x` that rounds to 0 alone is not enough: a larger one may convert to 1. The form says so and offers the group currency. A payment that converts to 0 is refused as `AMOUNT_CONVERTS_TO_ZERO`.
- **No exact-payoff promise**: a foreign payment can't promise an exact payoff. A suggestion recorded in another currency shows "about" and the remainder that rounding leaves. "Settle in full" is offered in the group currency only.

## 7. UI (the third PR)

- **Entry**:
  - The currency selector sits beside the amount (story 57).
  - When the currency isn't the group's: "≈ $16.08 · 1 JPY = 0.0067 USD · updated 3 h ago", or **outdated · updated 3 days ago** when stale.
  - "Edit rate" reveals `1 JPY = [____] USD`.
  - A manual rate shows a "Manual rate" flag. A rate outside 0.01×–100× of market gets a warning (not a block), linked by `aria-describedby`.
  - No rate: the rate input shows from the start, required, with the reason.
- **Editing** (#165, stories 86/88): the same controls in the editor.
  - While the expense stays in its own foreign currency and no rate is typed, the form shows the saved rate ("Saved rate kept · Manual rate", its source as in Details, "outdated when saved" from the stored flag) and sends no `p_manual_rate`: `update_expense` keeps it (§5), so a missing or failed market read never blocks the edit.
  - "Edit rate" types a new one (sent as `p_manual_rate`); "Keep the saved rate" clears it again.
  - Another currency clears a typed rate and is resolved afresh (market, or required when there is none); switching back to the expense's own currency shows the saved rate again. The group currency shows no rate.
  - A row saved at an earlier epoch (§9) shows its rate to the currency it was saved in and "converted to <current> after a currency change". Its ≈ preview is the read-time composition: converted at the saved rate, then through every later rebase, as `update_expense` and the read do. Matching codes don't skip it: after USD→EUR→USD a row from the first USD epoch still composes (the epoch, not the code, decides). The reader carries each row's `fx_epoch`, and the entry context the group's epoch and rebases.
  - The draft's currency is always explicit, and a typed rate is bound to the group currency it was typed against. If the group's currency changes while the editor is open (a rebase doesn't bump the expense's version), the editor says so and holds every save until the user continues; continuing drops a typed rate for another group currency, never reusing it. The add form refuses such a rate too. The server enforces it too (#173): the editor sends the epoch it reviewed (`p_expected_epoch`), and `update_expense` refuses a mismatch under the group lock with `GROUP_CURRENCY_CHANGED` (PT409, detail `"<epoch> <currency>"`), after the receipt lookup (a committed write still replays) and before the rate is resolved, so a rebase in another tab can't make a typed rate be read against the wrong currency. The editor then shows the same notice, and "Continue editing" waits until the page has the new currency. An unconfirmed edit restored from storage is reviewed against its stored epoch (its currency read from the rebase list), so after a rebase it is reviewed before it is retried; an untouched one retries under its own request id (the epoch isn't in the request hash) so a committed write replays. Every retry carries the epoch reviewed now, a request stored before the epoch was sent included. An answer from any other epoch than the page's (a committed edit replayed after a rebase), or a replayed receipt that doesn't say its epoch, names no converted amount and leaves the row busy until the snapshot has it. A kept rate converts directly only when saved at today's epoch, compared as epochs: an exact-reciprocal round trip multiplies to 1 and still composes.
  - The announcement compares in today's group currency (`effective_group_amount_minor`). A saved edit's row, until the snapshot has it, is rebuilt from the RPC's answer (rate, source, quote, epoch, shares and debts; a kept-epoch row's debts are the composed total over the stored ones), not the preview's; an answer it can't be rebuilt from keeps the expense busy until then.
  - A version conflict's "Save mine anyway" says the rate and amount it will apply first (their saved rate when the currency is unchanged and no rate is typed).
- **After save**: the preview is compared with the RPC response. A difference is announced: "Saved at the current rate: $16.10 (the preview said $16.08)".
- **Rows**: the original amount and the converted amount (already there). After a rebase the converted amount is the read-time composition (§9); the stored row is unchanged.
- **Details**:
  - the rate with its direction;
  - its source (Market, updated …; Manual rate; Sample data);
  - outdated when the row's stored stale-at-save flag (§5) is set.
- **Screen readers**: currency codes are expanded ("Japanese yen") by `lib/fx/display.ts`, everywhere a code is shown (story 127).
- **Small balances (story 110)**: the under-USD 1 threshold uses a **fresh** USD pair only. When the pair is stale or missing, every balance is shown.
- **CSV** (#23 note): an `Amount (<group currency>)` column: `group_amount_minor` at epoch 0, the read-time composition (§9) after a rebase.

## 8. Tests

**DB** (`test/db/`, real users):

- resolution order and same-currency override rejection;
- stale and missing pairs;
- the mixed-snapshot fallback (§2);
- the rounding boundaries (§3);
- `AMOUNT_CONVERTS_TO_ZERO`;
- the receipts cases (§5);
- a rate refresh between preview and write, for both RPCs;
- foreign settlement caps: `max_original`, `NO_PAYMENT_FITS`, concurrent settlements;
- a regression with **accumulated debt above the transaction limit** (several maximum expenses, net > 999,999,999,999,999): the cap is the limit, a payment of exactly the limit is accepted, one more minor unit is refused, and no full-settlement offer is made;
- the refresher:
  - lease fencing (an expired or foreign token is rejected; two claims, one winner);
  - future and out-of-order snapshots rejected;
  - the budget;
  - the breaker (quota and credential codes only) versus the 15-minute transient cooldown;
  - users can't call any refresher RPC or write any FX table;
  - a manual rate leaves the cache byte-identical;
- the TS↔SQL cross-rate differential.

**Route** (unit, with a stubbed fetch):

- no secret → 503;
- wrong secret → 401 (timing-safe);
- quota or credential error (`quota-reached`, `invalid-key`, `inactive-account`, missing or malformed key) → 24 h breaker;
- outage, timeout, 5xx or an invalid answer → transient: no breaker, next claim refused for 15 minutes, then allowed (budget permitting);
- a redirect is refused;
- no key in any thrown or logged text.

**e2e** `dashboard-fx*`, with snapshots loaded as fixtures:

- the preview;
- an override and its warning;
- the outdated badge;
- the required rate when missing;
- the announcement when the confirmed amount differs;
- axe and 320px/200% for the new states.

## 9. Currency rebasing (#20): what #12 must keep possible

Avi's decisions on #20 ([comment](https://github.com/Avi-E-Koenig/expense-splitter/issues/20#issuecomment-7773630553), 2026-12-16):

- **Rows are kept as entered.** An expense or settlement keeps its amount, currency, `fx_rate`, `fx_quote_ccy`, epoch and stale-at-save flag. A rebase never re-converts or rewrites them.
- **Composed at read time.** Balances, the group snapshot, the CSV export and charts take each row's stored group amount at its epoch and compose the rebase rates of every **later** epoch.
  - The composition is an exact fraction (numerator and denominator in `numeric`), rounded **once**, half-even, to the current group currency's minor units.
  - **Cap: at most 10 currency changes per group** (Avi, 2026-12-16), so `k ≤ 10`.
  - **Precision bounds**: each epoch's rate has `num ≤ 10²¹` over `den = 10¹²`. Minor units add a scale factor per step, `10^(exp(new) − exp(old))`, between 10⁻³ and 10³ (JPY→KWD at rate 1 multiplies the minor amount by 1000; KWD→JPY divides by 1000). Over `k` changes the scales telescope to `10^(exp(current) − exp(original epoch))`, at most 3 digits either way, folded into the numerator or the denominator as `money.convert` does. So with an amount ≤ 10¹⁵ and `k ≤ 10`: numerator ≤ 10^(15 + 21·10 + 3) = 10²²⁸, denominator ≤ 10^(12·10 + 3) = 10¹²³, exact in `numeric`. The one rounding is half-even, to the current currency's minor units; the result is range-checked before narrowing. Balances aggregate in `numeric` and are range-checked before narrowing to bigint (#6's rule).
  - **Tests**: compositions in both scale directions (0→3 decimals, e.g. JPY→…→KWD, and 3→0) across several epochs up to the 10-change cap, at the maximum amount and the extreme rates, checked against an exact BigInt reference; an 11th change is refused.
- **Reopened balances: warn and allow.** The rebase preview lists the balances that rounding would reopen; the owner confirms anyway.
- **Manual rebase rate**: allowed only when no **fresh** snapshot exists for the pair (freshness by the SQL twin of `policy.ts`). It is recorded as manual in the rebase's **member-visible audit history**.

What #12 provides for this: append-only snapshots with ids, and `fx_pair` returning the snapshot id and its times, so a rebase can record which snapshot it used and judge freshness in SQL.

### Built (#20, DB PR): `20261217100000_currency_rebase.sql`

Decisions on top of the above (Avi and the orchestrator, 2026-12-17):

- **Basis: the stored group amount** at the row's epoch (as written above). That amount was rounded once when the row was saved, so an old row is rounded twice in all: once at save, once on read. The composition itself is one rounding, however many rebases follow.
- **Identity rule**: a row whose **original** currency is the current group currency counts its exact `amount_minor` (an expense's members their exact `share_minor`), never a round trip. Expenses and settlements alike.
- **Reopened** = a net of 0 before and not 0 after.
- **No transactions, no rebase**: `REBASE_NOT_NEEDED`; such a group changes currency through `update_group` and keeps its 10 rebases.

**Zero-sum.** Each expense's composed total is allocated across its splits with `money.allocate`'s rule (largest remainder, then the payer, sort order, id), weighted by the stored `owed_minor`. A settlement is one number on both sides. So every row nets to zero and so does the group; `rebase_plan` asserts it (an `XX000` bug, never a domain error).

**Objects:**

- `currency_rebases`: the audit list, one row per rebase (epoch 1–10, both currencies and their minor units, rate, source, snapshot id and provider time for a market rate, stale flag, `cum_num` = the product of every rate × 10¹² so far, the revision confirmed, every member's net before and after). Members read their groups' rows; no API role writes.
- `ledger_round_half_even`, `ledger_compose`: the math in plain SQL, so the caller-run view needs no `money` access. Pinned to `money.round_half_even` and to an exact BigInt reference (both scale directions, 10 epochs, maximum amounts, extreme rates).
- `ledger_effective_rows(group[, next currency, rate, minor units])`: every row in the current (or a previewed) currency. `group_balances` is rebuilt on it, so the snapshot, the group list, the settle cap, `delete_group`, `remove_member` and the account-deletion plan all compose.
- `preview_currency_rebase(group, currency, manual_rate?)` and `rebase_group_currency(group, request_id, currency, expected_revision, snapshot_id?, manual_rate?)`: owner only. The preview is read-only; the confirm follows the ledger-write rules (lock, owner, receipt) and refuses a stale preview: `REBASE_PREVIEW_STALE` with detail `revision` (any write since) or `rate` (the pair now comes from another snapshot, or is gone). The rate is checked right after the pair is resolved, before any amount, so a confirm whose rate moved is always `rate`-stale, whatever the new rate would do. Other refusals: `SAME_CURRENCY`, `REBASE_LIMIT`, `REBASE_NOT_NEEDED`, `FX_RATE_REQUIRED`, `MANUAL_RATE_NOT_ALLOWED` (a fresh pair exists), `MANUAL_RATE_INVALID`, `REBASE_AMOUNT_OUT_OF_RANGE` (a row would land above the transaction bound, or a member's paid, owed, settled-out, settled-in or net total would pass bigint, which `group_balances` could no longer read: offsetting rows keep a net small while the gross grows), `REBASE_RATE_INVALID` (not exactly one of snapshot / manual rate).
- **Edits** (`update_expense`): the current group currency is the identity at the current epoch. An unchanged foreign currency without a manual rate keeps its rate, quote currency **and epoch**, and is composed on read. A manual rate or another currency resolves afresh at the current epoch. A kept-epoch result that composes to 0 or above the transaction bound is refused. The result adds `fx_quote_ccy`, `fx_epoch`, `effective_group_amount_minor`. Since #173 (`20261217130000_update_expense_expected_epoch.sql`) it also takes an optional `p_expected_epoch` (refused with `GROUP_CURRENCY_CHANGED` when a rebase landed since; not checked when absent) and returns `group_currency` and `group_epoch`.
- **Snapshot**: `group_amount_minor` (expenses, settlements) and `owed_minor` (splits) are now the **effective** amounts in the current group currency; the stored ones are beside them as `stored_group_amount_minor` / `stored_owed_minor`, with each row's `fx_quote_ccy` and `fx_epoch`, a root `rebases` list (newest first) and `capabilities.currency_rebase`. Before any rebase every effective value equals the stored one. The dashboard reader keeps `fx_quote_ccy`: a row's rate is shown against the currency it was saved in, and a row in a former group currency (rate 1) shows no rate line.
