-- #16: groups and members by name. Seven write RPCs on the ledger write
-- contract (docs/ledger-writes.md): create_group, update_group,
-- delete_group, add_member, rename_member, remove_member, restore_member.
--
-- Shared shape, as save_expense: SECURITY DEFINER, search_path '', EXECUTE
-- for authenticated only; NOT_AUTHENTICATED, then NULL/shape checks (no
-- reads), then the lock, then authorization, then the receipt, then the
-- checks that read, then the write, one revision bump, and a jsonb result
-- whose ids are uuids, revision a decimal string, flags JSON booleans.
--
-- Authorization: the caller must be an active member (else NOT_A_MEMBER,
-- for an unknown group too); management is the owner's (else NOT_OWNER,
-- 42501). Guests are users like any other: no is_anonymous branch.
--
-- Locks. Group-scoped writes take lock_group_ledger(group). create_group
-- and seed_guest take the per-user lock 'owned_groups:' || uid instead
-- (one lock per transaction either way), so the 20-owned-groups limit
-- holds under concurrency, seed batches included.
--
-- Receipts. Group-scoped writes use ledger_receipts (they go with the
-- group). create_group and delete_group use actor_receipts, keyed by
-- (actor, request id) and outside the group's cascade: a delayed retry of
-- a create whose group was since deleted replays the tombstone instead of
-- making a new group, and a retry of a delete proves it happened (a
-- missing group alone can't).
--
-- Members. Names are compared trimmed (trim_ws: JS trim's whitespace
-- set, not just spaces) and case-folded (lower). The limit
-- is 20 member ROWS per group, removed ones included, so history can't
-- grow without bound; a restore adds no row and is allowed at 20. Names
-- are unique per group across active AND removed members (rename refuses
-- any name in use), so a re-add by name is never ambiguous:
--   - add_member with an active member's name: DUPLICATE_NAME;
--   - with a removed UNLINKED member's name: restores that member (same
--     id, name, colour, history; the given colour is ignored);
--   - with a removed LINKED member's name: RESTORE_REQUIRES_ID. A stranger
--     who shares the name must not bring the account's access back; the
--     owner restores it deliberately with restore_member(id).
-- remove_member needs a zero net (spec #1 story 42), read after the lock;
-- the owner's own member can't be removed (ownership transfer is #28).
-- A removed member stays in history and balances (the view keeps them).
--
-- Errors (message = code): NOT_AUTHENTICATED, NOT_A_MEMBER, NOT_OWNER
-- (42501); NULL_INPUT (22004); NAME_INVALID, DESCRIPTION_INVALID,
-- AVATAR_INVALID, UNSUPPORTED_CURRENCY, CURRENCY_LOCKED, DUPLICATE_NAME,
-- RESTORE_REQUIRES_ID, MEMBER_NOT_FOUND, MEMBER_NOT_REMOVED, OWNER_MEMBER,
-- BALANCE_NOT_ZERO, GROUP_NOT_SETTLED, INVALID_REVISION, STALE_REVISION
-- (22023); GROUP_LIMIT, MEMBER_LIMIT (P0001); IDEMPOTENCY_CONFLICT (23505).

-- Receipts for writes that outlive (or precede) their group.
create table public.actor_receipts (
  actor uuid not null references auth.users (id) on delete cascade,
  request_id uuid not null,
  operation text not null check (operation in ('create_group', 'delete_group')),
  request_hash text not null check (request_hash ~ '^[0-9a-f]{64}$'),
  -- A minimal tombstone: ids, flags, the revision. No names.
  result jsonb not null,
  created_at timestamptz not null default now(),
  primary key (actor, request_id)
);
-- Write-path internals: RLS on, no policy, no grant. Only the actor's own
-- RPC calls read them (the key starts with auth.uid()).
alter table public.actor_receipts enable row level security;
revoke all on public.actor_receipts
  from public, anon, authenticated, service_role;

-- Internal helpers (no EXECUTE for API roles).

-- The per-user lock behind the owned-group limit.
create function public.lock_owned_groups(actor uuid)
returns void
language plpgsql
volatile
security invoker
set search_path = ''
as $$
begin
  if actor is null then
    raise exception 'NULL_INPUT' using errcode = '22004';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('owned_groups:' || actor::text, 0));
end
$$;

-- sha256 hex of a canonical request.
create function public.request_hash(request jsonb)
returns text
language sql
immutable
security invoker
set search_path = ''
as $$
  select encode(sha256(convert_to(request::text, 'UTF8')), 'hex')
$$;

-- A group-scoped receipt: the stored result with replayed = true, NULL if
-- there is none, IDEMPOTENCY_CONFLICT for another hash or operation.
create function public.group_receipt(
  target_group uuid, request uuid, op text, hash text)
returns jsonb
language plpgsql
stable
security invoker
set search_path = ''
as $$
declare
  r record;
begin
  select x.operation, x.request_hash, x.result into r
    from public.ledger_receipts x
   where x.group_id = target_group and x.request_id = request;
  if not found then
    return null;
  end if;
  if r.operation = op and r.request_hash = hash then
    return r.result || jsonb_build_object('replayed', true);
  end if;
  raise exception 'IDEMPOTENCY_CONFLICT' using errcode = '23505';
end
$$;

-- The same for actor_receipts.
create function public.actor_receipt(
  who uuid, request uuid, op text, hash text)
returns jsonb
language plpgsql
stable
security invoker
set search_path = ''
as $$
declare
  r record;
begin
  select x.operation, x.request_hash, x.result into r
    from public.actor_receipts x
   where x.actor = who and x.request_id = request;
  if not found then
    return null;
  end if;
  if r.operation = op and r.request_hash = hash then
    return r.result || jsonb_build_object('replayed', true);
  end if;
  raise exception 'IDEMPOTENCY_CONFLICT' using errcode = '23505';
end
$$;

-- Write an actor receipt. create_group (user lock) and delete_group
-- (group lock) share the key space but not a lock, so two calls with one
-- (actor, request id) can both miss the receipt; the second insert then
-- waits for the first and hits the primary key. That is a key reused for
-- another request: IDEMPOTENCY_CONFLICT, not a raw 23505 with the
-- constraint's name.
create function public.write_actor_receipt(
  who uuid, request uuid, op text, hash text, result jsonb)
returns void
language plpgsql
volatile
security invoker
set search_path = ''
as $$
declare
  v_constraint text;
begin
  insert into public.actor_receipts
    (actor, request_id, operation, request_hash, result)
  values (who, request, op, hash, result);
exception when unique_violation then
  get stacked diagnostics v_constraint = constraint_name;
  if v_constraint = 'actor_receipts_pkey' then
    raise exception 'IDEMPOTENCY_CONFLICT' using errcode = '23505';
  end if;
  raise;
end
$$;

-- After the lock: the caller is an active member (NOT_A_MEMBER) and, when
-- owner_only, the owner (NOT_OWNER).
create function public.authorize_group(
  target_group uuid, who uuid, owner_only boolean)
returns void
language plpgsql
stable
security invoker
set search_path = ''
as $$
begin
  if not exists (
    select 1 from public.members m
     where m.group_id = target_group and m.user_id = who
       and m.removed_at is null
  ) then
    raise exception 'NOT_A_MEMBER' using errcode = '42501';
  end if;
  if owner_only and not exists (
    select 1 from public.groups g
     where g.id = target_group and g.owner_id = who
  ) then
    raise exception 'NOT_OWNER' using errcode = '42501';
  end if;
end
$$;

-- Strip leading and trailing whitespace: exactly the characters
-- JavaScript's String.prototype.trim removes (tab, newlines, vertical tab,
-- form feed, space, NBSP, the Unicode space separators, U+2028/2029,
-- U+FEFF), so the app's zod/trim and the database agree on what a name is.
-- btrim strips plain spaces only: a tab-only name would pass, and a
-- tab-padded name would miss the duplicate and restore checks.
create function public.trim_ws(t text)
returns text
language sql
immutable
parallel safe
security invoker
set search_path = ''
as $$
  select regexp_replace(t,
    '^[\t\n\v\f\r \u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]+|[\t\n\v\f\r \u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]+$',
    '', 'g')
