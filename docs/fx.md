# Exchange rates (#12): plan and contract

Status: **contract for review**. Nothing here is built yet beyond `lib/fx/` (#50). Three PRs, all "Part of #12":

1. **DB** (L1's queue, after #27, and after #76, #78 and #11, since it rewrites `save_expense` and `record_settlement`): tables, RPCs, tests.
2. **Refresher** (L2): the route that fills the cache.
3. **UI** (L2): preview, override, freshness, rows and details.

Decisions taken (orchestrator, 2026-12-16):

- One provider call a day, base USD. Every other pair is derived.
- Bearer authentication, so the key is never in a URL.

Still open (Avi):

- The Vercel cron entry in `vercel.json`.
- Deleting any leftover `CURRENCY_API_BASE_URL` from the Vercel env. Code ignores it since 83bda0b.

No new dependency and no paid plan.

## Spec coverage

- Stories 67–71, 73, 81, 84, 87, 88, 97, 103, 110, 127 (currency names), 131 (the trusted daily job).
- #12's acceptance criteria and the GPT review of #50 (comment on #12).

## 1. Provider

ExchangeRate-API v6, `GET https://v6.exchangerate-api.com/v6/latest/USD` with `Authorization: Bearer <CURRENCY_API_KEY>` ([docs](https://www.exchangerate-api.com/docs/authentication)).

- The key goes in the header only, never in the path. `scripts/check-keys.mjs` moves to the header form too.
- `redirect: 'error'`, `cache: 'no-store'`.
- `lib/fx/provider.ts` keeps its strict parsing, size cap and redacted `FxError`.
- One call a day ≈ 31 a month on the 1,500 free tier. The budget in §4 caps every trigger.

## 2. Storage: whole snapshots, never mixed

A snapshot is one provider answer: its `time_last_update_unix`, its `time_next_update_unix` and the USD→X rates it carried. Snapshots are append-only.

```
fx_snapshots(
  id bigint identity primary key,
  provider_updated_at timestamptz not null unique,
  next_update_at timestamptz not null,       -- stored capped (policy.ts)
  fetched_at timestamptz not null default now()
)
fx_snapshot_rates(
  snapshot_id bigint references fx_snapshots,
  quote text check (money.minor_units(quote) >= 0),
  rate numeric not null  -- 1 USD = rate quote; same checks as expenses.fx_rate
    check (rate <> 'NaN' and rate > 0 and rate <= 1000000000 and scale(rate) <= 12),
  primary key (snapshot_id, quote)
)
```

USD itself is implicit (rate 1) and never stored.

**Pair rule:**

- The rate for A→B comes from **the newest snapshot that holds both legs**. Both legs always come from that one snapshot, and the pair's freshness is that snapshot's times.
- When the newest snapshot omits a leg, the pair falls back to the last snapshot that had both, with **that** snapshot's (older) freshness. A stale leg is never shown as fresh.
- Snapshots are kept (≈ 13 rows a day). Pruning, if ever, keeps the newest snapshot that holds each quote.

**Reads:**

- RLS gives `authenticated` SELECT on both tables (market rates aren't secret; guests are authenticated). No API role has any write grant.
- The app reads rates only through `fx_pair` (§3), so the preview and the write share one SQL path.
- `fx_pair` is `SECURITY DEFINER`, `STABLE`, read-only, `search_path ''`, executable by `authenticated`. It needs `money.round_half_even`, and the `money` schema is owner-only, as with #27.

## 3. Cross rates: exact, rounded once

Each stored leg has at most 12 decimals, so it is an integer coefficient over 10¹²: `usd[A] = a / 10¹²` and `usd[B] = b / 10¹²`.

- **The rate**:
  - A→B = b / a, rounded **once**, half-even, to 12 decimals: `money.round_half_even(b × 10¹², a) / 10¹²`. Integers only in, which is what `round_half_even` takes.
  - A = USD: the rate is `usd[B]` exactly.
  - B = USD: `10¹² / a`, rounded the same way.
  - Same currency: 1.
- **Rejected**: a rounded rate of 0 or above 1e9 counts as no rate (`missing`), never a clamped one.
- **Conversion**: that stored 12-decimal rate is what goes on the row (`fx_rate`) and into `money.convert(amount, rate × 10¹², 10¹², from, to)`. The rate shown, stored and used is the same number.
- **Allocation**:
  - The original total is allocated by the weights (shares, original currency).
  - The converted total is converted **once**, then allocated by the **same** weights (owed, group currency).
  - Neither allocation is derived from the other.
- **TS mirror**: `lib/fx/cross.ts`, used in the form preview. It is checked against the SQL by a differential property test, as convert and allocate are today.
- **Boundary tests**:
  - half-even ties at the 12th decimal;
  - 0-decimal (JPY, KRW) and 3-decimal (KWD, BHD) currencies, both ways;
  - maximum amounts (999,999,999,999,999 minor) at extreme rates;
  - a positive amount that converts to 0, which is rejected for new writes (`AMOUNT_CONVERTS_TO_ZERO`).

## 4. Refresher

`GET /api/fx/refresh` is a Node route handler, run by the Vercel cron (if Avi approves) or by hand.

### The endpoint

- **Fails closed**: with no `CRON_SECRET` set it answers 503, without calling anything.
- **Secret check**: `Authorization: Bearer <CRON_SECRET>` is compared as SHA-256 digests with `timingSafeEqual`, so the comparison is fixed-length.
- **Responses**: `Cache-Control: no-store`. The body is a small status JSON and never echoes an error's text.
- **Excluded from session upkeep**: `api/fx` is added to the `proxy.ts` matcher's exclusions. That's a shared file, so it needs the orchestrator's OK.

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
     - A supported quote that is **missing** doesn't fail the snapshot. What is there gets stored, and pairs fall back by the rule in §2.
     - A supported quote with an **invalid** rate rejects the whole snapshot, as `provider.ts` does: one tampered value means none is trusted.
     - A snapshot with no supported quote at all is rejected;
   - inserts the snapshot and its rates, updates the state (`last_success_at`, failures reset) and releases the lease.
4. **Or on failure**, `fx_record_failure(p_token, p_code)` (same token rule) records the code. Quota or credential errors open the breaker for 24 h. Anything else waits at least 15 minutes, subject to the budget.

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

**New parameter** `p_manual_rate text default null`: a decimal string, validated in SQL (> 0, ≤ 1e9, ≤ 12 decimals), canonicalised (no leading or trailing zeros), with direction "1 currency = rate group currency".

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
- Tests: a legacy receipt without FX fields replays, and a manual rate written as `0.50` or `.5` hashes the same.

**Resolution:**

1. Same currency: rate 1, source `market`, no timestamp. A manual rate here is **rejected** (`FX_RATE_NOT_ALLOWED`).
2. A manual rate is given: source `manual`, no provider timestamp. **The cache is never touched.**
3. A pair exists in the cache (§2–3): source `market`, `fx_provider_ts` = that snapshot's `provider_updated_at`. A stale pair is still used.
4. Otherwise: `FX_RATE_REQUIRED`.

**Source is decided by the server.** The signature has no source, converted amount, rate-for-market or allocation parameter. There is nothing to forge, and a test passes extra JSON fields to prove it.

**Edits (#11's update RPC):**

- Same currency: the stored snapshot is kept, whatever the cache holds (story 87).
- Currency changed: resolved afresh as above (story 88).
- Same currency with a new manual rate: the snapshot is replaced by that rate.

**Response** (adds to today's): the authoritative `fx_rate` (text), `fx_source`, `fx_provider_ts`, `group_amount_minor`, and each member's `share_minor` and `owed_minor`. Every bigint is a string, so nothing is lost in JSON. The client compares these with its preview and announces any difference (story 73).

## 6. Foreign settlements and the net cap

The cap is in the group currency: `min(|payer net|, recipient net)`. A payment in another currency must fit after its half-even conversion.

- **`max_original`** is the largest original-currency minor amount `x` with `convert(x) ≤ cap` and `x ≤ 999,999,999,999,999`.
  - It comes from the closed form `floor(cap / rate)` in exact integers, then corrected by at most one step around the half-even tie, checked with `money.convert` itself.
  - It is returned as the `AMOUNT_EXCEEDS_BALANCE` detail, **in the payment's currency**. For a group-currency payment that equals today's cap, so nothing breaks. The settle UI (and #11's code, L3) must read the detail in the payment currency from now on.
- **`NO_PAYMENT_FITS`**: when even 1 minor unit converts above the cap, or rounds to 0, no positive payment in that currency fits. The form says so and offers the group currency.
- **No exact-payoff promise**: a foreign payment can't promise an exact payoff. A suggestion recorded in another currency shows "about" and the remainder that rounding leaves. "Settle in full" is offered in the group currency only.

## 7. UI (L2's third PR)

- **Entry**:
  - The currency selector sits beside the amount (story 57).
  - When the currency isn't the group's: "≈ $16.08 · 1 JPY = 0.0067 USD · updated 3 h ago", or **outdated · updated 3 days ago** when stale.
  - "Edit rate" reveals `1 JPY = [____] USD`.
  - A manual rate shows a "Manual rate" flag. A rate outside 0.01×–100× of market gets a warning (not a block), linked by `aria-describedby`.
  - No rate: the rate input shows from the start, required, with the reason.
- **After save**: the preview is compared with the RPC response. A difference is announced: "Saved at the current rate: $16.10 (the preview said $16.08)".
- **Rows**: the original amount and the converted amount (already there).
- **Details**:
  - the rate with its direction;
  - its source (Market, updated …; Manual rate; Sample data);
  - outdated when the stored snapshot was stale at save time.
- **Screen readers**: currency codes are expanded ("Japanese yen") by `lib/fx/display.ts`, everywhere a code is shown (story 127).
- **Small balances (story 110)**: the under-USD 1 threshold uses a **fresh** USD pair only. When the pair is stale or missing, every balance is shown.
- **CSV** (#23 note): an `Amount (<group currency>)` column from `group_amount_minor`.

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
- the refresher:
  - lease fencing (an expired or foreign token is rejected; two claims, one winner);
  - future and out-of-order snapshots rejected;
  - the budget;
  - the breaker;
  - users can't call any refresher RPC or write any FX table;
  - a manual rate leaves the cache byte-identical;
- the TS↔SQL cross-rate differential.

**Route** (unit, with a stubbed fetch):

- no secret → 503;
- wrong secret → 401 (timing-safe);
- provider outage, quota or credential error → breaker;
- a redirect is refused;
- no key in any thrown or logged text.

**e2e** `dashboard-fx*`, with snapshots loaded as fixtures:

- the preview;
- an override and its warning;
- the outdated badge;
- the required rate when missing;
- the announcement when the confirmed amount differs;
- axe and 320px/200% for the new states.
