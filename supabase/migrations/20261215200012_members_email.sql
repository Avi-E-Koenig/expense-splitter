-- #19: members by email. The contract is docs/members-email.md; this is it
-- in SQL. In short:
-- - members.email holds only normalize_member_email() output (a CHECK),
--   one address per group (a unique index), and stays out of the API
--   roles' grants. members.invite_pending (generated) is what the reads
--   and the caller can see.
-- - add_member gains p_email (the 4-argument version is dropped);
--   set_member_email sets or cancels an invite; remove_member clears it.
--   Neither owner write reads another user's auth.users row or looks
--   anything up by the address: no enumeration.
-- - claim_member_links() links the caller's verified address to matching
--   unlinked, active, non-deleted rows, under lock_owned_groups(uid), the
--   caller's auth.users row FOR SHARE and each group's ledger lock (rule 7:
--   #28's order), and refuses while #28's account_deletions marker exists.

-- The one normalization (JS twin: lib/groups/member-email.ts). trim_ws,
-- then printable ASCII only (0x21-0x7E: no whitespace, control or
-- non-ASCII, so JS .length = char_length), 1-320 characters, exactly one
-- `@` with something on each side, then A-Z folded with translate(), not
-- lower(), so no locale changes the result. NULL when invalid.
create function public.normalize_member_email(input text)
returns text
language sql
immutable
security invoker
set search_path = ''
as $$
  select case
           when char_length(s.t) between 1 and 320
            and s.t ~ '^[\x21-\x7e]+$'
            and s.t ~ '^[^@]+@[^@]+$'
           then translate(s.t, 'ABCDEFGHIJKLMNOPQRSTUVWXYZ',
                               'abcdefghijklmnopqrstuvwxyz')
         end
    from (select public.trim_ws(input) as t) s
$$;

-- Whether the caller must be treated as a guest: their own auth.users row
-- says so, there is no row, or the JWT says so. The JWT can only add a
-- refusal (fail closed). Reads the caller's own row by auth.uid() only: no
-- argument, so no input address can reach auth.users. Internal: called by
-- the definers below, which run as the owner.
create function public.caller_is_anonymous()
returns boolean
language sql
stable
security invoker
set search_path = ''
as $$
  select coalesce((select u.is_anonymous from auth.users u
                    where u.id = auth.uid()), true)
      or coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false)
$$;

revoke all on function
  public.normalize_member_email(text),
  public.caller_is_anonymous()
  from public, anon, authenticated, service_role;

-- Nothing writes members.email yet (seed_guest leaves it NULL), but
-- normalize what is there before the CHECK: an invalid address becomes
-- NULL.
update public.members m
   set email = public.normalize_member_email(m.email)
 where m.email is not null
   and m.email is distinct from public.normalize_member_email(m.email);

-- IS NOT DISTINCT FROM, not =: the normalizer returns NULL for an invalid
-- address, `=` would then be UNKNOWN, and a CHECK passes on UNKNOWN.
alter table public.members
  add constraint members_email_normalized
  check (email is not distinct from public.normalize_member_email(email));

alter table public.members
  add column invite_pending boolean generated always as (email is not null) stored;
grant select (invite_pending) on public.members to authenticated;

-- One address per group, active and removed rows alike.
create unique index members_group_email_key
  on public.members (group_id, email) where email is not null;
-- The claim's lookup.
create index members_pending_email_idx
  on public.members (email) where user_id is null and email is not null;