$$;

-- A trimmed name of 1 .. max_len characters, or NAME_INVALID.
create function public.clean_name(name text, max_len integer)
returns text
language plpgsql
immutable
security invoker
set search_path = ''
as $$
declare
  t text := public.trim_ws(name);
begin
  if char_length(t) not between 1 and max_len then
    raise exception 'NAME_INVALID' using errcode = '22023';
  end if;
  return t;
end
$$;

-- '#RRGGBB', upper-cased, or AVATAR_INVALID.
create function public.clean_avatar(color text)
returns text
language plpgsql
immutable
security invoker
set search_path = ''
as $$
begin
  if color collate "C" !~ '^#[0-9A-Fa-f]{6}$' then
    raise exception 'AVATAR_INVALID' using errcode = '22023';
  end if;
  return upper(color);
end
$$;

-- A supported currency code, or UNSUPPORTED_CURRENCY.
create function public.clean_currency(code text)
returns text
language plpgsql
immutable
security invoker
set search_path = ''
as $$
begin
  if code collate "C" !~ '^[A-Z]{3}$' then
    raise exception 'UNSUPPORTED_CURRENCY' using errcode = '22023';
  end if;
  perform money.minor_units(code);  -- UNSUPPORTED_CURRENCY if unknown
  return code;
end
$$;

