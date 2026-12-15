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

## Settlements: `record_settlement`

`public.record_settlement(group, request_id, from_member, to_member, amount_minor, currency, occurred_on, note?)` follows every rule above, with `operation = 'record_settlement'`. It enforces the single settlement rule, the **net-position cap**: the payer's net must be negative, the recipient's positive, and the group amount must be ≤ min(|payer net|, recipient net).

- **The cap is read after the lock.** Both nets come from `group_balances` in one statement inside the transaction. A concurrent settlement waits on the lock, then sees the first one's write. Two payments that are each valid alone (one debtor paying two creditors in full, or two debtors paying one creditor in full) can't both land.
- **Who:** the caller must be an active member. Either end may be any member of the group, **removed members included**. A removed member keeps their balance, and a later edit can reopen it, so their debts must stay settleable. The cap applies to them like anyone.
- **Errors:** `SAME_MEMBER`, `SETTLEMENT_MEMBER_INVALID` (detail `from`/`to`), `PAYER_NOT_OWING`, `RECIPIENT_NOT_OWED`, `AMOUNT_EXCEEDS_BALANCE` (detail = the cap as a decimal string), `NOTE_INVALID` (over 500 characters), all 22023. The rest are as for `save_expense`. Same currency only until #12 (`FX_RATE_REQUIRED`).
- **Result:** `settlement_id`, `replayed` (a JSON boolean), `ledger_revision`, `currency`, `amount_minor`, `group_amount_minor`, `from_member`, `to_member`, `from_net_minor`, `to_net_minor` (both nets after the write) and `remaining_minor` = min(|from net|, to net) after it: what the pair could still settle, `"0"` once either side is square. Numbers are strings. A replay returns them as stored, like any replay.
- **Invariant:** under the cap, both nets move toward zero without crossing it, so every accepted settlement cuts the group's total |net| by exactly 2× its group amount (a property test in `test/db/record-settlement.test.ts`).
- No settlement-count limit. Deleting a settlement (spec story 106), whichever ticket adds it, takes the lock and writes its own receipt.

## Replacing an RPC signature

`save_expense` covers the group's own currency with an equal split for now. #10 (exact / percentage / shares) and #12 (FX rates, manual overrides) will change its arguments. A new signature is a new overload in Postgres, so the migration that adds it must `drop function` the old one in the same migration. The post-migrate check counts the overloads and fails if an old one is left behind.

## Reading: `get_group_snapshot`

`public.get_group_snapshot(group_id)` returns one jsonb document with the group (including `ledger_revision`), members, balances, expenses (with category), splits and settlements. Every amount is a string. It is a single SQL statement, so every part comes from **one MVCC snapshot**. Firing six separate PostgREST reads can tear: an expense can show up in the activity list but not in the balances. The function is `SECURITY INVOKER`, so the caller's RLS applies. It returns `NULL` for a group the caller can't see. It takes no lock, so a save in progress never blocks it.

The dashboard (#25's `lib/dashboard/queries.ts`) should load a group through it instead of the separate queries (#8 phase 2, or #25's follow-up).

### The sidebar: `get_group_list`

`public.get_group_list()` returns every group the caller can see, newest first. Each entry has the group, its members and **all** of its balances, in exactly the shapes `get_group_snapshot` uses. It's one statement, so it also reads one snapshot. The sidebar runs the same validation as the dashboard (`balancesByMember`: one row per member, nets summing to zero) on that data. It never reads just the caller's own row, which could say "settled up" while the dashboard says the balances don't reconcile. An empty list is `[]`, never NULL.

## Dates

`occurred_on` starts at 0001-01-01. An old receipt is a real use, but a BC date isn't, and it would break the request hash: `to_char` drops the era, so a BC date and its AD twin would hash the same. The upper bound is **tomorrow in UTC**. The server doesn't know the user's time zone, and the furthest-ahead zone (UTC+14) is at most one calendar day past UTC. An expense records money already spent, so a later date is treated as a typo. `infinity` is rejected.