-- add_member, with an optional email. Name-only calls hash exactly as v1
-- (the email key only when it is set), so stored receipts keep replaying.
drop function public.add_member(uuid, uuid, text, text);
create function public.add_member(
  p_group_id uuid,
  p_request_id uuid,
  p_name text,
  p_avatar_color text,
  p_email text default null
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
  addr text;
  hash text;
  replay jsonb;
  existing record;
  mid uuid;
  restored boolean := false;
  restoring boolean;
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
  if p_email is not null then
    addr := public.normalize_member_email(p_email);
    if addr is null then
      raise exception 'EMAIL_INVALID' using errcode = '22023';
    end if;
    if public.caller_is_anonymous() then
      raise exception 'ANONYMOUS_USER' using errcode = '42501';
    end if;
  end if;

  perform public.lock_group_ledger(p_group_id);
  perform public.authorize_group(p_group_id, uid, true);

  hash := public.request_hash(
    jsonb_build_object(
      'op', 'add_member', 'v', 1, 'actor', uid, 'group', p_group_id,
      'name', name, 'avatar', color)
    || case when addr is null then '{}'::jsonb
            else jsonb_build_object('email', addr) end);
  replay := public.group_receipt(p_group_id, p_request_id, 'add_member', hash);
  if replay is not null then
    return replay;
  end if;

  -- Names are unique per group (active and removed), so at most one row;
  -- the order only makes a legacy duplicate deterministic.
  select m.id, m.user_id, m.removed_at, m.account_deleted_at into existing
    from public.members m
   where m.group_id = p_group_id and lower(m.display_name) = lower(name)
   order by m.removed_at is null desc, m.removed_at desc, m.id
   limit 1;
  restoring := found;
  if restoring then
    if existing.removed_at is null then
      raise exception 'DUPLICATE_NAME' using errcode = '22023';
    end if;
    if existing.user_id is not null then
      raise exception 'RESTORE_REQUIRES_ID' using errcode = '22023',
        detail = existing.id::text;
    end if;
    if addr is not null and existing.account_deleted_at is not null then
      raise exception 'MEMBER_ACCOUNT_DELETED' using errcode = '22023';
    end if;
  elsif (select count(*) from public.members m
          where m.group_id = p_group_id) >= 20 then
    raise exception 'MEMBER_LIMIT' using errcode = 'P0001';
  end if;
  if addr is not null and exists (
       select 1 from public.members m
        where m.group_id = p_group_id and m.email = addr) then
    raise exception 'DUPLICATE_EMAIL' using errcode = '22023';
  end if;

  if restoring then
    -- A removed row has no email (remove_member clears it); a restore with
    -- an address sets it.
    update public.members m
       set removed_at = null, email = coalesce(addr, m.email)
     where m.id = existing.id;
    mid := existing.id;
    restored := true;
  else
    insert into public.members
      (group_id, display_name, avatar_color, sort_order, email)
    select p_group_id, name, color, coalesce(max(m.sort_order), -1) + 1, addr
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

-- set_member_email: owner only; NULL cancels the invite. Checks 5-9 run in
-- order and the first failure wins, a NULL address included. The revision
-- moves only when the stored email changes.
create function public.set_member_email(
  p_group_id uuid,
  p_request_id uuid,
  p_member_id uuid,
  p_email text
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  uid uuid := auth.uid();
  addr text;
  hash text;
  replay jsonb;
  target record;
  revision bigint;
  result jsonb;
begin
  if uid is null then
    raise exception 'NOT_AUTHENTICATED' using errcode = '42501';
  end if;
  -- 1. Inputs.
  if p_group_id is null or p_request_id is null or p_member_id is null then
    raise exception 'NULL_INPUT' using errcode = '22004';
  end if;
  if p_email is not null then
    addr := public.normalize_member_email(p_email);
    if addr is null then
      raise exception 'EMAIL_INVALID' using errcode = '22023';
    end if;
  end if;
  -- 2. Guests never touch emails, whatever p_email is.
  if public.caller_is_anonymous() then
    raise exception 'ANONYMOUS_USER' using errcode = '42501';
  end if;

  -- 3. Lock, then the owner.
  perform public.lock_group_ledger(p_group_id);
  perform public.authorize_group(p_group_id, uid, true);

  -- 4. Receipt.
  hash := public.request_hash(jsonb_build_object(
    'op', 'set_member_email', 'v', 1, 'actor', uid, 'group', p_group_id,
    'member', p_member_id, 'email', addr));
  replay := public.group_receipt(p_group_id, p_request_id, 'set_member_email', hash);
  if replay is not null then
    return replay;
  end if;

  -- 5-9. The row.
  select m.user_id, m.removed_at, m.account_deleted_at, m.email into target
    from public.members m
   where m.group_id = p_group_id and m.id = p_member_id;
  if not found then
    raise exception 'MEMBER_NOT_FOUND' using errcode = '22023';
  end if;
  if target.user_id is not null then
    raise exception 'MEMBER_LINKED' using errcode = '22023';
  end if;
  if target.account_deleted_at is not null then
    raise exception 'MEMBER_ACCOUNT_DELETED' using errcode = '22023';
  end if;
  if target.removed_at is not null and addr is not null then
    raise exception 'MEMBER_REMOVED' using errcode = '22023';
  end if;
  if addr is not null and exists (
       select 1 from public.members m
        where m.group_id = p_group_id and m.id <> p_member_id
          and m.email = addr) then
    raise exception 'DUPLICATE_EMAIL' using errcode = '22023';
  end if;

  if target.email is distinct from addr then
    update public.members m set email = addr where m.id = p_member_id;
    revision := public.bump_revision(p_group_id);
  else
    select g.ledger_revision into revision
      from public.groups g where g.id = p_group_id;
  end if;

  result := jsonb_build_object(
    'group_id', p_group_id, 'member_id', p_member_id,
    'invite_pending', addr is not null, 'replayed', false,
    'ledger_revision', revision::text);
  insert into public.ledger_receipts
    (group_id, request_id, operation, request_hash, result, created_by)
  values (p_group_id, p_request_id, 'set_member_email', hash, result, uid);
  return result;
end
$$;

-- remove_member: as 20261215200005_group_writes.sql, plus email = NULL, so
-- an invite can't come back to life on restore. Same hash (v1).
create or replace function public.remove_member(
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

  update public.members m set removed_at = now(), email = null
   where m.id = p_member_id;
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

-- claim_member_links: link the caller's verified address. No request id:
-- idempotent by state (a linked row no longer matches). Returns [] with no
-- error for a guest, an unconfirmed or unusable address, or a pending
-- deletion, so there is nothing to probe.
create function public.claim_member_links()
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  uid uuid := auth.uid();
  me record;
  addr text;
  groups_found uuid[];
  gid uuid;
  mid uuid;
  linked jsonb := '[]'::jsonb;
begin
  if uid is null then
    raise exception 'NOT_AUTHENTICATED' using errcode = '42501';
  end if;

  -- 1. #28's lock: no interleaving with delete_account_data.
  perform public.lock_owned_groups(uid);
  if exists (select 1 from public.account_deletions d where d.user_id = uid) then
    return '[]'::jsonb;
  end if;

  -- 2. The caller's own row, held to commit: the address can't change or
  -- be confirmed differently mid-claim, and the Auth delete waits.
  select u.email, u.email_confirmed_at, u.is_anonymous into me
    from auth.users u where u.id = uid
     for share;
  -- 3. Verified, permanent, usable.
  if not found or me.is_anonymous is not false
     or me.email_confirmed_at is null then
    return '[]'::jsonb;
  end if;
  addr := public.normalize_member_email(me.email);
  if addr is null then
    return '[]'::jsonb;
  end if;

  -- 4-5. Candidate groups, locked in global id order.
  select array_agg(distinct m.group_id order by m.group_id) into groups_found
    from public.members m
   where m.email = addr and m.user_id is null and m.removed_at is null
     and m.account_deleted_at is null;
  foreach gid in array coalesce(groups_found, '{}') loop
    perform public.lock_group_ledger(gid);
  end loop;

  -- 6-7. Re-check under the locks; skip a group the caller is already in.
  foreach gid in array coalesce(groups_found, '{}') loop
    update public.members m
       set user_id = uid, email = null
     where m.group_id = gid and m.email = addr and m.user_id is null
       and m.removed_at is null and m.account_deleted_at is null
       and not exists (select 1 from public.members x
                        where x.group_id = gid and x.user_id = uid)
    returning m.id into mid;
    if mid is not null then
      perform public.bump_revision(gid);
      linked := linked || jsonb_build_array(jsonb_build_object(
        'group_id', gid,
        'group_name', (select g.name from public.groups g where g.id = gid),
        'member_id', mid));
      mid := null;
    end if;
  end loop;

  return coalesce((
    select jsonb_agg(e order by e ->> 'group_name', e ->> 'group_id')
      from jsonb_array_elements(linked) e), '[]'::jsonb);
end
$$;

revoke all on function
  public.add_member(uuid, uuid, text, text, text),
  public.set_member_email(uuid, uuid, uuid, text),
  public.claim_member_links()
  from public, anon, authenticated, service_role;
grant execute on function
  public.add_member(uuid, uuid, text, text, text),
  public.set_member_email(uuid, uuid, uuid, text),
  public.claim_member_links()
  to authenticated;

-- The snapshot and the list: members[].invite_pending (the generated
-- column; the reads run as the caller, who can't select email). Bodies
-- otherwise as 20261215200011_delete_account.sql.
CREATE OR REPLACE FUNCTION public.get_group_snapshot(p_group_id uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $$
  select jsonb_build_object(
    -- What this database's writes support, so a client gates on it even in
    -- a group with no rows to look at. Absent = false (an older database).
    'capabilities', jsonb_build_object(
      'ledger_edit', true,
      'split_types', jsonb_build_array('equal', 'exact', 'percentage', 'shares')),
    'group', jsonb_build_object(
      'id', g.id,
      'name', g.name,
      'description', g.description,
      'default_currency', g.default_currency,
      'created_at', g.created_at,
      'ledger_revision', g.ledger_revision::text),
    'members', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', m.id,
               'group_id', m.group_id,
               'user_id', m.user_id,
               'display_name', m.display_name,
               'avatar_color', m.avatar_color,
               'sort_order', m.sort_order,
               'removed_at', m.removed_at,
               'account_deleted', m.account_deleted_at is not null,
               'invite_pending', m.invite_pending)
             order by m.sort_order, m.id)
        from public.members m where m.group_id = g.id), '[]'::jsonb),
    'balances', coalesce((
      select jsonb_agg(jsonb_build_object(
               'group_id', b.group_id,
               'member_id', b.member_id,
               'paid_minor', b.paid_minor::text,
               'owed_minor', b.owed_minor::text,
               'settled_out_minor', b.settled_out_minor::text,
               'settled_in_minor', b.settled_in_minor::text,
               'net_minor', b.net_minor::text)
             order by m.sort_order, m.id)
        from public.group_balances b
        join public.members m on m.id = b.member_id
       where b.group_id = g.id), '[]'::jsonb),
    'expenses', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', e.id,
               'description', e.description,
               'payer_member_id', e.payer_member_id,
               'occurred_on', e.occurred_on,
               'created_at', e.created_at,
               'amount_minor', e.amount_minor::text,
               'currency', e.currency,
               'group_amount_minor', e.group_amount_minor::text,
               'fx_rate', e.fx_rate::text,
               'split_type', e.split_type,
               'recurring_badge', e.recurring_badge,
               'notes', e.notes,
               'version', e.version,
               'category', jsonb_build_object('name', c.name, 'icon', c.icon))
             order by e.occurred_on desc, e.created_at desc, e.id)
        from public.expenses e
        left join public.categories c on c.id = e.category_id
       where e.group_id = g.id), '[]'::jsonb),
    'splits', coalesce((
      select jsonb_agg(jsonb_build_object(
               'expense_id', s.expense_id,
               'member_id', s.member_id,
               'input_value', s.input_value::text,
               'share_minor', s.share_minor::text,
               'owed_minor', s.owed_minor::text)
             order by s.expense_id, m.sort_order, m.id)
        from public.expense_splits s
        join public.members m on m.group_id = s.group_id and m.id = s.member_id
       where s.group_id = g.id), '[]'::jsonb),
    'settlements', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', t.id,
               'from_member', t.from_member,
               'to_member', t.to_member,
               'occurred_on', t.occurred_on,
               'created_at', t.created_at,
               'amount_minor', t.amount_minor::text,
               'currency', t.currency,
               'group_amount_minor', t.group_amount_minor::text,
               'note', t.note)
             order by t.occurred_on desc, t.created_at desc, t.id)
        from public.settlements t where t.group_id = g.id), '[]'::jsonb)
  )
  from public.groups g
  where g.id = p_group_id
