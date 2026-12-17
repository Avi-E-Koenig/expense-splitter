# Members by email (#19): contract

A group owner can attach an email to a member. When someone signs in with that email, **verified**, the member is linked to their account, and the group appears in their sidebar. Avi's decisions (2026-12-16, [#19](https://github.com/Avi-E-Koenig/expense-splitter/issues/19#issuecomment-7771666262)):

- **D1, auto-link:** there is no accept step. Linking happens on the invitee's next request to a `/groups` page. An invitee can leave: #117, `leave_group` ([ledger-writes.md](ledger-writes.md#leaving-a-group-117)). Leaving also cancels any pending invite to your email in that group; the owner can re-invite.
- **D2, no email is sent:** everything happens in the app. None of Auth's email budget is used, and nothing reveals which addresses have accounts.
- **D3, the owner never sees the raw email again:** the UI shows "Invite pending" and a "Change email" action.

This page is the contract. `supabase/migrations/20261215200012_members_email.sql` implements it, on top of #114 (`members.account_deleted_at` and the `account_deletions` marker). It also normalizes any address already stored, before adding the CHECK; an invalid one becomes null. Nothing wrote `members.email` before #19, so this is only a safety net. `lib/groups/member-email.ts` holds the matching TypeScript types and the client-side email check.

## Rules

1. **Verified emails only.** A member links only to a user whose `auth.users` row has `email_confirmed_at` set and `is_anonymous` false. `claim_member_links()` reads that row by `auth.uid()`, under a row lock, and never trusts the JWT's email. Google sign-in counts, because the provider verifies the email and Auth sets `email_confirmed_at`.
2. **No enumeration.** The owner-side writes (`add_member` with an email, `set_member_email`) never read another user's `auth.users` row, and never look anything up by the email they were given. Their result, error and timing don't depend on whether the address has an account.
   - The one `auth.users` read in those writes is the **caller's own** anonymity (rule 4). It goes through a helper that takes no arguments, so the input email can't reach it.
   - The owner learns about the link only after the invitee has signed in and the member shows as linked. The spec accepts that.
3. **Never reassign.** Only a row that is unlinked (`user_id is null`), active (`removed_at is null`) and not deleted (`account_deleted_at is null`) can link. No RPC takes a target user id, so there is no way to link a member to someone else.
4. **Anonymous users can't use emails.** The internal helper `public.caller_is_anonymous()` takes no arguments. It is SECURITY INVOKER, with `search_path ''` and no EXECUTE for the API roles: only the definers below call it, and they run as the owner, so it doesn't need its own definer rights. It returns true (anonymous) when **either** of these says so:
   - `auth.users.is_anonymous` for `auth.uid()`;
   - `auth.jwt()->>'is_anonymous'`. The JWT only ever **adds** a refusal, so a stale or forged claim can't unlock anything: it fails closed.
   - A missing user row counts as anonymous.
   - A guest owner who sends a non-null email gets `ANONYMOUS_USER`. Adding members by name still works for guests.
   - A just-converted guest whose JWT is stale is refused until the token refreshes, which the app's session refresh does.
   - The claim uses its own, stricter check (rule 1).
