# Members by email (#19): contract

A group owner can attach an email to a member. When someone signs in with that email, **verified**, the member is linked to their account, and the group appears in their sidebar. Avi's decisions (2026-12-16, [#19](https://github.com/Avi-E-Koenig/expense-splitter/issues/19#issuecomment-7771666262)):

- **D1, auto-link:** there is no accept step. Linking happens on the invitee's next `/groups` load. "Leave group" is a follow-up issue.
- **D2, no email is sent:** everything happens in the app. None of Auth's email budget is used, and nothing reveals which addresses have accounts.
- **D3, the owner never sees the raw email again:** the UI shows "Invite pending" and a "Change email" action.

This page is the contract. The migration (worker L1) implements it. It is queued after the #12 DB migration and also needs #114 (`members.account_deleted_at`). `lib/groups/member-email.ts` holds the matching TypeScript types and the client-side email check.

## Rules

1. **Verified emails only.** A member links only to a user whose `auth.users` row has `email_confirmed_at` set and `is_anonymous` false. The database reads that row by `auth.uid()` and never trusts the JWT's email or `is_anonymous`. Google sign-in counts, because the provider verifies the email and Auth sets `email_confirmed_at`.
2. **No enumeration.** The owner-side writes (`add_member` with an email, `set_member_email`) never read `auth.users`. Their result, error and timing don't depend on whether the address has an account. The owner learns about the link only after the invitee has signed in, when the member shows as linked. The spec accepts that.
3. **Never reassign.** Only a row that is unlinked (`user_id is null`), active (`removed_at is null`) and not deleted (`account_deleted_at is null`) can link. No RPC takes a target user id, so there is no way to link a member to someone else.
4. **Anonymous users can't use emails.** A guest owner gets `ANONYMOUS_USER` for any email input. Adding members by name still works for guests. A guest's claim links nothing.
5. **The email is private and short-lived.** `members.email` stays out of the API roles' column grants. No read returns it. The claim clears it once the row links. #28 clears it too.
6. **Ledger-write conventions apply** (`docs/ledger-writes.md`): take the group lock first, authorize after it, write receipts, bump the revision, return money as strings, and trim with `trim_ws`.

## Email normalization

`normalized = lower(trim_ws(input))`.

- It is valid when it has 1–320 characters, contains exactly one `@`, has a non-empty local part and domain, and has no whitespace. Otherwise the RPC raises `EMAIL_INVALID`.
- `lib/groups/member-email.ts` `normalizeMemberEmail` gives the same answer, so the form can check before it sends.
- The check is not RFC 5322. It only rejects obvious typos. A wrong but well-formed address simply never links.

## Schema

- `members.email` already exists (`core_schema`). It now stores the normalized form only.
- Unique index `members_group_email_key` on `(group_id, email) where email is not null`. It covers active and removed rows, and its error is `DUPLICATE_EMAIL`. It only ever reveals the group's own data.
- Index on `(email) where user_id is null and email is not null`, for the claim.

## RPCs

### `add_member(p_group_id, p_request_id, p_name, p_avatar_color, p_email text default null)`

- Behaves as today, plus:
  - an optional email, normalized and checked before the lock;
  - a non-null email from an anonymous caller raises `ANONYMOUS_USER`.
- **Hash:** the `email` key goes into the canonical request **only when it is non-null**. Name-only calls hash exactly as in v1, so their stored receipts keep replaying. `v` stays 1.
- **Restore by name:** the row keeps its existing email, and a supplied email is used only when the row has none. Changing an email always goes through `set_member_email`.

### `set_member_email(p_group_id, p_request_id, p_member_id, p_email text)`

- Owner only. `p_email` null removes the email (cancels the invite).
- Order of checks:
  1. null and shape checks (`NULL_INPUT` for the group, request or member id; `EMAIL_INVALID`);
  2. `ANONYMOUS_USER`;
  3. take the lock, then authorize as owner (`NOT_A_MEMBER`, `NOT_OWNER`);
  4. receipt `set_member_email` (replay, or `IDEMPOTENCY_CONFLICT`);
  5. `MEMBER_NOT_FOUND` (not in this group);
  6. `MEMBER_LINKED` (`user_id` set);
  7. `MEMBER_ACCOUNT_DELETED` (`account_deleted_at` set);
  8. `DUPLICATE_EMAIL`.
- Works on removed members too, so an invite can be set before restoring them.
- **Hash:** `{op: 'set_member_email', v: 1, actor, group, member, email}`, where `email` is the normalized address or null.
- **Bumps `ledger_revision`**, since `invite_pending` in the snapshot changes.
- Returns `{group_id, member_id, invite_pending, replayed, ledger_revision}`.

### `claim_member_links()`