$$;

CREATE OR REPLACE FUNCTION public.get_group_list()
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $$
  select coalesce(jsonb_agg(
    jsonb_build_object(
      'group', jsonb_build_object(
        'id', g.id,
        'name', g.name,
        'description', g.description,
        'default_currency', g.default_currency,
        'created_at', g.created_at,
        'ledger_revision', g.ledger_revision::text),
      'members', coalesce((
        select jsonb_agg(jsonb_build_object(
                 'id', m.id,
                 'group_id', m.group_id,
                 'user_id', m.user_id,
                 'display_name', m.display_name,
                 'avatar_color', m.avatar_color,
                 'sort_order', m.sort_order,
                 'removed_at', m.removed_at,
                 'account_deleted', m.account_deleted_at is not null,
                 'invite_pending', m.invite_pending)
               order by m.sort_order, m.id)
          from public.members m where m.group_id = g.id), '[]'::jsonb),
      'balances', coalesce((
        select jsonb_agg(jsonb_build_object(
                 'group_id', b.group_id,
                 'member_id', b.member_id,
                 'paid_minor', b.paid_minor::text,
                 'owed_minor', b.owed_minor::text,
                 'settled_out_minor', b.settled_out_minor::text,
                 'settled_in_minor', b.settled_in_minor::text,
                 'net_minor', b.net_minor::text)
               order by m.sort_order, m.id)
          from public.group_balances b
          join public.members m on m.id = b.member_id
         where b.group_id = g.id), '[]'::jsonb))
    order by g.created_at desc, g.id), '[]'::jsonb)
  from public.groups g
$$;

notify pgrst, 'reload schema';