5. **The email is private and short-lived.**
   - `members.email` stays out of the API roles' column grants, and no read returns it.
   - It is cleared when the row links, when the member is removed (`remove_member`) and when their account is deleted (#28).
6. **Ledger-write conventions apply** (`docs/ledger-writes.md`): take locks first and authorize after them, write receipts, bump the revision, return numbers as strings, and trim with `trim_ws`.
7. **One lock order:** `lock_owned_groups(uid)` first (when it is taken), then `lock_group_ledger` in global group-id order. This is #28's order. Every other writer takes at most one of these locks, so none of them can deadlock.

## Email normalization

There is one definition, in SQL as `public.normalize_member_email(text) returns text`: immutable, SECURITY INVOKER, `search_path ''`, no EXECUTE for the API roles. Its JS twin is `normalizeMemberEmail` in `lib/groups/member-email.ts`. Both return the normalized address, or null when the input is invalid:

1. Trim with `trim_ws` (JS: `String.prototype.trim`, which strips the same characters).
2. **ASCII only.** Every remaining character must be printable ASCII, `!` to `~` (0x21–0x7E). That rules out non-ASCII, control characters and whitespace. Internationalized addresses are refused. This is rare, and it keeps length and case-folding identical in both languages.
3. Then the shape check: 1–320 characters (for ASCII, JS `.length` = PG `char_length` = bytes), exactly one `@`, and a non-empty part on each side.
4. **Fold A–Z to a–z only.** SQL uses `translate(x, 'ABCDEFGHIJKLMNOPQRSTUVWXYZ', 'abcdefghijklmnopqrstuvwxyz')`, not `lower()`, so the database locale (for example the Turkish dotted I) can't change the result. JS replaces `[A-Z]` the same way.

How it's used:

- The writes raise `EMAIL_INVALID` when it returns null.
- The claim applies the **same function** to the caller's `auth.users.email`. If that returns null (a non-ASCII address), nothing matches.
- **Differential test:** `test/db/members-email.test.ts` imports `normalizeMemberEmail` and runs a shared corpus through both it and `select public.normalize_member_email($1)`. The results must be equal. The corpus includes: case, every `trim_ws` character, NBSP and U+2028 inside the address, `İ`/`ı`/`ß`/`K` (U+212A), emoji (astral, two UTF-16 units), control characters, 320 and 321 characters, `@` counts, and empty input.

**A wrong address can link the wrong person.** A well-formed typo that belongs to someone else's verified account links that person on their next visit. That's inherent in D1, and the owner is responsible for what they type. They can see who linked (the member shows as linked) and remove the member at a zero balance. The invitee can leave (#117): that unlinks the row and clears its email, so it doesn't link again unless the owner re-adds the address.

## Schema

- `members.email` already exists (`core_schema`). It now stores only `normalize_member_email` output. A CHECK enforces `email is not distinct from public.normalize_member_email(email)`. A plain `=` would let an invalid address through: the normalizer returns null for it, `=` then yields UNKNOWN, and a CHECK passes on UNKNOWN. With this form, null stays allowed and an invalid address fails.
- `members.invite_pending boolean generated always as (email is not null) stored`, with `grant select (invite_pending) on public.members to authenticated` (members uses column grants). The reads run as the caller (SECURITY INVOKER), and the caller can't select `email`, so this column is how they see an invite.
- Unique index `members_group_email_key` on `(group_id, email) where email is not null`. It covers active and removed rows, and its error is `DUPLICATE_EMAIL`. It only ever reveals the group's own data.
- Index on `(email) where user_id is null and email is not null`, for the claim.

## RPCs

All are SECURITY DEFINER, with `search_path ''`. EXECUTE is revoked from `public` and `anon` and granted to `authenticated` only. The migration ends with `notify pgrst, 'reload schema'`.

### `add_member(p_group_id, p_request_id, p_name, p_avatar_color, p_email text default null)`

- **Replacing it:** the migration **drops** `public.add_member(uuid, uuid, text, text)` and creates the 5-argument version with the same name. Keeping both would make PostgREST's call by named arguments ambiguous for name-only calls.
- Behaves as today, plus:
  - before the lock: `p_email` is normalized (`EMAIL_INVALID`), and a non-null email with `caller_is_anonymous()` raises `ANONYMOUS_USER`;
  - when restoring by name a removed row whose `account_deleted_at` is set and `p_email` is non-null: `MEMBER_ACCOUNT_DELETED`;
  - a restore by name with an email sets it, since a removed row has none (rule 5), so a new invite always needs an explicit address. `DUPLICATE_EMAIL` applies.
- **Hash:** the `email` key goes into the canonical request **only when it is non-null**. Name-only calls hash exactly as in v1, so their stored receipts keep replaying. `v` stays 1.

### `set_member_email(p_group_id, p_request_id, p_member_id, p_email text)`

- Owner only. `p_email` null removes the email (cancels the invite).
- Order of checks:
  1. null and shape checks (`NULL_INPUT` for the group, request or member id; `EMAIL_INVALID`);
  2. `ANONYMOUS_USER` (`caller_is_anonymous()`, whatever `p_email` is);
  3. take the lock, then authorize as owner (`NOT_A_MEMBER`, `NOT_OWNER`);
  4. receipt `set_member_email` (replay, or `IDEMPOTENCY_CONFLICT`);
  5. `MEMBER_NOT_FOUND` (not in this group);
  6. `MEMBER_LINKED` (`user_id` set);
  7. `MEMBER_ACCOUNT_DELETED` (`account_deleted_at` set);
  8. `MEMBER_REMOVED` (`removed_at` set and `p_email` non-null);
  9. `DUPLICATE_EMAIL`.
- **Removed members can't get an email.** A removed row has no email (rule 5), and it can't be given one, so restoring a member never brings back an invite set while they were removed. To invite a removed member, the owner restores them and then sets the email: by name with `add_member(..., p_email)`, or by id with `restore_member`, then `set_member_email`.
- **Which code wins.** Checks 5–9 run in the order listed and the first failure wins, whatever `p_email` is (null included):
  - removed and linked (a linked member can be removed, keeping `user_id`) → `MEMBER_LINKED`;
  - removed and account deleted → `MEMBER_ACCOUNT_DELETED`;
  - removed, unlinked and not deleted, with a non-null `p_email` → `MEMBER_REMOVED`;
  - removed, unlinked and not deleted, with a null `p_email` → succeeds as a no-op (below).
    So a null "cancel" succeeds only on a row that could hold an invite. Linked and deleted rows refuse it the same way they refuse an address.
- **Hash:** `{op: 'set_member_email', v: 1, actor, group, member, email}`, where `email` is the normalized address or null.
- **Bumps `ledger_revision` only when the stored email changes.** A call that stores what is already there writes its receipt and returns the current revision unchanged, and it doesn't bump. That covers null on a row without an email (any removed row; an active row with no invite) and the same normalized address again. A change, which flips `invite_pending` or swaps the address, bumps once.
- Returns `{group_id, member_id, invite_pending, replayed, ledger_revision}`.

### `remove_member` (changed)

- Also sets `email = null`. A removed member's hidden invite can't come back on restore; the owner has to enter an address again.
- Nothing else changes: same hash, `v` 1.

### `claim_member_links()`

- No arguments. No user: `NOT_AUTHENTICATED`.
- **Order** (rule 7):
  1. `lock_owned_groups(uid)`. This serializes the claim with #28's `delete_account_data` and with the caller's own `create_group`.
  2. `select email, email_confirmed_at, is_anonymous from auth.users where id = uid for share`. The row lock holds until commit, so the email can't change or be confirmed differently mid-claim, and the Auth user can't be deleted (#28's next step) until the claim commits.
  3. If a **deletion is pending** (#28's marker; see below), the user is anonymous, the email is unconfirmed, there is no row, or `normalize_member_email(email)` is null: return `[]` with no writes and no error, so there is nothing to probe.
  4. Find candidate groups: rows with `email = normalized`, `user_id is null`, `removed_at is null`, `account_deleted_at is null`.
  5. `lock_group_ledger` each candidate group in global id order.
  6. **Re-check every row under the locks** with the same filter. Skip it if it no longer matches, or if the user is already a member of that group (`members_group_user_key`). In that last case the row stays "Invite pending", and the owner can change or remove the email.
  7. Each linked row gets `user_id = uid` and `email = null`. Bump the revision once per group linked in.
- Returns `[{group_id, group_name, member_id}]`, ordered by group name, then id. The app uses it for the "You were added to …" notice.
- **There are no receipts or request id.** The call is idempotent by state: a second call finds nothing. This is a documented exception to the ledger-receipts rule, like #28's `delete_account_data`.
- **The #28 deletion marker** (agreed with W17 on 2026-12-16; it lands in #114). It closes the window between `delete_account_data` committing and Auth deleting the user. Without it, a claim in that window would link rows to the dying account. If the Auth delete then failed, that access would stay; if it succeeded, the FK net would null `user_id` without setting `account_deleted_at` or bumping the revision.
  - **Shape:** a table `public.account_deletions (user_id uuid primary key references auth.users on delete cascade, started_at timestamptz not null default now())`, with RLS on, no policy and no grants.
  - `delete_account_data` upserts the user's row while holding `lock_owned_groups(uid)`, in the same transaction as the anonymization, and also on its "nothing left to do" early return, so a retry keeps the claim blocked. The preview never touches it. The marker is a pure flag: #28's freshness and plan checks don't read it, and `started_at` is kept for ops. The row goes away by cascade when Auth deletes the user.
  - The claim checks for the row after taking `lock_owned_groups(uid)`: once deletion has started, nothing links until the account is gone. If the Auth delete fails, the marker stays and the user's retry of the deletion runs as before.

## Reads

- `get_group_snapshot` and `get_group_list` select `m.invite_pending` and add it as `members[].invite_pending` for every member. It is the same for all viewers, and the address itself is never shown.
- `user_id` (linked or not) and #114's `account_deleted` already exist.
- The members in `get_group_list` must still equal the snapshot's, as its own test requires.

## Error codes (new)

| code                     | errcode | when                                                   |
| ------------------------ | ------- | ------------------------------------------------------ |
| `EMAIL_INVALID`          | 22023   | `normalize_member_email` returned null                 |
| `DUPLICATE_EMAIL`        | 22023   | another row in this group has it                       |
| `MEMBER_LINKED`          | 22023   | the member already belongs to an account               |
| `MEMBER_ACCOUNT_DELETED` | 22023   | the member's account was deleted (#28)                 |
| `MEMBER_REMOVED`         | 22023   | an email for a removed member (`set_member_email`)     |
| `ANONYMOUS_USER`         | 42501   | a guest sent an email (the same code and text as #114) |

Every one of them settles its request, so the app may drop the request id. In the migration PR, they join `RPC_REFUSALS` in `lib/groups/manage.ts`. The sync test also reads the #19 migration and asserts `MEMBER_EMAIL_REFUSALS ⊆ RPC_REFUSALS`.

## Post-migrate checks

- Exactly one `public.add_member` overload, with 5 arguments.
- These have EXECUTE for `authenticated` only (not `anon` or `public`), are SECURITY DEFINER and have `search_path ''`: `add_member`, `set_member_email`, `claim_member_links`, `remove_member`.
- `caller_is_anonymous` and `normalize_member_email` have no EXECUTE for any API role.
- `add_member` and `set_member_email` bodies don't mention `auth.users`; only `caller_is_anonymous` and `claim_member_links` do.
- `authenticated` has a column grant on `members.invite_pending` and none on `members.email`.
- The `members.email` CHECK exists, in its `is not distinct from` form.
- **The fold is pinned by its source.** `normalize_member_email`'s `prosrc` contains `translate(` with the exact A–Z and a–z strings, and doesn't contain `lower(`, `upper(` or `initcap(`. Under the usual English locales, `lower()` and `translate()` give the same results on ASCII, so only this structural check can catch the swap.
- Break cases for each check.

## Interactions

- **#28 (delete account, PR #114):**
  - member rows become name-only, with `email` set to null and `account_deleted_at` set. The claim never matches them; `set_member_email` and an `add_member` restore with an email refuse them (`MEMBER_ACCOUNT_DELETED`).
  - A **new** member row with the same address can link to a new account: a new person, a new row.
  - The claim takes the same `lock_owned_groups(uid)`, so it can't interleave with `delete_account_data`. The residual window is described under `claim_member_links`.
- **#18 (guest → account):** the uid is unchanged. Once `email_change` is confirmed, `is_anonymous` is false and `email_confirmed_at` is set, and the next `/groups` request claims. A guest's own groups need nothing.
- **Account email change:** links are stored by `user_id`, so they stay. A later claim matches on the new address.

## Tests (migration PR, `test/db/members-email.test.ts`, run as real users through the API)

- **Linking:**
  - an unverified email doesn't link;
  - an anonymous user doesn't link, even with `auth.users.email` set;
  - a non-ASCII `auth.users.email` doesn't link;
  - a verified match links: the group appears in `get_group_list`, the email is cleared, `invite_pending` becomes false, and the revision goes up by 1.
- **These never link:** an already-linked row, a removed row, an `account_deleted_at` row, a row in a group where the user is already a member.
- **Repeat claim:** a second claim returns `[]` with no bump.
- **Remove and restore:** remove clears the email; a restore by name without an email gives `invite_pending` false; the claim doesn't link it.
  - **Regression, remove → set → restore:** `set_member_email` with an address on the removed row gives `MEMBER_REMOVED`, and the row keeps no email. After `restore_member`, `invite_pending` is false and the claim links nothing. With null on the removed row, the call succeeds, nothing changes, and `ledger_revision` stays the same.
  - **Precedence:** on a removed and linked row, `set_member_email` gives `MEMBER_LINKED` for null and for an address; on a removed and account-deleted row, `MEMBER_ACCOUNT_DELETED` for both.
  - **No-op bump:** null on an active row without an email, and the same address set twice under different request ids, both leave `ledger_revision` unchanged. A real change bumps it exactly once.
- **CHECK:** a direct insert or update (as the table owner, bypassing the RPCs) of an invalid address (`Sam@Example.com`, `x`, a non-ASCII one) fails with `check_violation`. Null passes.
- **No enumeration:**
  - `set_member_email` and `add_member` give byte-identical results (apart from ids and revision) for an address with an account and one without;
  - the post-migrate checks above.
- **Anonymity:**
  - a guest gets `ANONYMOUS_USER`;
  - a converted user whose JWT still says `is_anonymous: true` gets `ANONYMOUS_USER` (fail-closed);
  - a permanent user whose DB row says anonymous gets refused.
- **Errors:** a non-owner gets `NOT_OWNER`. Also `MEMBER_LINKED`, `MEMBER_ACCOUNT_DELETED` (set and restore), `DUPLICATE_EMAIL` (case and whitespace variants), `EMAIL_INVALID`.
- **Normalization:** the JS/SQL differential corpus (above).
- **Receipts:**
  - replay;
  - a different email under the same request id gives `IDEMPOTENCY_CONFLICT`;
  - a v1 name-only `add_member` receipt from before the migration still replays.
- **Reads:** a member who isn't the owner can select `invite_pending` and gets a permission error on `email`. Both reads work as a non-owner.
- **Races** (each proven to wait, via `pg_locks`):
  - a claim against `delete_account_data`, both ways round. Run the claim first: #28 then sees the new link and anonymizes it. Run #28 first: the marker exists, so the claim returns `[]` and links nothing, **with the Auth user still present** (the Auth delete not yet run, or failed). After the Auth delete, the marker is gone by cascade.
  - a claim against an email change and an email confirmation on `auth.users`: the Auth update waits for the claim's FOR SHARE. A claim after the change matches only the new address.
  - a claim against `remove_member` and against `set_member_email`;
  - two concurrent claims by the same user: each row links once.
- **Mutation checks:** each of these must be caught. All were run against the migration (2026-12-16); each was caught except the one marked:
  - drop the `email_confirmed_at` check;
  - drop the `account_deleted_at` filter (from both the candidate query and the update: either one alone still guards);
  - drop the re-check under the locks. **Equivalent, so not catchable:** `remove_member` and #28 both clear the email, so a row removed or deleted while the claim waits no longer matches `email = addr`. The status filters in the update are a second guard;
  - drop `lock_owned_groups` from the claim;
  - drop the deletion-marker check;
  - allow an email on a removed row;
  - `=` instead of `is not distinct from` in the CHECK;
  - trust the JWT alone for anonymity;
  - `lower()` instead of the A–Z `translate`: caught by the post-migrate `prosrc` check, not by behaviour (under English locales they agree);
  - `remove_member` keeps the email.

## App side (PR 3, W18)

- **Claim:** `claimMemberLinks` in `lib/dashboard/loaders.ts` (re-exported by `lib/dashboard/queries.ts`, which keeps the `server-only` guard; vitest can't resolve that import, so the loaders and their test live beside it), wrapped in React `cache()` so it runs once per request. **Every `/groups` loader in that file awaits it before it reads:** `loadGroupList` (the sidebar), `loadDashboard` (the group page), `loadGroupCategories` (the settings page and the expense form) and `isGroupOwner`. A unit test fails if a loader that reads group data doesn't await it. The layout and the page render independently, so a direct link to a newly invited group can't 404 before the sidebar claims. The sidebar announces the claimed groups in a polite live region.
- **Members manager:**
  - an optional "Email" field when adding a member;
  - per row: "Add email", or "Invite pending" with "Change email" and "Cancel invite";
  - guests see an explanation and a sign-up link instead;
  - the form checks `normalizeMemberEmail` before sending, and sends the normalized address;
  - `add_member` always gets `p_email`: null when the field is blank, which hashes as a v1 name-only request.
- **A failed claim** is logged and treated as no links: the page renders as before, and the next request claims again.
- **Order guard:** `lib/dashboard/loaders.test.ts` holds every read until the claim resolves. Locally, the e2e direct-link tests still passed with the page-side claims removed, because the layout's claim happened to finish first, so the unit test is the real guard.
- **e2e** (`e2e/dashboard-members-email.spec.ts`, local stack):
  - the owner adds an email;
  - a second browser context signs up and confirms through Mailpit;
  - the group shows in that user's sidebar, and they add an expense.
  - **Direct navigation:** a third user, invited after signing in, opens `/groups/<id>` straight away. The page renders (not a 404), and the group is in the sidebar.
  - **Direct navigation to settings:** the group has custom categories. An invited user's first request is `/groups/<id>/settings`, and the page shows every category, the custom ones included.
  - A guest owner sees no email field.
  - Plus axe, keyboard, 320 px, light and dark.
