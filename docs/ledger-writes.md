# Ledger writes and reads

How every change to a group's money works, and how the app reads it back consistently. The SQL is the authority: `supabase/migrations/20261215200000_ledger_write_contract.sql`, `…200001_save_expense.sql`, `…200002_group_snapshot.sql`, `…200004_record_settlement.sql`. This page is the contract later tickets must follow.

## The rules every ledger write follows

1. **Inputs only.** A write RPC takes what the user entered (amounts as decimal strings in minor units, ids, dates, text). It never takes shares, totals, converted amounts or rates the client computed. The database recomputes with `money.convert` and `money.allocate`. `lib/money` gives the same answers, so the client can show a preview.
2. **The group lock, first.** `public.lock_group_ledger(group_id)` takes a transaction-scoped advisory lock on `'group_ledger:' || group_id`. Every write that changes a group's ledger takes it before reading anything it checks:
   - expenses: save (#8), edit and delete (#11)
   - settlements (#9)
   - member removal (#16)
   - category deletion (#14)
   - currency rebase (#20)
   - anything later that changes balances or what they're computed from

   One group per transaction, so the lock can't deadlock. Readers never take it.

3. **Authorize after the lock.** Membership, ownership, zero-balance rules, limits and revision checks all run after the lock is held, so nothing changes between the check and the write.
4. **Idempotency via receipts.** Each write takes a client request id (uuid, required, non-null) and writes a row in `public.ledger_receipts` in the same transaction: `(group_id, request_id)` → operation, request hash, the result it returned.
   - Same key, same hash: the stored result comes back with `replayed: true`. Nothing is written.
   - Same key, different hash (or a different operation): `IDEMPOTENCY_CONFLICT` (23505, HTTP 409).
   - The hash is the sha256 of a canonical jsonb of the normalized inputs. It includes the operation name, a format version and the caller's uid, so one member can't replay another member's request.
5. **Bump `groups.ledger_revision`** once per successful write. It is returned as a decimal string.
6. **All-or-nothing.** Any error rolls back the expense, the splits, the receipt and the revision bump together. The deferred split-sum trigger checks at commit, running as the RPC's owner, so RLS can't hide rows from it.
7. **Money out as strings.** Every bigint and numeric in an RPC result is a decimal string, so nothing above 2^53 loses precision in JS.

## Replay semantics (durability)

A replay returns **the first call's result as stored**. That includes the `ledger_revision` that write produced, not the current one. The client treats a replay as "already done" and refetches for the current state.

The receipt is separate from the expense row on purpose. The row changes when the expense is edited or deleted, but the receipt stays the same for as long as the group exists:

- **After an edit:** a retry of the original save still returns the original result. It does not return the edited row, and it does not save again.
- **After a delete:** a retry of the original save returns the original result and does **not** re-create the expense.

**Requirements for #11 (edit and delete), #9 (settlements), #20 (rebase):**

- Take the group lock first and write a receipt with their own `operation` name in the same transaction (`edit_expense`, `delete_expense`, `record_settlement`, …), with the same replay and conflict rules.
- Never update or delete receipts. A delete must not cascade from an expense to its receipt. Receipts reference the group only.
- Edits also carry the expense's `version` (an optimistic check, after the lock). A stale version is rejected, not merged.
- Hash normalization: keep the documented canonical form for each operation, and bump `v` if the form changes.

## Text trimming

Every ledger write trims its text inputs with `public.trim_ws` before validation, hashing and storage: names, descriptions and notes. It strips exactly what JavaScript's `trim()` strips (tab, newlines, vertical tab, form feed, space, NBSP, the Unicode space separators, U+2028/2029, U+FEFF), so the database and the app's forms agree on what a text is. `btrim` strips plain spaces only, so a tab-only description passed and a tab-padded retry hashed as another request. #71 moved `save_expense` and `record_settlement` off it, and the post-migrate check refuses `btrim` in the write RPCs.

That change kept the hash at `v: 1` on purpose. For input whose edge whitespace is plain spaces, which is everything the app sends since it trims first, `trim_ws` and `btrim` return the same string. The canonical request and its hash are unchanged, so every stored receipt keeps replaying across the deploy (a test recomputes the old `btrim` hash and compares it). Only input padded with other whitespace normalizes differently, and that is the bug the change fixes. Bumping `v` would have turned every retry in flight during the deploy into a conflict for no gain. The cost, accepted on purpose: a receipt stored before the change for a direct API call (not the app) whose text was padded with non-space whitespace, or was whitespace only, won't replay. A retry of it now normalizes differently and gets `IDEMPOTENCY_CONFLICT`, or a validation error such as `DESCRIPTION_INVALID`. There is no fallback to the old hash.

## Settlements: `record_settlement`

`public.record_settlement(group, request_id, from_member, to_member, amount_minor, currency, occurred_on, note?)` follows every rule above, with `operation = 'record_settlement'`. It enforces the single settlement rule, the **net-position cap**: the payer's net must be negative, the recipient's positive, and the group amount must be ≤ min(|payer net|, recipient net).

- **The cap is read after the lock.** Both nets come from `group_balances` in one statement inside the transaction. A concurrent settlement waits on the lock, then sees the first one's write. Two payments that are each valid alone (one debtor paying two creditors in full, or two debtors paying one creditor in full) can't both land.
- **Who:** the caller must be an active member. Either end may be any member of the group, **removed members included**. A removed member keeps their balance, and a later edit can reopen it, so their debts must stay settleable. The cap applies to them like anyone.
- **Errors:** `SAME_MEMBER`, `SETTLEMENT_MEMBER_INVALID` (detail `from`/`to`), `PAYER_NOT_OWING`, `RECIPIENT_NOT_OWED`, `AMOUNT_EXCEEDS_BALANCE` (detail = the largest payment that fits, in the **payment's** currency: the cap itself for a group-currency payment), `NO_PAYMENT_FITS`, `AMOUNT_CONVERTS_TO_ZERO`, `NOTE_INVALID` (over 500 characters), all 22023. The rest are as for `save_expense`. Since #12 the cap is also capped at one transaction (999,999,999,999,999), and a payment may be in another currency: see [FX writes](#fx-writes-12).
- **Result:** `settlement_id`, `replayed` (a JSON boolean), `ledger_revision`, `currency`, `amount_minor`, `group_amount_minor`, `from_member`, `to_member`, `from_net_minor`, `to_net_minor` (both nets after the write) and `remaining_minor` = min(|from net|, to net) after it: what the pair could still settle, `"0"` once either side is square. Numbers are strings. A replay returns them as stored, like any replay.
- **Invariant:** under the cap, both nets move toward zero without crossing it, so every accepted settlement cuts the group's total |net| by exactly 2× its group amount (a property test in `test/db/record-settlement.test.ts`).
- No settlement-count limit. Deleting a settlement (spec story 106), whichever ticket adds it, takes the lock and writes its own receipt.

## Groups and members: #16

`…200005_group_writes.sql` adds `create_group`, `update_group`, `delete_group`, `add_member`, `restore_member`, `rename_member` and `remove_member`. Each one follows the rules above. Management is the owner's: a plain member gets `NOT_OWNER`, a stranger gets `NOT_A_MEMBER`. Guests are users like anyone else.

- **Limits, under a lock.** 20 owned groups per user: `create_group` and `seed_guest` both take the per-user lock `'owned_groups:' || uid`. `seed_guest` checks its whole batch of 5 up front (`GROUP_LIMIT`). 20 member **rows** per group, removed ones included, so history can't grow without bound (`MEMBER_LIMIT`). A restore adds no row, so it is allowed at 20.
- **Receipts that outlive the group.** `create_group` and `delete_group` write to `actor_receipts`, keyed by `(actor, request_id)`. It has no foreign key to groups, RLS on, no policy and no grant. A delayed retry of a create whose group was later deleted replays the tombstone instead of making a new group. A retry of a delete replays its result, which proves the delete happened. Create (user lock) and delete (group lock) share that key space but not a lock. Two racing calls with one key can both miss the receipt, so the second insert's primary-key collision is reported as `IDEMPOTENCY_CONFLICT`, not a raw 23505. The other writes use `ledger_receipts` as usual.
- **Delete.** `delete_group` takes the `ledger_revision` the owner confirmed. A different revision is `STALE_REVISION`, with detail = the current one. Every net must be zero (`GROUP_NOT_SETTLED`). It deletes splits, expenses and settlements explicitly before the group: a bare cascade can check the member foreign keys before the splits' own cascade has run.
- **Names** are compared trimmed (`public.trim_ws`: exactly the characters JavaScript's `trim()` strips, so tabs, newlines, NBSP and other Unicode spaces too, not just the plain spaces `btrim` removes) and case-folded, and are unique per group across active **and** removed members:
  - `add_member` with an active member's name is refused (`DUPLICATE_NAME`).
  - With a removed **unlinked** member's name, it restores that member: the same id, name, colour and history.
  - With a removed **linked** member's name, it is refused (`RESTORE_REQUIRES_ID`). Someone else with that name must not bring the account's access back. The owner uses `restore_member(id)`.
  - `rename_member` refuses any name in use, so a later re-add by name is never ambiguous.
- **Removal** needs a zero net, read after the lock (`BALANCE_NOT_ZERO`, with detail = the net). It is never the owner's own member (`OWNER_MEMBER`; ownership transfer is #28). A removed member keeps their name in history and their row in `group_balances`. A removed linked user loses access. Removed members are refused only as the payer or participants of new expenses: a settlement can still involve them (#9).
- **Currency** changes through `update_group` only while the group has no expenses or settlements (`CURRENCY_LOCKED`). After that it is a rebase (#20: `rebase_group_currency`, contract in [fx.md](fx.md) §9, operation `rebase_group_currency`).

## Leaving a group: #117

`…20261217120000_leave_group.sql` adds `leave_group(p_group_id, p_request_id, p_expected_revision)`, the way out of a group an owner linked you to by email (#19's auto-link has no accept step). Avi's decisions (2026-12-17, [#117](https://github.com/Avi-E-Koenig/expense-splitter/issues/117)):

- **Any balance.** Leaving only unlinks: the caller's member row gets `user_id = null` and `email = null`. It keeps its id, name, colour and history, and stays **active** (`removed_at` untouched), so it is an ordinary name-only member: the debts stay on it, the nets still sum to zero, and the owner can still add expenses for it or settle it.
- **No relink.** The email is cleared, so `claim_member_links` can't link the row again. (The claim already clears it when it links, and `set_member_email` refuses a linked row, so this guards against a row that got an email some other way.) Only the owner setting an email again (`set_member_email`) lets the same person link back. Leaving also cancels any **pending invite** to the caller's own address in that group (another unlinked row with it, verified or not): the claim skips such a row only while the caller is a member, so it would otherwise link them straight back on their next claim, which the redirect to `/groups` runs. The caller's auth row is read `FOR SHARE` before the group lock, the claim's order, so the address can't change mid-leave.
- **The owner can't leave** (`OWNER_CANNOT_LEAVE`): ownership passes only on account deletion (#28), or the owner deletes the group.
- **Order.** Arguments (`NULL_INPUT`, `INVALID_REVISION`); the group lock; the caller's **own** leave is replayed **before** the membership check, but only on an exact match (operation `leave_group`, `created_by = uid`, the same request id and hash), as for `delete_group`, because a leave ends the membership that check looks for; then `NOT_A_MEMBER` (a removed member has already lost access); then the usual receipt lookup (someone else's key: `IDEMPOTENCY_CONFLICT`); then `OWNER_CANNOT_LEAVE`; then the revision.
- **The confirmed revision.** The confirm shows the caller's balance, so the call names the revision it was shown at: a different one is `STALE_REVISION` (detail = the current one), as for `delete_group` and `delete_category`.
- **Receipt** `leave_group` in `ledger_receipts`; hash `{op: 'leave_group', v: 1, actor, group, revision}`. One revision bump. Result: `{group_id, member_id, replayed, ledger_revision}`.
- Only the one group lock, so it composes with #28's lock order (docs/members-email.md rule 7).

## Custom categories: #72

`…200007_category_writes.sql` adds `create_category` and `delete_category`, the DB half of #14. Each follows the rules above. Any active member manages categories, guests included: they are not owner-managed.

- **Create.** The name is trimmed with `trim_ws`, 1 to 40 characters (`NAME_INVALID`). The name is normalized to NFC **before** that check, because NFC can expand text (U+0958 becomes 2 code points) or contract it (`e` + U+0301 becomes `é`), and the limit applies to the stored form. A client that checks the length must count `name.normalize('NFC').trim()`. It is unique against the nine predefined categories and the group's own (`DUPLICATE_NAME`), compared NFC then `lower()`. Postgres and JavaScript case tables differ by Unicode version (U+A7DC lower-cases in JS but not in the database), so no SQL fold matches `toLowerCase()` exactly. The dashboard filter therefore takes the URL's exact name first, and picks nothing when the folded name matches more than one. The icon must be one of `public.category_icons()` (`ICON_INVALID`): the Lucide names the UI renders (`CATEGORY_ICONS` in `app/groups/_components/activity-list.tsx`). Adding an icon to the picker means adding it to both in one change; the post-migrate check pins the list. 50 custom categories a group, counted under the group lock (`CATEGORY_LIMIT`).
- **Delete** takes the `ledger_revision` the member confirmed, because the confirmation names how many expenses move (`STALE_REVISION`, detail = the current one). Only the group's own custom categories can be deleted: a predefined, foreign or unknown id is `CATEGORY_NOT_FOUND`, so nothing can be probed. Its expenses move to the predefined Other **in the RPC**, each with `version + 1`, so an edit form opened before the move fails its version check instead of putting the deleted category back (#11). The reassign trigger stays as the backstop for any other delete path. The result reports `moved_count` as a decimal string.

## Editing and deleting: #11

`…200008_ledger_edits.sql` adds `update_expense`, `delete_expense` and `delete_settlement`. Each follows the rules above. Any active linked member may edit or delete, not only the creator (spec, "Collaboration").

- **Order.** Arguments, the group lock, membership, then the receipt: a replay answers there, even if the row was edited again or deleted since. Then the row in **this** group (`EXPENSE_NOT_FOUND` / `SETTLEMENT_NOT_FOUND`, also for another group's id, so nothing can be probed). Then the version (`VERSION_CONFLICT`, detail = the current version). Then the rest.
- **HTTP status.** PostgREST maps an SQLSTATE `PTxxx` to status xxx (verified live). The not-found codes are `PT404` → 404, and `VERSION_CONFLICT` is `PT409` → 409. `IDEMPOTENCY_CONFLICT` is also 409 (23505), so clients switch on the message.
- **Versions.** `expenses.version` is an integer, as the RPCs take it and as `update_expense` returns it. Each edit bumps it, and so does `delete_category` moving an expense to Other (#72), so a form opened before either fails with `VERSION_CONFLICT` instead of overwriting.
- **`update_expense`** takes `save_expense`'s inputs and validates them the same way. A removed member who is already on the stored expense (payer or participant) stays allowed in either role. One who isn't is refused, as in a new expense (`PAYER_NOT_MEMBER` / `PARTICIPANTS_INVALID`). The same currency keeps the stored rate snapshot (story 87). A change to the group's currency takes the identity rate. A change to any other currency resolves its rate afresh (#12, [FX writes](#fx-writes-12)). An edit that omits `p_split_type` on an exact, percentage or shares expense is refused with `SPLIT_TYPE_NOT_EDITABLE` (400, detail = its type) instead of being rewritten as equal. Before #10 that was every edit of such a row; since #10 a client sends the type explicitly, `'equal'` included, to change it. Deleting is always allowed.
- **Deletes don't check balances.** Deleting an expense can leave earlier settlements above the new net. The settle cap applies to new settlements only, and the balances show the result as it is.
- **The snapshot** gains `expenses[].version` and a root `capabilities` object: `{"ledger_edit": true}`. A client gates the edit and delete UI on it, which works even in a group with no rows. Absent means false (an older database). #10 adds `capabilities.split_types`.

## Split types: #10 (the DB half)

`…200009_split_types.sql` gives `save_expense` and `update_expense` two more arguments, `p_split_type` and `p_split_values`, and drops the old signatures in the same migration. The contract (grammar, refusal order and details, `input_value`) is `lib/expenses/split-contract.ts`; `public.split_weights` is its SQL port, checked against `splitWeights` + `allocate` by a differential property test.

- **Defaults keep old callers' meaning**, which covers the deploy window between migrate and deploy. `save_expense` defaults to `'equal'`. `update_expense` defaults to NULL: equal for an equal expense, and `SPLIT_TYPE_NOT_EDITABLE` for any other, so an old-shape edit never silently converts it. An explicit `'equal'` converts one.
- **The hash.** An equal request, omitted or explicit, is byte-identical to the pre-#10 one, so old receipts still replay. A non-equal one adds `split_type` and `split_values`: the canonical weights (minor units, basis points, share counts) aligned with the uuid-sorted participants. A reordering that keeps each value with its member replays, and so does a reformatted percentage (`33.3` / `33.30`). A swap that moves amounts between members is `IDEMPOTENCY_CONFLICT`.
- **Storage.** `expenses.split_type` holds the type and `expense_splits.input_value` what was typed: exact in major units, percentages and shares as sent, NULL for equal. Share and owed are both `money.allocate` on the same weights. A zero-weight member stays a participant with 0.
- **Snapshot.** `splits[].input_value` (text or NULL) and `capabilities.split_types`.

## Replacing an RPC signature

`save_expense` covers the group's own currency with an equal split for now. #10 (exact / percentage / shares, contract above) and #12 (FX rates, manual overrides) will change its arguments. A new signature is a new overload in Postgres, so the migration that adds it must `drop function` the old one in the same migration. The post-migrate check counts the overloads and fails if an old one is left behind.

## FX writes: #12

`…20261216120000_fx_write_rpcs.sql` gives `save_expense`, `update_expense` and `record_settlement` a last argument, `p_manual_rate text default null` (a new signature: the old ones are dropped). The full contract is [docs/fx.md](fx.md) §5–6; in short:

- **Rate resolution**, after the receipt lookup and the group checks, on the clock once the lock is held: the group currency → rate 1 (a manual rate there is `FX_RATE_NOT_ALLOWED`); a manual rate → `manual`, the cache never read; else the cached pair (`fx_pair`) → `market`, with its provider time, even when stale; else `FX_RATE_REQUIRED`.
- **`MANUAL_RATE_INVALID`** (detail = the `lib/fx/manual.ts` code) for a typed rate outside the entry rule, before the lock. The canonical text (`"0.50"` → `"0.5"`) is hashed as `manual_rate`, only when given, so older receipts still replay.
- **`fx_stale_at_save`** on `expenses` and `settlements`: whether the market pair was stale (`money.fx_rate_status`, the SQL twin of `lib/fx/policy.ts`) when it was used. Stored, never recomputed; false for identity and manual rates.
- **`AMOUNT_CONVERTS_TO_ZERO`** for a positive amount that converts to 0 (saves, edits and settlements).
- **Results** add `fx_rate` (text), `fx_source`, `fx_provider_ts` and `fx_stale_at_save`. A replay of an older receipt has none of them.
- **Edits**: a foreign, unchanged currency keeps the stored rate, source, provider time and flag whatever the cache holds; a manual rate replaces them; a changed currency resolves afresh.
- **Snapshot**: each expense and settlement carries `fx_source`, `fx_provider_ts` and `fx_stale_at_save` (and settlements their `fx_rate`).

## Split types: #10 (contract, DB half queued for L1)

`save_expense` (and #11's `update_expense`, with the same two arguments) takes exact, percentage and shares splits. The client side of this contract is `lib/expenses/split-contract.ts`: its `splitWeights` is the reference for the checks below, in the same order.

**Arguments.** Two new ones, both defaulted, so this is a new signature: drop the old one in the same migration (above).

- `p_split_type text default 'equal'`: `equal`, `exact`, `percentage` or `shares`. Anything else: `SPLIT_TYPE_INVALID`.
- `p_split_values text[] default null`: parallel to `p_participant_ids`, with the same length and order.
  - For `equal` it must be NULL. For the others it must be non-NULL, one-dimensional, with no NULL elements and the participants' length. Otherwise `SPLIT_VALUES_INVALID` with detail `length`.

**Per value** (`SPLIT_VALUES_INVALID`, detail = the first bad participant's id):

| type         | grammar                                                                                        | weight                        |
| ------------ | ---------------------------------------------------------------------------------------------- | ----------------------------- |
| `exact`      | `^(0\|[1-9][0-9]{0,14})$`: minor units **in the expense currency** (`p_currency`), `0` allowed | the value                     |
| `percentage` | `^(0\|[1-9][0-9]{0,2})(\.[0-9]{1,2})?$`, `0` allowed                                           | basis points (`33.33` → 3333) |
| `shares`     | `^(0\|[1-9][0-9]{0,3})$` and ≤ 1000                                                            | the count                     |

**Totals, after the per-value checks:**

- `exact`: the values must sum to the amount, otherwise `EXACT_SUM_MISMATCH` (detail = the sum).
- `percentage`: exactly 10000 bp, with no tolerance, otherwise `PERCENT_NOT_100` (detail = the total in bp).
- Then every type needs at least one non-zero weight, otherwise `ZERO_TOTAL_WEIGHT`.
- A zero-weight member is still a participant: it gets a split row with share 0.

All of these are 22023 shape checks. They run with the other input checks, before the lock and the replay lookup.

**Allocation.** `money.allocate(amount, weights, payer)` gives `share_minor`, and `money.allocate(group_amount, the same weights, payer)` gives `owed_minor`. Today the two are equal (same currency). Under #12's FX an exact split keeps its proportions in the group currency. `expenses.split_type` gets the type.

**`input_value`** (what the form needs to rebuild the draft):

| type         | stored value                                                                                            |
| ------------ | ------------------------------------------------------------------------------------------------------- |
| `exact`      | major units, `round(value::numeric / 10^minor_units(currency), minor_units)`, so `"1250"` USD → `12.50` |
| `percentage` | the percentage as typed (`33.33`)                                                                       |
| `shares`     | the count                                                                                               |
| `equal`      | NULL                                                                                                    |

**Hash.**

- For `equal`, the canonical request jsonb is **unchanged**: no new keys, and `v` stays 1. A pre-deploy unconfirmed retry must still replay. Add a test that an equal request hashes byte-identically to today's.
- Otherwise, sort the (participant, value) **pairs together** by participant uuid. Then hash both aligned arrays: `'participants'` (as today, the sorted ids) and `'split_values'` (`to_jsonb(text[])`, in the same order), plus `'split_type'`. Sorting the ids alone while hashing the values in their sent order would let a reordering that moves amounts between members hash the same as the original. `canonicalSplit` in `split-contract.ts` is the reference.
- Required tests: an equivalent reordering, where each value moves with its member, hashes the same (a replay). A swap, where the same ids and the same values are paired differently, hashes differently (`IDEMPOTENCY_CONFLICT` under one request id).
- Old receipts are all equal splits, so nothing collides.

**Snapshot.** `get_group_snapshot` adds `input_value` (text or NULL) to each split. The split types `save_expense` accepts go in the root `capabilities` object, next to #11's `ledger_edit`: `"capabilities": {"split_types": ["equal","exact","percentage","shares"]}`. If the key is absent, it means `["equal"]`. The client shows the method selector only when the list has more than `equal`. The flag sits at the root because a group with no expenses has no splits to look at.

**Differential tests** (`test/db`): for each type, the stored shares equal `splitWeights` + `allocate` in TS over random inputs, payer ties included. Each refusal code with its detail must match too.

## Reading: `get_group_snapshot`

`public.get_group_snapshot(group_id)` returns one jsonb document with the group (including `ledger_revision`), members, balances, expenses (with category and `version`), splits, settlements, and `capabilities` (#11). Every amount is a string. It is a single SQL statement, so every part comes from **one MVCC snapshot**. Firing six separate PostgREST reads can tear: an expense can show up in the activity list but not in the balances. The function is `SECURITY INVOKER`, so the caller's RLS applies. It returns `NULL` for a group the caller can't see. It takes no lock, so a save in progress never blocks it.

The dashboard (#25's `lib/dashboard/queries.ts`) should load a group through it instead of the separate queries (#8 phase 2, or #25's follow-up).

### The sidebar: `get_group_list`

`public.get_group_list()` returns every group the caller can see, newest first. Each entry has the group, its members and **all** of its balances, in exactly the shapes `get_group_snapshot` uses. It's one statement, so it also reads one snapshot. The sidebar runs the same validation as the dashboard (`balancesByMember`: one row per member, nets summing to zero) on that data. It never reads just the caller's own row, which could say "settled up" while the dashboard says the balances don't reconcile. An empty list is `[]`, never NULL.

## Dates

`occurred_on` starts at 0001-01-01. An old receipt is a real use, but a BC date isn't, and it would break the request hash: `to_char` drops the era, so a BC date and its AD twin would hash the same. The upper bound is **tomorrow in UTC**. The server doesn't know the user's time zone, and the furthest-ahead zone (UTC+14) is at most one calendar day past UTC. An expense records money already spent, so a later date is treated as a typo. `infinity` is rejected.