- No arguments. SECURITY DEFINER on `auth.uid()`. EXECUTE is granted to `authenticated` only. `search_path ''`.
- No user: `NOT_AUTHENTICATED`.
- Returns `[]` without writing when the user is anonymous or has no verified email. It does not raise an error, so there is nothing to probe.
- Finds the candidate rows: `email = lower(auth.users.email)`, `user_id is null`, `removed_at is null`, `account_deleted_at is null`.
- Takes `lock_group_ledger` for each candidate group, one at a time in global group-id order. This is #28's pattern and can't deadlock with single-group writers.
- After the locks, re-checks each row and **skips** it if:
  - it no longer matches, or
  - the user is already a member of that group (`members_group_user_key`). That row stays "Invite pending", and the owner can change or remove the email.
- Each linked row gets `user_id = uid` and `email = null`.
- Bumps the revision once per group it linked in.
- Returns `[{group_id, group_name, member_id}]`, ordered by group name, then id. The app uses it for the "You were added to …" notice.
- **There are no receipts or request id.** The call is idempotent by state: a second call finds nothing. This is a documented exception to the ledger-receipts rule, like #28's `delete_account_data`.

## Reads

- `get_group_snapshot` and `get_group_list` add `members[].invite_pending` (boolean: `email is not null`) for every member. It shows the same value to all members and never shows the address.
- `user_id` (linked or not) and #114's `account_deleted` already exist.
- The members in `get_group_list` must still equal the snapshot's, as its own test requires.

## Error codes (new)

| code                     | errcode | when                                          |
| ------------------------ | ------- | --------------------------------------------- |
| `EMAIL_INVALID`          | 22023   | fails the shape check                         |
| `DUPLICATE_EMAIL`        | 22023   | another row in this group has it              |
| `MEMBER_LINKED`          | 22023   | the member already belongs to an account      |
| `MEMBER_ACCOUNT_DELETED` | 22023   | the member's account was deleted (#28)        |
| `ANONYMOUS_USER`         | 42501   | a guest sent an email (the same code as #114) |

Every one of them settles its request, so the app may drop the request id. When the migration lands, they join `RPC_REFUSALS` in `lib/groups/manage.ts`, and its test keeps that list in step with the migrations.

## Interactions

- **#28 (delete account, PR #114):** member rows become name-only, with `email` set to null and `account_deleted_at` set. So:
  - the claim never matches them;
  - `set_member_email` refuses them (`MEMBER_ACCOUNT_DELETED`);
  - a new member row with the same address can link to a new account: a new person, a new row.
- **#18 (guest → account):** the uid is unchanged. Once `email_change` is confirmed, `is_anonymous` is false and `email_confirmed_at` is set, and the next `/groups` load claims. A guest's own groups need nothing.
- **Account email change:** links are stored by `user_id`, so they stay. A later claim matches on the new address.
- **`remove_member`:** keeps the email, and the claim skips removed rows. Restoring the member makes the invite live again.

## Tests (L1, `test/db/members-email.test.ts`, run as real users through the API)

- An unverified email doesn't link. Neither does an anonymous user, even one whose `auth.users.email` is set.
- A verified match links: the group appears in `get_group_list`, the email is cleared, and the revision goes up by 1.
- These never link: an already-linked row, a removed row, an `account_deleted_at` row, a row in a group where the user is already a member.
- A second claim returns `[]` with no bump.
- No enumeration:
  - `set_member_email` and `add_member` give byte-identical results (apart from ids and revision) for an address with an account and one without;
  - post-migrate pins that neither function's body references `auth.users`, while `claim_member_links` does.
- Owner-only: a non-owner gets `NOT_OWNER`. Error cases: `MEMBER_LINKED`, `MEMBER_ACCOUNT_DELETED`, `DUPLICATE_EMAIL` (case and whitespace variants), `EMAIL_INVALID`.
- Receipts:
  - replay;
  - a different email under the same request id gives `IDEMPOTENCY_CONFLICT`;
  - a v1 name-only `add_member` receipt from before the migration still replays.
- Races:
  - a claim against `remove_member`, and a claim against `set_member_email`: both wait on the advisory lock (`pg_locks`);
  - two concurrent claims by the same user link each row once.
- Mutation checks:
  - drop the `email_confirmed_at` check;
  - drop the `account_deleted_at` filter;
  - read `is_anonymous` from the JWT.

## App side (PR 2, W18)

- **Claim:** the `/groups` layout's server read calls `claim_member_links()` before `get_group_list`, and the notice announces the groups that were linked.
- **Members manager:**
  - an optional "Email" field when adding a member;
  - per row: "Add email", or "Invite pending" with "Change email" and "Cancel invite";
  - guests see an explanation and a sign-up link instead.
- **e2e** (`e2e/dashboard-members-email.spec.ts`, local stack):
  - the owner adds an email;
  - a second browser context signs up and confirms through Mailpit;
  - the group shows in that user's sidebar, and they add an expense;
  - plus axe, keyboard, 320 px, light and dark.
