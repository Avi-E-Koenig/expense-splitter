-- #8: the contract every ledger write follows. Two pieces: the group lock
-- and idempotency receipts. docs/ledger-writes.md is the prose version.
--
-- 1. THE group lock: public.lock_group_ledger(group_id), a transaction-
--    scoped advisory lock on the key 'group_ledger:' || group_id. Every
--    write that changes a group's ledger takes it first, before reading
--    anything it will check: expenses (save, edit, delete), settlements,
--    member removal, category deletion, currency rebase. Authorization
--    and every eligibility check (membership, zero balance, limits,
--    revision) happen AFTER the lock, so nothing can change between the
--    check and the write. One lock per group, never two groups in one
--    transaction (no lock-ordering deadlocks). Readers never take it:
--    they use one statement (one MVCC snapshot) instead, see
--    get_group_snapshot.
--    Why advisory and not SELECT ... FOR UPDATE on the group row: the key
--    exists before the row is read, and it locks the ledger, not the row,
--    so plain group-row updates (rename) don't have to queue behind it.
--
-- 2. Idempotency receipts: one row per (group, client request id), written
--    in the same transaction as the write it records. It keeps the
--    request's hash and the exact result the first call returned, so a
--    retry gets that same result even after the expense is later edited
--    or deleted (the expense row itself is not the receipt: it changes).
--    Same key + same hash = the stored result again (replayed: true);
--    same key + another hash = IDEMPOTENCY_CONFLICT. Keys are scoped to a
--    group; the hash includes the operation name, so one key can't serve
--    two kinds of write. A receipt is never updated or deleted while its
--    group exists (it goes with the group).

create function public.lock_group_ledger(target_group uuid)
returns void
language plpgsql
volatile
security invoker
set search_path = ''
as $$
begin
  if target_group is null then
    raise exception 'NULL_INPUT' using errcode = '22004';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('group_ledger:' || target_group::text, 0));
end
$$;

create table public.ledger_receipts (
  group_id uuid not null references public.groups (id) on delete cascade,
  request_id uuid not null,
  -- 'save_expense' today; settlements and edits add theirs.
  operation text not null check (operation ~ '^[a-z_]{1,40}$'),
  -- sha256 hex of the canonical request (see the write RPC).
  request_hash text not null check (request_hash ~ '^[0-9a-f]{64}$'),
  -- The first call's result, returned verbatim on a replay.
  result jsonb not null,
  created_by uuid not null references auth.users (id),
  created_at timestamptz not null default now(),
  primary key (group_id, request_id)
);

-- Receipts are write-path internals: RLS on, no policy, no grant.
alter table public.ledger_receipts enable row level security;
revoke all on public.ledger_receipts
  from public, anon, authenticated, service_role;
revoke all on function public.lock_group_ledger(uuid)
  from public, anon, authenticated, service_role;