-- Bump the revision; return it.
create function public.bump_revision(target_group uuid)
returns bigint
language sql
volatile
security invoker
set search_path = ''
as $$
  update public.groups g set ledger_revision = g.ledger_revision + 1
   where g.id = target_group
  returning g.ledger_revision
$$;

revoke all on function
  public.lock_owned_groups(uuid),
  public.trim_ws(text),
  public.request_hash(jsonb),
  public.group_receipt(uuid, uuid, text, text),
  public.actor_receipt(uuid, uuid, text, text),
  public.write_actor_receipt(uuid, uuid, text, text, jsonb),
  public.authorize_group(uuid, uuid, boolean),
  public.clean_name(text, integer),
  public.clean_avatar(text),
  public.clean_currency(text),
  public.bump_revision(uuid)
  from public, anon, authenticated, service_role;

-- create_group: the group, and the caller as its first (owner) member.
create function public.create_group(
  p_request_id uuid,
  p_name text,
  p_description text,
  p_currency text,
  p_owner_name text,
  p_avatar_color text
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  uid uuid := auth.uid();
  v_name text;
  v_description text;
  owner_name text;
  color text;
  hash text;
  replay jsonb;
  gid uuid;
  mid uuid;
  result jsonb;
begin
  if uid is null then
    raise exception 'NOT_AUTHENTICATED' using errcode = '42501';
  end if;
  if p_request_id is null or p_name is null or p_currency is null
     or p_owner_name is null or p_avatar_color is null then
    raise exception 'NULL_INPUT' using errcode = '22004';
  end if;
  v_name := public.clean_name(p_name, 100);
  v_description := nullif(public.trim_ws(p_description), '');
  if char_length(v_description) > 500 then
    raise exception 'DESCRIPTION_INVALID' using errcode = '22023';
  end if;
  perform public.clean_currency(p_currency);
  owner_name := public.clean_name(p_owner_name, 80);
  color := public.clean_avatar(p_avatar_color);

  perform public.lock_owned_groups(uid);

  hash := public.request_hash(jsonb_build_object(
    'op', 'create_group', 'v', 1, 'actor', uid, 'name', v_name,
    'description', v_description, 'currency', p_currency,
    'owner_name', owner_name, 'avatar', color));
  replay := public.actor_receipt(uid, p_request_id, 'create_group', hash);
  if replay is not null then
    return replay;
  end if;

  if (select count(*) from public.groups g where g.owner_id = uid) >= 20 then
    raise exception 'GROUP_LIMIT' using errcode = 'P0001';
  end if;

  insert into public.groups (name, description, default_currency, owner_id)
  values (v_name, v_description, p_currency, uid)
  returning id into gid;
  insert into public.members
    (group_id, user_id, display_name, avatar_color, sort_order)
  values (gid, uid, owner_name, color, 0)
  returning id into mid;

  result := jsonb_build_object(
    'group_id', gid, 'member_id', mid, 'replayed', false,
    'ledger_revision', '0');
  perform public.write_actor_receipt(uid, p_request_id, 'create_group', hash, result);
  return result;
end
$$;

-- update_group: name, description, and the currency while the group has
-- no transactions (a rebase, #20, handles the rest).
create function public.update_group(
  p_group_id uuid,
  p_request_id uuid,
  p_name text,
  p_description text,
  p_currency text
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  uid uuid := auth.uid();
  v_name text;
  v_description text;
  hash text;
  replay jsonb;
  current_ccy text;
  revision bigint;
  result jsonb;
begin
  if uid is null then
    raise exception 'NOT_AUTHENTICATED' using errcode = '42501';
  end if;
  if p_group_id is null or p_request_id is null or p_name is null
     or p_currency is null then
    raise exception 'NULL_INPUT' using errcode = '22004';
  end if;
  v_name := public.clean_name(p_name, 100);
  v_description := nullif(public.trim_ws(p_description), '');
  if char_length(v_description) > 500 then
    raise exception 'DESCRIPTION_INVALID' using errcode = '22023';
  end if;
  perform public.clean_currency(p_currency);

  perform public.lock_group_ledger(p_group_id);
  perform public.authorize_group(p_group_id, uid, true);

  hash := public.request_hash(jsonb_build_object(
    'op', 'update_group', 'v', 1, 'actor', uid, 'group', p_group_id,
    'name', v_name, 'description', v_description, 'currency', p_currency));
  replay := public.group_receipt(p_group_id, p_request_id, 'update_group', hash);
  if replay is not null then
    return replay;
  end if;

  select g.default_currency into current_ccy
    from public.groups g where g.id = p_group_id;
  if p_currency <> current_ccy and (
       exists (select 1 from public.expenses e where e.group_id = p_group_id)
       or exists (select 1 from public.settlements s
                   where s.group_id = p_group_id)) then
    raise exception 'CURRENCY_LOCKED' using errcode = '22023';
  end if;

  update public.groups g
     set name = v_name, description = v_description,
         default_currency = p_currency
   where g.id = p_group_id;
  revision := public.bump_revision(p_group_id);

  result := jsonb_build_object(
    'group_id', p_group_id, 'replayed', false,
    'ledger_revision', revision::text);
  insert into public.ledger_receipts
    (group_id, request_id, operation, request_hash, result, created_by)
  values (p_group_id, p_request_id, 'update_group', hash, result, uid);
  return result;
end
$$;

-- delete_group: only when settled, only at the revision the owner
-- confirmed. Its receipt is an actor receipt: it survives the group.
create function public.delete_group(
  p_group_id uuid,
  p_request_id uuid,
  p_expected_revision text
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  uid uuid := auth.uid();
  hash text;
  replay jsonb;
  revision bigint;
  result jsonb;
begin
  if uid is null then
    raise exception 'NOT_AUTHENTICATED' using errcode = '42501';
  end if;
  if p_group_id is null or p_request_id is null
     or p_expected_revision is null then
    raise exception 'NULL_INPUT' using errcode = '22004';
  end if;
  if p_expected_revision collate "C" !~ '^(0|[1-9][0-9]{0,17})$' then
    raise exception 'INVALID_REVISION' using errcode = '22023';
  end if;

  perform public.lock_group_ledger(p_group_id);

  -- The receipt before authorization: after a delete the group (and the
  -- caller's membership) is gone, and the receipt is the caller's own.
  hash := public.request_hash(jsonb_build_object(
    'op', 'delete_group', 'v', 1, 'actor', uid, 'group', p_group_id,
    'revision', p_expected_revision));
  replay := public.actor_receipt(uid, p_request_id, 'delete_group', hash);
  if replay is not null then
    return replay;
  end if;

  perform public.authorize_group(p_group_id, uid, true);

  select g.ledger_revision into revision
    from public.groups g where g.id = p_group_id;
  if revision <> p_expected_revision::bigint then
    raise exception 'STALE_REVISION' using errcode = '22023',
      detail = revision::text;
  end if;
  if exists (select 1 from public.group_balances b
              where b.group_id = p_group_id and b.net_minor <> 0) then
    raise exception 'GROUP_NOT_SETTLED' using errcode = '22023';
  end if;

  -- Ledger rows first, children before parents: a bare group delete
  -- cascades along several paths at once, and the member foreign keys
  -- (NO ACTION) can be checked before the splits' own cascade has run
  -- (23503, seen in the tests). Then the group takes members, categories
  -- and its ledger_receipts with it.
  delete from public.expense_splits s where s.group_id = p_group_id;
  delete from public.expenses e where e.group_id = p_group_id;
  delete from public.settlements t where t.group_id = p_group_id;
  delete from public.groups g where g.id = p_group_id;

  result := jsonb_build_object(
    'group_id', p_group_id, 'deleted', true, 'replayed', false,
    'ledger_revision', revision::text);
  perform public.write_actor_receipt(uid, p_request_id, 'delete_group', hash, result);
  return result;
end
$$;

-- add_member: a new unlinked member by name, or the restore of a removed
-- unlinked member with that name (see the top).
create function public.add_member(
  p_group_id uuid,
  p_request_id uuid,
  p_name text,
  p_avatar_color text
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  uid uuid := auth.uid();
  name text;
  color text;
  hash text;
  replay jsonb;
  existing record;
  mid uuid;
  restored boolean := false;
  revision bigint;
  result jsonb;
begin
  if uid is null then
    raise exception 'NOT_AUTHENTICATED' using errcode = '42501';
  end if;
  if p_group_id is null or p_request_id is null or p_name is null
     or p_avatar_color is null then
    raise exception 'NULL_INPUT' using errcode = '22004';
  end if;
  name := public.clean_name(p_name, 80);
  color := public.clean_avatar(p_avatar_color);

  perform public.lock_group_ledger(p_group_id);
  perform public.authorize_group(p_group_id, uid, true);

  hash := public.request_hash(jsonb_build_object(
    'op', 'add_member', 'v', 1, 'actor', uid, 'group', p_group_id,
    'name', name, 'avatar', color));
  replay := public.group_receipt(p_group_id, p_request_id, 'add_member', hash);
  if replay is not null then
    return replay;
  end if;

  -- Names are unique per group (active and removed), so at most one row;
  -- the order only makes a legacy duplicate deterministic.
  select m.id, m.user_id, m.removed_at into existing
    from public.members m
   where m.group_id = p_group_id and lower(m.display_name) = lower(name)
   order by m.removed_at is null desc, m.removed_at desc, m.id
   limit 1;
  if found then
    if existing.removed_at is null then
      raise exception 'DUPLICATE_NAME' using errcode = '22023';
    end if;
    if existing.user_id is not null then
      raise exception 'RESTORE_REQUIRES_ID' using errcode = '22023',
        detail = existing.id::text;
    end if;
    update public.members m set removed_at = null where m.id = existing.id;
    mid := existing.id;
    restored := true;
  else
    if (select count(*) from public.members m
         where m.group_id = p_group_id) >= 20 then
      raise exception 'MEMBER_LIMIT' using errcode = 'P0001';
    end if;
    insert into public.members
      (group_id, display_name, avatar_color, sort_order)
    select p_group_id, name, color, coalesce(max(m.sort_order), -1) + 1
      from public.members m where m.group_id = p_group_id
    returning id into mid;
  end if;
  revision := public.bump_revision(p_group_id);

  result := jsonb_build_object(
    'group_id', p_group_id, 'member_id', mid, 'restored', restored,
    'replayed', false, 'ledger_revision', revision::text);
  insert into public.ledger_receipts
    (group_id, request_id, operation, request_hash, result, created_by)
  values (p_group_id, p_request_id, 'add_member', hash, result, uid);
  return result;
end
$$;

-- restore_member: bring back a removed member by id (the only way for a
-- linked one). Adds no row: allowed at the member limit.
create function public.restore_member(
  p_group_id uuid,
  p_request_id uuid,
  p_member_id uuid
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  uid uuid := auth.uid();
  hash text;
  replay jsonb;
  revision bigint;
  result jsonb;
begin
  if uid is null then
    raise exception 'NOT_AUTHENTICATED' using errcode = '42501';
  end if;
  if p_group_id is null or p_request_id is null or p_member_id is null then
    raise exception 'NULL_INPUT' using errcode = '22004';
  end if;

  perform public.lock_group_ledger(p_group_id);
  perform public.authorize_group(p_group_id, uid, true);

  hash := public.request_hash(jsonb_build_object(
    'op', 'restore_member', 'v', 1, 'actor', uid, 'group', p_group_id,
    'member', p_member_id));
  replay := public.group_receipt(p_group_id, p_request_id, 'restore_member', hash);
  if replay is not null then
    return replay;
  end if;

  update public.members m set removed_at = null
   where m.group_id = p_group_id and m.id = p_member_id
     and m.removed_at is not null;
  if not found then
    raise exception 'MEMBER_NOT_REMOVED' using errcode = '22023';
  end if;
  revision := public.bump_revision(p_group_id);

  result := jsonb_build_object(
    'group_id', p_group_id, 'member_id', p_member_id, 'restored', true,
    'replayed', false, 'ledger_revision', revision::text);
  insert into public.ledger_receipts
    (group_id, request_id, operation, request_hash, result, created_by)
  values (p_group_id, p_request_id, 'restore_member', hash, result, uid);
  return result;
end
$$;

-- rename_member: any member, active or removed; the new name must not be
-- in use by another member of the group (active or removed).
create function public.rename_member(
  p_group_id uuid,
  p_request_id uuid,
  p_member_id uuid,
  p_name text
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  uid uuid := auth.uid();
  name text;
  hash text;
  replay jsonb;
  revision bigint;
  result jsonb;
begin
  if uid is null then
    raise exception 'NOT_AUTHENTICATED' using errcode = '42501';
  end if;
  if p_group_id is null or p_request_id is null or p_member_id is null
     or p_name is null then
    raise exception 'NULL_INPUT' using errcode = '22004';
  end if;
  name := public.clean_name(p_name, 80);

  perform public.lock_group_ledger(p_group_id);
  perform public.authorize_group(p_group_id, uid, true);

  hash := public.request_hash(jsonb_build_object(
    'op', 'rename_member', 'v', 1, 'actor', uid, 'group', p_group_id,
    'member', p_member_id, 'name', name));
  replay := public.group_receipt(p_group_id, p_request_id, 'rename_member', hash);
  if replay is not null then
    return replay;
  end if;

  if not exists (select 1 from public.members m
                  where m.group_id = p_group_id and m.id = p_member_id) then
    raise exception 'MEMBER_NOT_FOUND' using errcode = '22023';
  end if;
  if exists (select 1 from public.members m
              where m.group_id = p_group_id and m.id <> p_member_id
                and lower(m.display_name) = lower(name)) then
    raise exception 'DUPLICATE_NAME' using errcode = '22023';
  end if;

  update public.members m set display_name = name where m.id = p_member_id;
  revision := public.bump_revision(p_group_id);

  result := jsonb_build_object(
    'group_id', p_group_id, 'member_id', p_member_id, 'replayed', false,
    'ledger_revision', revision::text);
  insert into public.ledger_receipts
    (group_id, request_id, operation, request_hash, result, created_by)
  values (p_group_id, p_request_id, 'rename_member', hash, result, uid);
  return result;
end
$$;

-- remove_member: soft (removed_at), only at a zero net, never the owner's
-- own member. A removed linked user loses access (is_group_member).
create function public.remove_member(
  p_group_id uuid,
  p_request_id uuid,
  p_member_id uuid
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  uid uuid := auth.uid();
  hash text;
  replay jsonb;
  target record;
  net bigint;
  revision bigint;
  result jsonb;
begin
  if uid is null then
    raise exception 'NOT_AUTHENTICATED' using errcode = '42501';
  end if;
  if p_group_id is null or p_request_id is null or p_member_id is null then
    raise exception 'NULL_INPUT' using errcode = '22004';
  end if;

  perform public.lock_group_ledger(p_group_id);
  perform public.authorize_group(p_group_id, uid, true);

  hash := public.request_hash(jsonb_build_object(
    'op', 'remove_member', 'v', 1, 'actor', uid, 'group', p_group_id,
    'member', p_member_id));
  replay := public.group_receipt(p_group_id, p_request_id, 'remove_member', hash);
  if replay is not null then
    return replay;
  end if;

  select m.id, m.user_id into target
    from public.members m
   where m.group_id = p_group_id and m.id = p_member_id
     and m.removed_at is null;
  if not found then
    raise exception 'MEMBER_NOT_FOUND' using errcode = '22023';
  end if;
  if target.user_id is not distinct from
     (select g.owner_id from public.groups g where g.id = p_group_id) then
    raise exception 'OWNER_MEMBER' using errcode = '22023';
  end if;
  select b.net_minor into net
    from public.group_balances b
   where b.group_id = p_group_id and b.member_id = p_member_id;
  if net <> 0 then
    raise exception 'BALANCE_NOT_ZERO' using errcode = '22023',
      detail = net::text;
  end if;

  update public.members m set removed_at = now() where m.id = p_member_id;
  revision := public.bump_revision(p_group_id);

  result := jsonb_build_object(
    'group_id', p_group_id, 'member_id', p_member_id, 'replayed', false,
    'ledger_revision', revision::text);
  insert into public.ledger_receipts
    (group_id, request_id, operation, request_hash, result, created_by)
  values (p_group_id, p_request_id, 'remove_member', hash, result, uid);
  return result;
end
$$;

revoke all on function
  public.create_group(uuid, text, text, text, text, text),
  public.update_group(uuid, uuid, text, text, text),
  public.delete_group(uuid, uuid, text),
  public.add_member(uuid, uuid, text, text),
  public.restore_member(uuid, uuid, uuid),
  public.rename_member(uuid, uuid, uuid, text),
  public.remove_member(uuid, uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function
  public.create_group(uuid, text, text, text, text, text),
  public.update_group(uuid, uuid, text, text, text),
  public.delete_group(uuid, uuid, text),
  public.add_member(uuid, uuid, text, text),
  public.restore_member(uuid, uuid, uuid),
  public.rename_member(uuid, uuid, uuid, text),
  public.remove_member(uuid, uuid, uuid)
  to authenticated;

-- seed_guest under the owned-groups lock, with the limit for the whole
-- batch. Same body as 20261215160917_seed_guest.sql otherwise; see there.
-- The old per-user 'seed_guest:' lock is replaced, not added: one lock
-- serializes both a user's seeds and their group creation.
create or replace function public.seed_guest()
returns table (group_id uuid, sample_id text)
language plpgsql
volatile
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  uid uuid := auth.uid();
  db_anonymous boolean;
  g jsonb;
  batch integer;
begin
  if uid is null then
    raise exception 'NOT_AUTHENTICATED' using errcode = '42501';
  end if;

  perform public.lock_owned_groups(uid);
  -- FOR SHARE, held to commit: blocks a concurrent conversion.
  select u.is_anonymous into db_anonymous
    from auth.users u where u.id = uid
     for share;
  if db_anonymous is not true
     or coalesce((auth.jwt()->>'is_anonymous')::boolean, false) is not true then
    raise exception 'NOT_ANONYMOUS' using errcode = '42501';
  end if;

  if not exists (select 1 from public.guest_seeds s where s.user_id = uid) then
    select jsonb_array_length(d.data->'groups') into batch
      from seed.sample_data d where d.id = 1;
    if (select count(*) from public.groups gr where gr.owner_id = uid)
       + batch > 20 then
      raise exception 'GROUP_LIMIT' using errcode = 'P0001';
    end if;
    insert into public.guest_seeds (user_id) values (uid);
    for g in
      select v from seed.sample_data d,
             jsonb_array_elements(d.data->'groups') as x(v)
       where d.id = 1
    loop
      perform seed.import_group(uid, g);
    end loop;
  end if;

  return query
  select gr.id, gr.sample_id
    from public.groups gr
    join public.members m
      on m.group_id = gr.id and m.user_id = uid and m.removed_at is null
    join seed.sample_data d on d.id = 1
    cross join lateral jsonb_array_elements(d.data->'groups')
           with ordinality as x(v, ord)
   where gr.owner_id = uid and gr.sample_id = x.v->>'id'
   order by x.ord;
end
$$;
