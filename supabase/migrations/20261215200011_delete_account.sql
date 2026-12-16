-- #28: deleting an account (the DB half; the app then calls
-- auth.admin.deleteUser). Avi's decisions: owned groups pass to the
-- oldest active, linked, non-anonymous member (members.created_at, then
-- id), even past the 20-owned-groups limit (that gates creation only), or
-- are deleted when there is none, settled or not; the user's member rows
-- stay in history by name only (account_deleted_at), shown as "(deleted
-- account)". Guests can't delete an account: they sign out.
--
-- account_deletion_preview() says what would happen; delete_account_data()
-- does it and returns the same shape; a re-run finds nothing and returns
-- [] with no deletions. Both are SECURITY DEFINERs on auth.uid(): there is
-- no target to forge. delete_account_data(p_plan) also enforces (GPT on
-- #114) a sign-in under 10 minutes old, read from the JWT's amr
-- (REAUTH_REQUIRED), so calling it straight through PostgREST can't skip
-- the app's rule; and the plan the user confirmed: the preview's `plan`
-- hash must match the plan recomputed under the locks (PLAN_CHANGED), so a
-- promised transfer can't silently become a deletion.

alter table public.members add column account_deleted_at timestamptz;
-- members has column grants (every column but email): a new column needs
-- its own.
grant select (account_deleted_at) on public.members to authenticated;

-- The safety net, so the Auth delete succeeds even for rows the RPC never
-- saw (a race, or a user who never ran it). groups.owner_id stays RESTRICT
-- on purpose: a missed transfer makes the Auth delete fail loudly, and the
-- app runs the RPC again.
alter table public.expenses
  drop constraint expenses_created_by_fkey,
  add constraint expenses_created_by_fkey foreign key (created_by)
    references auth.users (id) on delete set null;
alter table public.settlements
  drop constraint settlements_created_by_fkey,
  add constraint settlements_created_by_fkey foreign key (created_by)
    references auth.users (id) on delete set null;
alter table public.members
  drop constraint members_user_id_fkey,
  add constraint members_user_id_fkey foreign key (user_id)
    references auth.users (id) on delete set null;
alter table public.ledger_receipts
  drop constraint ledger_receipts_created_by_fkey,
  add constraint ledger_receipts_created_by_fkey foreign key (created_by)
    references auth.users (id) on delete cascade;
alter table public.guest_seeds
  drop constraint guest_seeds_user_id_fkey,
  add constraint guest_seeds_user_id_fkey foreign key (user_id)
    references auth.users (id) on delete cascade;

-- What happens to each group `who` owns, ordered by name, id. Internal:
-- called by the two definers below, nobody else.
create function public.account_deletion_plan(who uuid)
returns table (
  group_id uuid,
  name text,
  successor_user uuid,
  successor_display_name text,
  unsettled boolean
)
language sql
stable
set search_path = ''
as $$
  select g.id, g.name, s.user_id, s.display_name,
         exists (select 1 from public.group_balances b
                  where b.group_id = g.id and b.net_minor <> 0)
    from public.groups g
    left join lateral (
      select m.user_id, m.display_name
        from public.members m
        join auth.users u on u.id = m.user_id
       where m.group_id = g.id and m.removed_at is null
         and m.user_id <> who and u.is_anonymous is false
       order by m.created_at, m.id
       limit 1
    ) s on true
   where g.owner_id = who
   order by g.name, g.id
$$;
revoke all on function public.account_deletion_plan(uuid)
  from public, anon, authenticated, service_role;

-- NOT_AUTHENTICATED / ANONYMOUS_USER (both 42501), read from auth.users,
-- not the JWT. False when the user is already gone (nothing to do).
create function public.account_deletion_caller(who uuid)
returns boolean
language plpgsql
stable
set search_path = ''
as $$
declare
  anonymous boolean;
begin
  if who is null then
    raise exception 'NOT_AUTHENTICATED' using errcode = '42501';
  end if;
  select u.is_anonymous into anonymous from auth.users u where u.id = who;
  if not found then
    return false;
  end if;
  if anonymous is not false then
    raise exception 'ANONYMOUS_USER' using errcode = '42501';
  end if;
  return true;
end
$$;
revoke all on function public.account_deletion_caller(uuid)
  from public, anon, authenticated, service_role;

-- Deletion started (#19's claim, W18): set by delete_account_data in the
-- same transaction as the anonymisation, gone by cascade with the Auth
-- user. While it exists, email linking must not link the dying account.
-- Internal: RLS on, no policy, no grant (like guest_seeds).
create table public.account_deletions (
  user_id uuid primary key references auth.users (id) on delete cascade,
  started_at timestamptz not null default now()
);
alter table public.account_deletions enable row level security;
revoke all on public.account_deletions
  from public, anon, authenticated, service_role;

-- True when the caller's latest sign-in (the newest amr timestamp in the
-- JWT; Supabase keeps it through refreshes) is under 600 s old, with 60 s
-- of clock skew. Anything missing or malformed is false: fail closed.
-- Only sign-in methods count (GPT round 2): password, otp (signup
-- confirmation, magic and recovery links, checked live), oauth (Google),
-- and recovery on purpose (the same proof as otp). Not `anonymous`: a
-- converted guest keeps its guest-start entry. The app's SIGN_IN_METHODS
-- (lib/account/deletion.ts, #115) is the same list.
create function public.account_deletion_fresh()
returns boolean
language sql
stable
set search_path = ''
as $$
  select coalesce((
    select max((e ->> 'timestamp')::numeric)
      from jsonb_array_elements(
             case when jsonb_typeof(auth.jwt() -> 'amr') = 'array'
                  then auth.jwt() -> 'amr' else '[]'::jsonb end) e
     where jsonb_typeof(e) = 'object'
       and jsonb_typeof(e -> 'timestamp') = 'number'
       and e ->> 'method' in ('password', 'otp', 'oauth', 'recovery')
  ) between extract(epoch from now()) - 600
        and extract(epoch from now()) + 60, false)
$$;
revoke all on function public.account_deletion_fresh()
  from public, anon, authenticated, service_role;

-- The plan, read ONCE per call (GPT round 2): the preview and
-- delete_account_data each take this snapshot and derive the hash, the
-- answer and (delete) the writes from it, so a successor that changes
-- mid-call (a guest converting through Auth isn't held by our locks) can't
-- make the executed plan differ from the checked one. plpgsql, so it is
-- never inlined and its calls are countable (the test does).
create function public.account_deletion_plan_rows(who uuid)
returns jsonb
language plpgsql
stable
set search_path = ''
as $$
begin
  return coalesce((
    select jsonb_agg(jsonb_build_object(
             'group_id', p.group_id,
             'name', p.name,
             'successor_user', p.successor_user,
             'successor_display_name', p.successor_display_name,
             'unsettled', p.unsettled)
           order by p.name, p.group_id)
      from public.account_deletion_plan(who) p), '[]'::jsonb);
end
$$;
revoke all on function public.account_deletion_plan_rows(uuid)
  from public, anon, authenticated, service_role;

-- The plan as the user confirms it: per owned group, in id order, the
-- successor's user id, or "delete" plus whether it's unsettled (consent
-- to deleting a settled group isn't consent to deleting debts). Names and
-- a transfer's balances are left out: they change without changing what
-- happens. sha256 hex, of a plan_rows snapshot.
create function public.account_deletion_plan_hash(plan jsonb)
returns text
language sql
immutable
set search_path = ''
as $$
  select encode(pg_catalog.sha256(convert_to(coalesce(string_agg(
           (r ->> 'group_id') || '>' || coalesce(r ->> 'successor_user',
             'delete:' || (r ->> 'unsettled')),
           ',' order by r ->> 'group_id'), ''), 'UTF8')), 'hex')
    from jsonb_array_elements(plan) r
$$;
revoke all on function public.account_deletion_plan_hash(jsonb)
  from public, anon, authenticated, service_role;

-- What the user sees (and gets back): a plan_rows snapshot without the
-- successor's user id.
create function public.account_deletion_outcomes(plan jsonb)
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
           'group_id', r -> 'group_id',
           'name', r -> 'name',
           'outcome', case when jsonb_typeof(r -> 'successor_user') = 'null'
                           then 'delete' else 'transfer' end,
           'successor_display_name', r -> 'successor_display_name',
           'unsettled', r -> 'unsettled')
         order by n), '[]'::jsonb)
    from jsonb_array_elements(plan) with ordinality t(r, n)
$$;
revoke all on function public.account_deletion_outcomes(jsonb)
  from public, anon, authenticated, service_role;

create function public.account_deletion_preview()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  uid uuid := auth.uid();
  rows jsonb;
begin
  if not public.account_deletion_caller(uid) then
    return jsonb_build_object('plan', null, 'groups', '[]'::jsonb);
  end if;
  -- One snapshot: `plan` (sent back with the user's confirmation) and
  -- `groups` describe the same plan.
  rows := public.account_deletion_plan_rows(uid);
  return jsonb_build_object(
    'plan', public.account_deletion_plan_hash(rows),
    'groups', public.account_deletion_outcomes(rows));
end
$$;

create function public.delete_account_data(p_plan text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  uid uuid := auth.uid();
  affected uuid[];
  gid uuid;
  rows jsonb;
  plan record;
begin
  if not public.account_deletion_caller(uid) then
    return '[]'::jsonb;
  end if;
  if not public.account_deletion_fresh() then
    raise exception 'REAUTH_REQUIRED' using errcode = '42501';
  end if;

  -- Locks: the owned-groups lock first (as create_group and seed_guest
  -- take it), then every affected group's ledger lock, owned and
  -- member-of, in one global id order. Every other writer holds at most
  -- one group lock, so this can't deadlock with them.
  perform public.lock_owned_groups(uid);
  select array_agg(x order by x) into affected
    from (select g.id from public.groups g where g.owner_id = uid
          union
          select m.group_id from public.members m where m.user_id = uid) t(x);
  foreach gid in array coalesce(affected, '{}') loop
    perform public.lock_group_ledger(gid);
  end loop;

  -- Deletion has started (#19's claim checks this under the same lock).
  -- Also on a re-run, so a retry keeps linking blocked.
  insert into public.account_deletions (user_id) values (uid)
  on conflict (user_id) do update set started_at = now();

  -- The plan, read once after the locks: checked against the confirmed
  -- hash, executed, and returned, all from this one snapshot. The check
  -- is skipped when nothing is left to do (a retry after the data step
  -- already ran): no plan to change, and no new confirmation needed.
  rows := public.account_deletion_plan_rows(uid);
  if affected is not null
     and p_plan is distinct from public.account_deletion_plan_hash(rows) then
    raise exception 'PLAN_CHANGED' using errcode = '22023';
  end if;

  for plan in select * from jsonb_to_recordset(rows)
                as r(group_id uuid, successor_user uuid) loop
    if plan.successor_user is null then
      -- As delete_group: children first (a bare cascade can check the
      -- member foreign keys before the splits' own cascade has run).
      delete from public.expense_splits s where s.group_id = plan.group_id;
      delete from public.expenses e where e.group_id = plan.group_id;
      delete from public.settlements t where t.group_id = plan.group_id;
      delete from public.groups g where g.id = plan.group_id;
    else
      update public.groups g set owner_id = plan.successor_user
       where g.id = plan.group_id;
    end if;
  end loop;

  -- Name-only history in every group, removed memberships included.
  update public.members m
     set user_id = null, email = null, account_deleted_at = now()
   where m.user_id = uid;
  update public.expenses e set created_by = null where e.created_by = uid;
  update public.settlements t set created_by = null where t.created_by = uid;
  delete from public.ledger_receipts r where r.created_by = uid;
  delete from public.guest_seeds s where s.user_id = uid;

  -- One revision bump per surviving affected group.
  for gid in select g.id from public.groups g
              where g.id = any (affected) order by g.id loop
    perform public.bump_revision(gid);
  end loop;
  return public.account_deletion_outcomes(rows);
end
$$;

revoke all on function public.account_deletion_preview(),
  public.delete_account_data(text)
  from public, anon, authenticated, service_role;
grant execute on function public.account_deletion_preview(),
  public.delete_account_data(text)
  to authenticated;

-- The snapshot: members[].account_deleted, for "(deleted account)".
-- Body otherwise unchanged.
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
               'account_deleted', m.account_deleted_at is not null)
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

-- The group list carries the same member objects as the snapshot.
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
                 'account_deleted', m.account_deleted_at is not null)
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
