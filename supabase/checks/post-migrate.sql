-- Post-migrate checks: what the migrations must have left in place.
--
-- Run by scripts/post-migrate-check.sh right after every migration:
-- scripts/db-push.sh after each hosted push (staging, then production; a
-- miss fails the job before the next stage), scripts/dry-run-migrate.sh
-- in the release dry run, and the DB tests (test/db/post-migrate.test.ts)
-- against the local stack.
--
-- Read-only: one read-only transaction, rolled back. Any miss RAISEs,
-- psql stops (ON_ERROR_STOP) and the caller fails.
--
-- Extending: a later migration that adds objects appends its own DO block
-- below the last one, before the final OK line. Check existence, owner,
-- attributes and privileges, plus one cheap behavioural smoke case.
--
-- Allow-list policy for the public schema (#7): the ledger block lists
-- every policy and trigger it expects, word for word, and every function
-- in public and seed is checked for owner, pinned search_path, definer
-- flag and EXECUTE grants against named lists. Anything not listed fails
-- the check. A later migration that adds a policy, trigger or function
-- there extends those lists in the same PR (and its own DO block covers
-- the rest).
begin read only;
-- A hung check fails instead of holding the release job.
set local statement_timeout = '30s';

-- #6: schema money (allocate, convert and helpers; #12's cross_rate, and
-- its write helpers: convert_exact, fx_rate_status, max_original,
-- parse_manual_rate).
-- Owner: the role that ran the migrations, i.e. the role running this
-- check through the same connection (current_user). Locally that is
-- postgres; on hosted it is the role behind the pooler's postgres.<ref>
-- login, expected to be postgres too. The NOTICE prints it either way.
do $$
declare
  fns constant text[] := array[
    'allocate', 'check_range', 'convert', 'convert_exact', 'cross_rate',
    'fx_rate_status', 'max_original', 'minor_units', 'parse_manual_rate',
    'require_integer', 'round_half_even'
  ];
  found text[];
  bad text;
  role_name text;
  amounts text;
begin
  select array_agg(p.proname::text order by p.proname) into found
    from pg_catalog.pg_proc p
   where p.pronamespace = 'money'::regnamespace;
  if found is distinct from fns then
    raise exception 'money: functions are %, expected %', found, fns;
  end if;

  select string_agg(p.proname, ', ') into bad
    from pg_catalog.pg_proc p
   where p.pronamespace = 'money'::regnamespace
     and (p.provolatile <> 'i' or p.prosecdef
          or p.proconfig is distinct from array['search_path=""']);
  if bad is not null then
    raise exception 'money: not immutable / invoker / search_path pinned: %', bad;
  end if;

  select string_agg(o.what, ', ') into bad
    from (select 'schema' as what, n.nspowner as owner
            from pg_catalog.pg_namespace n where n.nspname = 'money'
          union all
          select 'type', t.typowner from pg_catalog.pg_type t
           where t.oid = 'money.allocation_part'::regtype
          union all
          select p.proname, p.proowner from pg_catalog.pg_proc p
           where p.pronamespace = 'money'::regnamespace) o
   where o.owner is distinct from (select r.oid from pg_catalog.pg_roles r
                      where r.rolname = current_user);
  if bad is not null then
    raise exception 'money: not owned by %: %', current_user, bad;
  end if;

  foreach role_name in array array['public', 'anon', 'authenticated', 'service_role'] loop
    if has_schema_privilege(role_name, 'money', 'usage')
       or has_schema_privilege(role_name, 'money', 'create')
       or has_type_privilege(role_name, 'money.allocation_part', 'usage')
       or exists (select 1 from pg_catalog.pg_proc p
                   where p.pronamespace = 'money'::regnamespace
                     and has_function_privilege(role_name, p.oid, 'execute')) then
      raise exception 'money: % has a privilege it must not have', role_name;
    end if;
  end loop;

  -- Smoke: half-even both ways, and the payer tie-break.
  -- IS DISTINCT FROM, not <>: a NULL result must fail too.
  if money.convert(250, 1, 1, 'USD', 'JPY') is distinct from 2
     or money.convert(-350, 1, 1, 'USD', 'JPY') is distinct from -4 then
    raise exception 'money: convert is not rounding half-even';
  end if;
  select string_agg(a.amount_minor::text, ',' order by a.id) into amounts
    from money.allocate(
      100,
      array[
        row('00000000-0000-4000-8000-000000000001', 1, 0),
        row('00000000-0000-4000-8000-000000000002', 1, 0),
        row('00000000-0000-4000-8000-000000000003', 1, 0)
      ]::money.allocation_part[],
      '00000000-0000-4000-8000-000000000003') a;
  if amounts is distinct from '33,33,34' then
    raise exception 'money: allocate gave %, expected 33,33,34', amounts;
  end if;

  raise notice 'money: 11 functions, owner %, owner-only, smoke OK', current_user;
end
$$;

-- #7: ledger tables, RLS, the balance view and the guest seed.
-- Definitions are compared as Postgres prints them with an empty
-- search_path (every name schema-qualified), so a policy loosened to
-- USING (true), a trigger moved or narrowed, fails here.
do $$
declare
  tables constant text[] := array[
    'account_deletions', 'actor_receipts', 'categories', 'currency_rebases',
    'expense_splits',
    'expenses', 'fx_refresh_state', 'fx_snapshot_quarantine',
    'fx_snapshot_rates', 'fx_snapshots',
    'groups', 'guest_seeds', 'ledger_receipts', 'members', 'profiles',
    'settlements'
  ];
  readable constant text[] := array[
    'categories', 'currency_rebases', 'expense_splits', 'expenses',
    'fx_snapshot_rates',
    'fx_snapshots', 'groups', 'profiles', 'settlements'
  ];
  policies constant text[] := array[
    'categories|categories_select|r|{authenticated}|t|((group_id IS NULL) OR public.is_group_member(group_id))',
    'currency_rebases|currency_rebases_select|r|{authenticated}|t|public.is_group_member(group_id)',
    'expense_splits|expense_splits_select|r|{authenticated}|t|public.is_group_member(group_id)',
    'expenses|expenses_select|r|{authenticated}|t|public.is_group_member(group_id)',
    'fx_snapshot_rates|fx_snapshot_rates_select|r|{authenticated}|t|true',
    'fx_snapshots|fx_snapshots_select|r|{authenticated}|t|true',
    'groups|groups_select|r|{authenticated}|t|public.is_group_member(id)',
    'members|members_select|r|{authenticated}|t|public.is_group_member(group_id)',
    'profiles|profiles_select|r|{authenticated}|t|(user_id = ( SELECT auth.uid() AS uid))',
    'settlements|settlements_select|r|{authenticated}|t|public.is_group_member(group_id)'
  ];
  triggers constant text[] := array[
    'CREATE CONSTRAINT TRIGGER expense_splits_sum AFTER INSERT OR DELETE OR UPDATE ON public.expense_splits DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.check_expense_split_sums()',
    'CREATE CONSTRAINT TRIGGER expenses_split_sum AFTER INSERT OR UPDATE OF amount_minor, group_amount_minor ON public.expenses DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.check_expense_split_sums()',
    'CREATE TRIGGER categories_identity BEFORE UPDATE ON public.categories FOR EACH ROW EXECUTE FUNCTION public.forbid_identity_change(''id'', ''group_id'')',
    'CREATE TRIGGER categories_reassign BEFORE DELETE ON public.categories FOR EACH ROW EXECUTE FUNCTION public.reassign_deleted_category()',
    'CREATE TRIGGER currency_rebases_identity BEFORE UPDATE ON public.currency_rebases FOR EACH ROW EXECUTE FUNCTION public.forbid_identity_change(''id'', ''group_id'')',
    'CREATE TRIGGER expense_splits_identity BEFORE UPDATE ON public.expense_splits FOR EACH ROW EXECUTE FUNCTION public.forbid_identity_change(''expense_id'', ''group_id'', ''member_id'')',
    'CREATE TRIGGER expenses_category_in_group BEFORE INSERT OR UPDATE OF category_id, group_id ON public.expenses FOR EACH ROW EXECUTE FUNCTION public.expenses_category_in_group()',
    'CREATE TRIGGER expenses_identity BEFORE UPDATE ON public.expenses FOR EACH ROW EXECUTE FUNCTION public.forbid_identity_change(''id'', ''group_id'')',
    'CREATE TRIGGER members_identity BEFORE UPDATE ON public.members FOR EACH ROW EXECUTE FUNCTION public.forbid_identity_change(''id'', ''group_id'')',
    'CREATE TRIGGER profiles_touch BEFORE UPDATE ON public.profiles FOR EACH ROW EXECUTE FUNCTION public.touch_updated_at()',
    'CREATE TRIGGER settlements_identity BEFORE UPDATE ON public.settlements FOR EACH ROW EXECUTE FUNCTION public.forbid_identity_change(''id'', ''group_id'')'
  ];
  me oid := (select r.oid from pg_catalog.pg_roles r where r.rolname = current_user);
  found text[];
  t text;
  role_name text;
  priv text;
  bad text;
  n integer;
begin
  -- Fully qualified output from pg_get_expr / pg_get_triggerdef. Local to
  -- this read-only transaction; later blocks qualify their names anyway.
  perform pg_catalog.set_config('search_path', '', true);

  -- Tables: present, owned by the migrating role, RLS on.
  select string_agg(x.t, ', ') into bad
    from unnest(tables) x(t)
    left join pg_catalog.pg_class c
      on c.relnamespace = 'public'::regnamespace and c.relname = x.t
         and c.relkind = 'r'
   where c.oid is null or not c.relrowsecurity or c.relowner <> me;
  if bad is not null then
    raise exception 'ledger: missing, not owned by %, or RLS off: %',
      current_user, bad;
  end if;

  -- Policies: exactly the expected ones (table, name, SELECT, role,
  -- permissive, predicate); none on guest_seeds, ledger_receipts or
  -- actor_receipts.
  select array_agg(format('%s|%s|%s|%s|%s|%s', c.relname, p.polname, p.polcmd,
                          (select array_agg(r::regrole::text order by r)
                             from unnest(p.polroles) r),
                          case when p.polpermissive then 't' else 'f' end,
                          pg_catalog.pg_get_expr(p.polqual, p.polrelid))
                   order by c.relname, p.polname)
    into found
    from pg_catalog.pg_policy p
    join pg_catalog.pg_class c on c.oid = p.polrelid
   where c.relnamespace = 'public'::regnamespace and c.relname = any (tables);
  if found is distinct from policies then
    raise exception 'ledger: unexpected policies: %', found;
  end if;

  -- Grants: no API role writes anything, at table or column level; anon
  -- (and public, service_role) read nothing; authenticated reads the
  -- readable tables, the view and members minus email.
  foreach role_name in array array['public', 'anon', 'authenticated', 'service_role'] loop
    foreach t in array tables || 'group_balances'::text loop
      foreach priv in array array['INSERT', 'UPDATE', 'DELETE', 'TRUNCATE',
                                  'REFERENCES', 'TRIGGER'] loop
        if has_table_privilege(role_name, format('public.%I', t), priv) then
          raise exception 'ledger: % has % on %', role_name, priv, t;
        end if;
      end loop;
      foreach priv in array array['INSERT', 'UPDATE', 'REFERENCES'] loop
        if has_any_column_privilege(role_name, format('public.%I', t), priv) then
          raise exception 'ledger: % has column-level % on %', role_name, priv, t;
        end if;
      end loop;
      if role_name <> 'authenticated'
         and has_any_column_privilege(role_name, format('public.%I', t), 'SELECT') then
        raise exception 'ledger: % can read %', role_name, t;
      end if;
    end loop;
  end loop;
  foreach t in array readable || 'group_balances'::text loop
    if not has_table_privilege('authenticated', format('public.%I', t), 'SELECT') then
      raise exception 'ledger: authenticated cannot read %', t;
    end if;
  end loop;
  -- members: every column but email is readable, and every column is
  -- classified, so a new one needs a decision here. All of them are checked
  -- before the smoke below reads members as authenticated (#119: with any
  -- of them revoked, that smoke crashes Postgres 17.12 instead of failing).
  select string_agg(a.attname, ', ' order by a.attname) into bad
    from pg_catalog.pg_attribute a
   where a.attrelid = 'public.members'::regclass and a.attnum > 0
     and not a.attisdropped
     and (a.attname <> all (array['account_deleted_at', 'avatar_color',
            'created_at', 'display_name', 'email', 'group_id', 'id',
            'invite_pending', 'removed_at', 'sort_order', 'user_id'])
          or has_column_privilege('authenticated', 'public.members',
               a.attname::text, 'SELECT') is distinct from (a.attname <> 'email'));
  if bad is not null then
    raise exception 'ledger: members column grants are wrong: %', bad;
  end if;
  if has_any_column_privilege('authenticated', 'public.guest_seeds', 'SELECT')
     or has_any_column_privilege('authenticated', 'public.ledger_receipts', 'SELECT')
     or has_any_column_privilege('authenticated', 'public.actor_receipts', 'SELECT')
     or has_any_column_privilege('authenticated', 'public.account_deletions', 'SELECT') then
    raise exception 'ledger: guest_seeds/ledger_receipts/actor_receipts/account_deletions column grants are wrong';
  end if;
  -- #12: the refresher's state is read through its definers only.
  if has_any_column_privilege('authenticated', 'public.fx_refresh_state', 'SELECT') then
    raise exception 'ledger: authenticated can read fx_refresh_state';
  end if;
  if has_any_column_privilege('authenticated', 'public.fx_snapshot_quarantine', 'SELECT') then
    raise exception 'ledger: authenticated can read fx_snapshot_quarantine';
  end if;

  -- The view runs as the caller, so the tables' RLS applies.
  if not exists (select 1 from pg_catalog.pg_class c
                  where c.oid = 'public.group_balances'::regclass
                    and c.relkind = 'v' and c.relowner = me
                    and 'security_invoker=true' = any (c.reloptions)) then
    raise exception 'ledger: group_balances is not a security_invoker view owned by %',
      current_user;
  end if;

  -- Triggers: exactly these, attached where they belong, enabled.
  select array_agg(pg_catalog.pg_get_triggerdef(g.oid)
                   order by pg_catalog.pg_get_triggerdef(g.oid))
    into found
    from pg_catalog.pg_trigger g
    join pg_catalog.pg_class c on c.oid = g.tgrelid
   where c.relnamespace = 'public'::regnamespace and not g.tgisinternal;
  if found is distinct from (select array_agg(x order by x) from unnest(triggers) x) then
    raise exception 'ledger: triggers differ: %', found;
  end if;
  select string_agg(g.tgname, ', ') into bad
    from pg_catalog.pg_trigger g
    join pg_catalog.pg_class c on c.oid = g.tgrelid
   where c.relnamespace = 'public'::regnamespace and not g.tgisinternal
     and g.tgenabled <> 'O';
  if bad is not null then
    raise exception 'ledger: triggers not enabled: %', bad;
  end if;

  -- Functions: owned by the migrating role, search_path pinned. The
  -- definers (is_group_member, seed_guest, save_expense,
  -- record_settlement, #16's create/update/delete_group and
  -- add/restore/rename/remove_member, #12's fx_pair), ledger_amount
  -- (the view calls it as the caller), get_group_snapshot and
  -- get_group_list (invokers):
  -- EXECUTE for authenticated only. Trigger, seed and lock internals
  -- (lock_group_ledger, lock_owned_groups, #12's fx_hold_lease) and #16's
  -- helpers: nobody. The one service_role carve-out (docs/fx.md §4): the
  -- three refresher definers, EXECUTE for service_role only.
  select string_agg(p.oid::regprocedure::text, ', ') into bad
    from pg_catalog.pg_proc p
   where p.pronamespace in ('public'::regnamespace, 'seed'::regnamespace)
     and (p.proowner <> me
          or p.proconfig is distinct from array['search_path=""']);
  if bad is not null then
    raise exception 'ledger: function not owned by % or search_path not pinned: %',
      current_user, bad;
  end if;
  select string_agg(p.oid::regprocedure::text, ', ') into bad
    from pg_catalog.pg_proc p
   where p.pronamespace in ('public'::regnamespace, 'seed'::regnamespace)
     and (p.prosecdef is distinct from (p.oid in (
            'public.is_group_member(uuid)'::regprocedure,
            'public.seed_guest()'::regprocedure,
            'public.save_expense(uuid, uuid, text, text, uuid, uuid[], date, uuid, text, text, text, text[], text)'::regprocedure,
            'public.record_settlement(uuid, uuid, uuid, uuid, text, text, date, text, text)'::regprocedure,
            'public.create_group(uuid, text, text, text, text, text)'::regprocedure,
            'public.update_group(uuid, uuid, text, text, text)'::regprocedure,
            'public.delete_group(uuid, uuid, text)'::regprocedure,
            'public.add_member(uuid, uuid, text, text, text)'::regprocedure,
            'public.set_member_email(uuid, uuid, uuid, text)'::regprocedure,
            'public.claim_member_links()'::regprocedure,
            'public.restore_member(uuid, uuid, uuid)'::regprocedure,
            'public.rename_member(uuid, uuid, uuid, text)'::regprocedure,
            'public.remove_member(uuid, uuid, uuid)'::regprocedure,
            'public.leave_group(uuid, uuid, text)'::regprocedure,
            'public.create_category(uuid, uuid, text, text)'::regprocedure,
            'public.delete_category(uuid, uuid, uuid, text)'::regprocedure,
            'public.update_expense(uuid, uuid, integer, uuid, text, text, uuid, uuid[], date, uuid, text, text, text, text[], text, integer)'::regprocedure,
            'public.delete_expense(uuid, uuid, integer, uuid)'::regprocedure,
            'public.delete_settlement(uuid, uuid, uuid)'::regprocedure,
            'public.set_preferences(text, text, text)'::regprocedure,
            'public.account_deletion_preview()'::regprocedure,
            'public.delete_account_data(text)'::regprocedure,
            'public.fx_pair(text, text)'::regprocedure,
            'public.preview_currency_rebase(uuid, text, text)'::regprocedure,
            'public.rebase_group_currency(uuid, uuid, text, text, bigint, text)'::regprocedure,
            'public.fx_claim_refresh(integer)'::regprocedure,
            'public.fx_apply_snapshot(uuid, timestamp with time zone, timestamp with time zone, jsonb)'::regprocedure,
            'public.fx_record_failure(uuid, text)'::regprocedure))
          or has_function_privilege('authenticated', p.oid, 'execute')
             is distinct from (p.oid in (
               'public.is_group_member(uuid)'::regprocedure,
               'public.seed_guest()'::regprocedure,
               'public.ledger_amount(numeric)'::regprocedure,
               'public.save_expense(uuid, uuid, text, text, uuid, uuid[], date, uuid, text, text, text, text[], text)'::regprocedure,
               'public.record_settlement(uuid, uuid, uuid, uuid, text, text, date, text, text)'::regprocedure,
               'public.create_group(uuid, text, text, text, text, text)'::regprocedure,
               'public.update_group(uuid, uuid, text, text, text)'::regprocedure,
               'public.delete_group(uuid, uuid, text)'::regprocedure,
               'public.add_member(uuid, uuid, text, text, text)'::regprocedure,
               'public.set_member_email(uuid, uuid, uuid, text)'::regprocedure,
               'public.claim_member_links()'::regprocedure,
               'public.restore_member(uuid, uuid, uuid)'::regprocedure,
               'public.rename_member(uuid, uuid, uuid, text)'::regprocedure,
               'public.remove_member(uuid, uuid, uuid)'::regprocedure,
               'public.leave_group(uuid, uuid, text)'::regprocedure,
               'public.create_category(uuid, uuid, text, text)'::regprocedure,
               'public.delete_category(uuid, uuid, uuid, text)'::regprocedure,
               'public.update_expense(uuid, uuid, integer, uuid, text, text, uuid, uuid[], date, uuid, text, text, text, text[], text, integer)'::regprocedure,
               'public.delete_expense(uuid, uuid, integer, uuid)'::regprocedure,
               'public.delete_settlement(uuid, uuid, uuid)'::regprocedure,
               'public.set_preferences(text, text, text)'::regprocedure,
               'public.account_deletion_preview()'::regprocedure,
               'public.delete_account_data(text)'::regprocedure,
               'public.fx_pair(text, text)'::regprocedure,
               'public.preview_currency_rebase(uuid, text, text)'::regprocedure,
               'public.rebase_group_currency(uuid, uuid, text, text, bigint, text)'::regprocedure,
               'public.ledger_round_half_even(numeric, numeric)'::regprocedure,
               'public.ledger_compose(numeric, numeric, integer, numeric, integer, integer, integer)'::regprocedure,
               'public.ledger_effective_rows(uuid, text, numeric, integer, integer)'::regprocedure,
               'public.get_group_snapshot(uuid)'::regprocedure,
               'public.get_group_list()'::regprocedure))
          or has_function_privilege('anon', p.oid, 'execute')
          or has_function_privilege('public', p.oid, 'execute')
          or has_function_privilege('service_role', p.oid, 'execute')
             is distinct from (p.oid in (
               'public.fx_claim_refresh(integer)'::regprocedure,
               'public.fx_apply_snapshot(uuid, timestamp with time zone, timestamp with time zone, jsonb)'::regprocedure,
               'public.fx_record_failure(uuid, text)'::regprocedure)));
  if bad is not null then
    raise exception 'ledger: function definer/EXECUTE wrong: %', bad;
  end if;

  -- The seed schema and its data: owned by the migrating role, sealed.
  if (select n.nspowner from pg_catalog.pg_namespace n where n.nspname = 'seed') <> me
     or (select c.relowner from pg_catalog.pg_class c
          where c.oid = 'seed.sample_data'::regclass) <> me then
    raise exception 'ledger: seed schema or sample_data not owned by %', current_user;
  end if;
  foreach role_name in array array['public', 'anon', 'authenticated', 'service_role'] loop
    if has_schema_privilege(role_name, 'seed', 'usage')
       or has_schema_privilege(role_name, 'seed', 'create')
       or has_any_column_privilege(role_name, 'seed.sample_data', 'SELECT')
       or has_any_column_privilege(role_name, 'seed.sample_data', 'INSERT')
       or has_any_column_privilege(role_name, 'seed.sample_data', 'UPDATE')
       or has_table_privilege(role_name, 'seed.sample_data', 'DELETE') then
      raise exception 'ledger: % can reach the seed schema or its data', role_name;
    end if;
  end loop;

  -- seed_guest reads auth.users FOR SHARE, which needs UPDATE there.
  if not has_table_privilege(current_user, 'auth.users', 'UPDATE') then
    raise exception 'ledger: % cannot lock auth.users rows', current_user;
  end if;

  -- Smoke: the seed data and categories are there, and the whole ledger
  -- nets to zero per group.
  select jsonb_array_length(d.data->'groups') into n
    from seed.sample_data d where d.id = 1;
  if n is distinct from 5 then
    raise exception 'ledger: seed data has % groups, expected 5', n;
  end if;
  select count(*) into n from public.categories where group_id is null;
  if n <> 9 then
    raise exception 'ledger: % predefined categories, expected 9', n;
  end if;
  -- delete_category moves expenses to it (select ... into strict).
  select count(*) into n from public.categories
   where group_id is null and name = 'Other';
  if n <> 1 then
    raise exception 'ledger: % predefined Other, expected exactly one predefined Other', n;
  end if;
  select string_agg(b.group_id::text, ', ') into bad
    from (select group_id from public.group_balances
           group by group_id having sum(net_minor) <> 0) b;
  if bad is not null then
    raise exception 'ledger: groups not netting to zero: %', bad;
  end if;

  raise notice 'ledger: 16 tables, 10 policies, 11 triggers, view, seed locked down, smoke OK';
end
$$;

-- #8: the ledger write contract (lock_group_ledger, ledger_receipts),
-- save_expense, get_group_snapshot and get_group_list; #9's
-- record_settlement. The ledger block
-- above already
-- covers owner, search_path, definer flags, EXECUTE grants and the
-- receipts table's RLS and grants; this adds what is specific to them.
-- Their behaviour as a stranger is in the smoke below.
do $$
declare
  save constant regprocedure :=
    'public.save_expense(uuid, uuid, text, text, uuid, uuid[], date, uuid, text, text, text, text[], text)';
  snap constant regprocedure := 'public.get_group_snapshot(uuid)';
  list constant regprocedure := 'public.get_group_list()';
  lock_fn constant regprocedure := 'public.lock_group_ledger(uuid)';
  settle constant regprocedure :=
    'public.record_settlement(uuid, uuid, uuid, uuid, text, text, date, text, text)';
  n integer;
begin
  -- Exactly one save_expense and one get_group_snapshot: a replacement
  -- signature (#10, #12) must drop the old overload.
  select count(*) into n from pg_catalog.pg_proc p
   where p.pronamespace = 'public'::regnamespace
     and p.proname in ('save_expense', 'get_group_snapshot', 'get_group_list',
                       'lock_group_ledger', 'record_settlement');
  if n <> 5 then
    raise exception 'ledger writes: % save_expense/get_group_snapshot/get_group_list/lock_group_ledger/record_settlement overloads, expected 5', n;
  end if;
  if (select p.provolatile from pg_catalog.pg_proc p where p.oid = save) <> 'v'
     or (select p.provolatile from pg_catalog.pg_proc p where p.oid = settle) <> 'v'
     or (select p.provolatile from pg_catalog.pg_proc p where p.oid = snap) <> 's'
     or (select p.prosecdef from pg_catalog.pg_proc p where p.oid = snap)
     or (select p.provolatile from pg_catalog.pg_proc p where p.oid = list) <> 's'
     or (select p.prosecdef from pg_catalog.pg_proc p where p.oid = list)
     or (select p.provolatile from pg_catalog.pg_proc p where p.oid = lock_fn) <> 'v'
     or (select p.prosecdef from pg_catalog.pg_proc p where p.oid = lock_fn) then
    raise exception 'ledger writes: volatility or security mode changed';
  end if;
  -- The idempotency key: one receipt per (group, request).
  if not exists (
    select 1 from pg_catalog.pg_constraint c
     where c.conrelid = 'public.ledger_receipts'::regclass and c.contype = 'p'
       and pg_catalog.pg_get_constraintdef(c.oid) = 'PRIMARY KEY (group_id, request_id)'
  ) then
    raise exception 'ledger writes: ledger_receipts primary key changed';
  end if;
  raise notice 'ledger writes: save_expense, record_settlement, snapshot and list reads, lock, receipts OK';
end
$$;

-- #16: group and member writes. Owner, search_path, definer flags and
-- EXECUTE grants are in the ledger block above; this adds one overload
-- each, volatility, the actor_receipts key, and seed_guest on the
-- owned-groups lock (so the 20-group limit covers seeding).
do $$
declare
  writes constant text[] := array[
    'add_member', 'create_group', 'delete_group', 'lock_owned_groups',
    'remove_member', 'rename_member', 'restore_member', 'update_group'
  ];
  n integer;
  bad text;
begin
  select count(*) into n from pg_catalog.pg_proc p
   where p.pronamespace = 'public'::regnamespace and p.proname = any (writes);
  if n <> cardinality(writes) then
    raise exception 'group writes: % overloads of %, expected %', n, writes,
      cardinality(writes);
  end if;
  select string_agg(p.proname, ', ') into bad
    from pg_catalog.pg_proc p
   where p.pronamespace = 'public'::regnamespace and p.proname = any (writes)
     and (p.provolatile <> 'v'
          or p.prosecdef is distinct from (p.proname <> 'lock_owned_groups'));
  if bad is not null then
    raise exception 'group writes: volatility or security mode changed: %', bad;
  end if;
  if not exists (
    select 1 from pg_catalog.pg_constraint c
     where c.conrelid = 'public.actor_receipts'::regclass and c.contype = 'p'
       and pg_catalog.pg_get_constraintdef(c.oid) = 'PRIMARY KEY (actor, request_id)'
  ) then
    raise exception 'group writes: actor_receipts primary key changed';
  end if;
  -- Not cascading from groups: a create/delete receipt outlives its group.
  if exists (
    select 1 from pg_catalog.pg_constraint c
     where c.conrelid = 'public.actor_receipts'::regclass and c.contype = 'f'
       and c.confrelid = 'public.groups'::regclass
  ) then
    raise exception 'group writes: actor_receipts references groups';
  end if;
  if pg_catalog.pg_get_functiondef('public.seed_guest()'::regprocedure)
     not like '%public.lock_owned_groups(uid)%' then
    raise exception 'group writes: seed_guest is not on the owned-groups lock';
  end if;
  raise notice 'group writes: 7 RPCs, owned-groups lock, actor receipts OK';
end
$$;

-- #11: edits and deletes. One overload each, volatile definers; the
-- not-found and version codes map to HTTP 404/409 (PostgREST: PTxxx →
-- xxx); the snapshot carries expenses[].version and capabilities.
do $$
declare
  n integer;
begin
  select count(*) into n from pg_catalog.pg_proc p
   where p.pronamespace = 'public'::regnamespace
     and p.proname in ('update_expense', 'delete_expense', 'delete_settlement');
  if n <> 3 then
    raise exception 'ledger edits: % overloads, expected 3', n;
  end if;
  if exists (select 1 from pg_catalog.pg_proc p
              where p.pronamespace = 'public'::regnamespace
                and p.proname in ('update_expense', 'delete_expense',
                                  'delete_settlement')
                and (p.provolatile <> 'v' or not p.prosecdef
                     or pg_catalog.pg_get_functiondef(p.oid)
                        not like '%errcode = ''PT404''%')) then
    raise exception 'ledger edits: volatility, security mode or the 404 code changed';
  end if;
  if pg_catalog.pg_get_functiondef('public.get_group_snapshot(uuid)'::regprocedure)
       not like '%''capabilities'', jsonb_build_object(%''ledger_edit'', true%'
     or pg_catalog.pg_get_functiondef('public.get_group_snapshot(uuid)'::regprocedure)
       not like '%''version'', e.version%' then
    raise exception 'ledger edits: the snapshot lost capabilities.ledger_edit or expenses[].version';
  end if;
  raise notice 'ledger edits: update/delete, snapshot version and capabilities OK';
end
$$;

-- #10: split types. split_weights is an internal (no EXECUTE for API
-- roles: the default check above); one overload each; the snapshot lists
-- the accepted types and carries splits[].input_value.
do $$
declare
  n integer;
  snap text := pg_catalog.pg_get_functiondef('public.get_group_snapshot(uuid)'::regprocedure);
begin
  select count(*) into n from pg_catalog.pg_proc p
   where p.pronamespace = 'public'::regnamespace
     and p.proname in ('save_expense', 'update_expense', 'split_weights');
  if n <> 3 then
    raise exception 'split types: % overloads of save_expense/update_expense/split_weights, expected 3', n;
  end if;
  if snap not like '%''split_types'', jsonb_build_array(''equal'', ''exact'', ''percentage'', ''shares'')%'
     or snap not like '%''input_value'', s.input_value::text%' then
    raise exception 'split types: the snapshot lost capabilities.split_types or splits[].input_value';
  end if;
  raise notice 'split types: one overload each, snapshot OK';
end
$$;

-- #27: preferences. One set_preferences, a volatile definer; profiles
-- goes with its user (cascade from auth.users). Table, RLS, policy, grants
-- and trigger are in the ledger block above.
do $$
declare
  n integer;
begin
  select count(*) into n from pg_catalog.pg_proc p
   where p.pronamespace = 'public'::regnamespace
     and p.proname in ('set_preferences', 'touch_updated_at');
  if n <> 2 then
    raise exception 'preferences: % overloads, expected 2', n;
  end if;
  if not exists (select 1 from pg_catalog.pg_proc p
                  where p.oid = 'public.set_preferences(text, text, text)'::regprocedure
                    and p.provolatile = 'v' and p.prosecdef) then
    raise exception 'preferences: set_preferences volatility or security mode changed';
  end if;
  if not exists (select 1 from pg_catalog.pg_constraint c
                  where c.conrelid = 'public.profiles'::regclass and c.contype = 'f'
                    and c.confrelid = 'auth.users'::regclass
                    and c.confdeltype = 'c') then
    raise exception 'preferences: profiles does not cascade from auth.users';
  end if;
  raise notice 'preferences: set_preferences, profiles cascade OK';
end
$$;

-- #28: deleting an account. Definers with no target argument (the plan
-- hash is not one); the deletion marker internal;
-- the FK safety net so the Auth delete succeeds after them, except
-- groups.owner_id (RESTRICT on purpose); account_deleted_at readable and in
-- the snapshot.
do $$
declare
  want constant text[] := array[
    'public.account_deletions.account_deletions_user_id_fkey=c',
    'public.actor_receipts.actor_receipts_actor_fkey=c',
    'public.currency_rebases.currency_rebases_created_by_fkey=n',
    'public.expenses.expenses_created_by_fkey=n',
    'public.groups.groups_owner_id_fkey=a',
    'public.guest_seeds.guest_seeds_user_id_fkey=c',
    'public.ledger_receipts.ledger_receipts_created_by_fkey=c',
    'public.members.members_user_id_fkey=n',
    'public.profiles.profiles_user_id_fkey=c',
    'public.settlements.settlements_created_by_fkey=n'
  ];
  found text[];
begin
  select array_agg(format('%s.%s=%s', c.conrelid::regclass::text
                          , c.conname, c.confdeltype)
                   order by c.conrelid::regclass::text, c.conname)
    into found
    from pg_catalog.pg_constraint c
   where c.contype = 'f' and c.confrelid = 'auth.users'::regclass
     and c.connamespace = 'public'::regnamespace;
  if found is distinct from want then
    raise exception 'delete account: auth.users foreign keys differ: %', found;
  end if;
  if (select count(*) from pg_catalog.pg_proc p
       where p.pronamespace = 'public'::regnamespace
         and p.proname in ('account_deletion_preview', 'delete_account_data',
                           'account_deletion_plan', 'account_deletion_caller',
                           'account_deletion_fresh',
                           'account_deletion_plan_hash',
                           'account_deletion_plan_rows',
                           'account_deletion_outcomes')) <> 8
     or exists (select 1 from pg_catalog.pg_proc p
                 where p.pronamespace = 'public'::regnamespace
                   and p.proname in ('account_deletion_preview', 'delete_account_data')
                   and (p.pronargs <> (p.proname = 'delete_account_data')::int
                        or not p.prosecdef)) then
    raise exception 'delete account: an overload, an argument or the security mode changed';
  end if;
  -- Only sign-in amr methods date a sign-in; the app's SIGN_IN_METHODS
  -- (lib/account/deletion.ts) is the same list.
  if pg_catalog.pg_get_functiondef('public.account_deletion_fresh()'::regprocedure)
     not like '%e ->> ''method'' in (''password'', ''otp'', ''oauth'', ''recovery'')%' then
    raise exception 'delete account: the sign-in methods changed';
  end if;
  if not has_column_privilege('authenticated', 'public.members',
                              'account_deleted_at', 'SELECT')
     or pg_catalog.pg_get_functiondef('public.get_group_snapshot(uuid)'::regprocedure)
        not like '%''account_deleted'', m.account_deleted_at is not null%'
     or pg_catalog.pg_get_functiondef('public.get_group_list()'::regprocedure)
        not like '%''account_deleted'', m.account_deleted_at is not null%' then
    raise exception 'delete account: account_deleted_at not readable or not in the snapshot/list';
  end if;
  raise notice 'delete account: no-argument definers, FK safety net, snapshot OK';
end
$$;

-- #19: members by email (docs/members-email.md). One add_member (5
-- arguments: the old 4-argument one is gone), set_member_email and
-- claim_member_links, volatile definers; the normalizer and the guest
-- check internal invokers. No owner write mentions auth.users (no
-- enumeration); the claim reads it under #28's lock and checks #28's
-- marker. The fold is pinned by its source: lower() and translate() agree
-- on ASCII under English locales, so behaviour can't tell them apart. The
-- CHECK in its IS NOT DISTINCT FROM form, the generated invite_pending in
-- both reads, remove_member clearing the email.
do $$
declare
  n integer;
  src text;
begin
  select count(*) into n from pg_catalog.pg_proc p
   where p.pronamespace = 'public'::regnamespace
     and p.proname in ('add_member', 'set_member_email', 'claim_member_links',
                       'normalize_member_email', 'caller_is_anonymous');
  if n <> 5 then
    raise exception 'members email: % overloads, expected 5', n;
  end if;
  if exists (select 1 from pg_catalog.pg_proc p
              where p.pronamespace = 'public'::regnamespace
                and ((p.proname in ('add_member', 'set_member_email', 'claim_member_links')
                      and (p.provolatile <> 'v' or not p.prosecdef))
                  or (p.proname = 'normalize_member_email'
                      and (p.provolatile <> 'i' or p.prosecdef))
                  or (p.proname = 'caller_is_anonymous'
                      and (p.provolatile <> 's' or p.prosecdef))))
     or (select p.pronargs from pg_catalog.pg_proc p
          where p.oid = 'public.add_member'::regproc) <> 5 then
    raise exception 'members email: an argument, volatility or security mode changed';
  end if;
  src := (select p.prosrc from pg_catalog.pg_proc p
           where p.oid = 'public.normalize_member_email(text)'::regprocedure);
  if src not like '%translate(%''ABCDEFGHIJKLMNOPQRSTUVWXYZ'',%''abcdefghijklmnopqrstuvwxyz'')%'
     or src ~* '(lower|upper|initcap)\s*\(' then
    raise exception 'members email: normalize_member_email no longer folds with the A-Z translate';
  end if;
  if exists (select 1 from pg_catalog.pg_proc p
              where p.pronamespace = 'public'::regnamespace
                and p.proname in ('add_member', 'set_member_email')
                and p.prosrc ~* 'auth\.users')
     or not exists (select 1 from pg_catalog.pg_proc p
                     where p.oid = 'public.claim_member_links()'::regprocedure
                       and p.prosrc ~* 'auth\.users'
                       and p.prosrc like '%public.account_deletions%'
                       and p.prosrc like '%public.lock_owned_groups(uid)%')
     or not exists (select 1 from pg_catalog.pg_proc p
                     where p.oid = 'public.caller_is_anonymous()'::regprocedure
                       and p.prosrc ~* 'auth\.users') then
    raise exception 'members email: auth.users read in an owner write, or the claim lost its checks';
  end if;
  if not exists (select 1 from pg_catalog.pg_constraint c
                  where c.conrelid = 'public.members'::regclass
                    and c.conname = 'members_email_normalized'
                    -- Postgres prints IS NOT DISTINCT FROM as NOT (... IS DISTINCT FROM ...).
                    and pg_catalog.pg_get_constraintdef(c.oid)
                        ~ 'NOT \(email IS DISTINCT FROM (public\.)?normalize_member_email\(email\)\)')
     or not exists (select 1 from pg_catalog.pg_attribute a
                     where a.attrelid = 'public.members'::regclass
                       and a.attname = 'invite_pending' and a.attgenerated = 's')
     or not exists (select 1 from pg_catalog.pg_index i
                     where i.indexrelid = 'public.members_group_email_key'::regclass
                       and i.indisunique) then
    raise exception 'members email: the email CHECK, invite_pending or the unique index changed';
  end if;
  if pg_catalog.pg_get_functiondef('public.get_group_snapshot(uuid)'::regprocedure)
       not like '%''invite_pending'', m.invite_pending%'
     or pg_catalog.pg_get_functiondef('public.get_group_list()'::regprocedure)
       not like '%''invite_pending'', m.invite_pending%'
     or (select p.prosrc from pg_catalog.pg_proc p
          where p.oid = 'public.remove_member(uuid, uuid, uuid)'::regprocedure)
       not like '%removed_at = now(), email = null%' then
    raise exception 'members email: invite_pending not in the reads, or remove_member keeps the email';
  end if;
  -- Smoke: trim, fold, and refusals JS and SQL share.
  if public.normalize_member_email(' Sam@Example.COM ') is distinct from 'sam@example.com'
     or public.normalize_member_email('İvan@example.com') is not null
     or public.normalize_member_email('a@@example.com') is not null then
    raise exception 'members email: normalize_member_email smoke failed';
  end if;
  raise notice 'members email: one add_member, definers, translate fold, owner writes blind to auth.users OK';
end
$$;

-- #72: category writes. One overload each, volatile definers; the icon
-- list is the UI's nine.
do $$
declare
  n integer;
begin
  select count(*) into n from pg_catalog.pg_proc p
   where p.pronamespace = 'public'::regnamespace
     and p.proname in ('create_category', 'delete_category', 'category_icons');
  if n <> 3 then
    raise exception 'category writes: % overloads, expected 3', n;
  end if;
  if exists (select 1 from pg_catalog.pg_proc p
              where p.pronamespace = 'public'::regnamespace
                and p.proname in ('create_category', 'delete_category')
                and (p.provolatile <> 'v' or not p.prosecdef)) then
    raise exception 'category writes: volatility or security mode changed';
  end if;
  if (select array_agg(x order by x) from unnest(public.category_icons()) x)
     is distinct from array['bed', 'car', 'ellipsis', 'house', 'shopping-bag',
                            'shopping-cart', 'ticket', 'utensils', 'zap'] then
    raise exception 'category writes: category_icons() differs from the UI''s nine';
  end if;
  raise notice 'category writes: create/delete, icon list OK';
end
$$;

-- #71: the ledger writes, and clean_name (the group and member name
-- normaliser they call), trim text with trim_ws (JS trim's whitespace),
-- never btrim (plain spaces only), so a whitespace-only text can't pass.
do $$
declare
  bad text;
begin
  select string_agg(p.oid::regprocedure::text, ', ') into bad
    from pg_catalog.pg_proc p
   where p.pronamespace = 'public'::regnamespace
     and p.proname in ('save_expense', 'record_settlement', 'create_group',
                       'update_group', 'add_member', 'rename_member',
                       'clean_name', 'create_category', 'update_expense')
     and pg_catalog.pg_get_functiondef(p.oid) like '%btrim(%';
  if bad is not null then
    raise exception 'text trim: btrim is back in %', bad;
  end if;
  if public.trim_ws(E'\t\u00a0x\u3000\ufeff\n') is distinct from 'x' then
    raise exception 'text trim: trim_ws no longer strips JS trim''s whitespace';
  end if;
  raise notice 'text trim: ledger writes use trim_ws OK';
end
$$;

-- #12: the FX cache (docs/fx.md §2–3). Tables, RLS, the policies, grants
-- and fx_pair's EXECUTE are in the ledger block above; this pins the
-- tables' constraints word for word (finite times, the 25 h cap, the rate
-- bounds with NaN by name, no stored USD, the FK), fx_pair as one stable
-- definer, and cross_rate's half-even rounding.
do $$
declare
  want constant text[] := array[
    'fx_snapshot_rates|fx_snapshot_rates_pkey|PRIMARY KEY (snapshot_id, quote)',
    'fx_snapshot_rates|fx_snapshot_rates_quote_check|CHECK (((quote <> ''USD''::text) AND (money.minor_units(quote) >= 0)))',
    'fx_snapshot_rates|fx_snapshot_rates_rate_check|CHECK (((rate <> ''NaN''::numeric) AND (rate > (0)::numeric) AND (rate <= (1000000000)::numeric) AND (scale(rate) <= 12)))',
    'fx_snapshot_rates|fx_snapshot_rates_snapshot_id_fkey|FOREIGN KEY (snapshot_id) REFERENCES public.fx_snapshots(id)',
    'fx_snapshots|fx_snapshots_check|CHECK (((next_update_at >= provider_updated_at) AND (next_update_at <= (provider_updated_at + ''25:00:00''::interval))))',
    'fx_snapshots|fx_snapshots_fetched_at_check|CHECK (isfinite(fetched_at))',
    'fx_snapshots|fx_snapshots_id_quarantined_key|UNIQUE (id, quarantined)',
    'fx_snapshots|fx_snapshots_next_update_at_check|CHECK (isfinite(next_update_at))',
    'fx_snapshots|fx_snapshots_pkey|PRIMARY KEY (id)',
    'fx_snapshots|fx_snapshots_provider_updated_at_check|CHECK (isfinite(provider_updated_at))'
  ];
  found text[];
  n integer;
begin
  select array_agg(format('%s|%s|%s', c.relname, k.conname,
                          pg_catalog.pg_get_constraintdef(k.oid))
                   order by c.relname, k.conname)
    into found
    from pg_catalog.pg_constraint k
    join pg_catalog.pg_class c on c.oid = k.conrelid
   where c.oid in ('public.fx_snapshots'::regclass,
                   'public.fx_snapshot_rates'::regclass);
  if found is distinct from want then
    raise exception 'fx: constraints differ: %', found;
  end if;
  -- NOT NULL is no pg_constraint row on PG17, so it is pinned here: every
  -- column of both tables is required (a CHECK accepts NULL), and quote
  -- compares byte-wise (COLLATE "C", what fx_pair's lookups use).
  select array_agg(format('%s.%s|%s|%s', c.relname, a.attname, a.attnotnull,
                          a.attcollation::regcollation)
                   order by c.relname, a.attname)
    into found
    from pg_catalog.pg_attribute a
    join pg_catalog.pg_class c on c.oid = a.attrelid
   where c.oid in ('public.fx_snapshots'::regclass,
                   'public.fx_snapshot_rates'::regclass)
     and a.attnum > 0 and not a.attisdropped;
  if found is distinct from array[
       'fx_snapshot_rates.quote|t|"C"',
       'fx_snapshot_rates.rate|t|-',
       'fx_snapshot_rates.snapshot_id|t|-',
       'fx_snapshots.fetched_at|t|-',
       'fx_snapshots.id|t|-',
       'fx_snapshots.next_update_at|t|-',
       'fx_snapshots.provider_updated_at|t|-',
       'fx_snapshots.quarantined|t|-'] then
    raise exception 'fx: columns, NOT NULL or collation differ: %', found;
  end if;

  select count(*) into n from pg_catalog.pg_proc p
   where p.pronamespace = 'public'::regnamespace and p.proname = 'fx_pair';
  if n <> 1 then
    raise exception 'fx: % fx_pair overloads, expected 1', n;
  end if;
  if not exists (select 1 from pg_catalog.pg_proc p
                  where p.oid = 'public.fx_pair(text, text)'::regprocedure
                    and p.provolatile = 's' and p.prosecdef) then
    raise exception 'fx: fx_pair is not a stable definer';
  end if;

  -- Ties at the 12th decimal go to the even neighbour: 1.5e-12 and
  -- 2.5e-12 both round to 2e-12 (round() would give 3e-12 for the second).
  if money.cross_rate(8, 0.000000000012) is distinct from 0.000000000002
     or money.cross_rate(8, 0.00000000002) is distinct from 0.000000000002
     or money.cross_rate(1, 0.5) is distinct from 0.5
     or money.cross_rate(3, 1)::text is distinct from '0.333333333333' then
    raise exception 'fx: cross_rate is not rounding once, half-even, to 12 decimals';
  end if;
  raise notice 'fx: 2 tables, constraints, fx_pair, cross_rate smoke OK';
end
$$;

-- #12 step 2: the refresher (docs/fx.md §4). Table, RLS (no policy) and
-- grants (none) are in the ledger block above, and so are the definer
-- flags and the service_role-only EXECUTE. This pins the state table's
-- constraints and its one row, one overload each, the row lock that
-- serialises claims, the budget and cooldown, the breaker codes, and the
-- lease check in both closing RPCs.
do $$
declare
  want constant text[] := array[
    'fx_refresh_state_attempts_month_check|CHECK (((attempts_month >= 0) AND (attempts_month <= 60)))',
    'fx_refresh_state_check|CHECK (((lease_token IS NULL) = (lease_until IS NULL)))',
    'fx_refresh_state_failures_check|CHECK ((failures >= 0))',
    'fx_refresh_state_id_check|CHECK (id)',
    'fx_refresh_state_last_error_code_check|CHECK ((last_error_code ~ ''^[A-Za-z0-9_-]{1,40}$''::text))',
    'fx_refresh_state_month_key_check|CHECK ((month_key ~ ''^[0-9]{4}-[0-9]{2}$''::text))',
    'fx_refresh_state_pkey|PRIMARY KEY (id)',
    'fx_snapshot_quarantine_check|CHECK ((superseded_by <> snapshot_id))',
    'fx_snapshot_quarantine_pkey|PRIMARY KEY (snapshot_id)',
    'fx_snapshot_quarantine_quarantined_at_check|CHECK (isfinite(quarantined_at))',
    'fx_snapshot_quarantine_quarantined_check|CHECK (quarantined)',
    'fx_snapshot_quarantine_snapshot_id_quarantined_fkey|FOREIGN KEY (snapshot_id, quarantined) REFERENCES public.fx_snapshots(id, quarantined)',
    'fx_snapshot_quarantine_superseded_by_fkey|FOREIGN KEY (superseded_by) REFERENCES public.fx_snapshots(id)'
  ];
  apply_src text := (select p.prosrc from pg_catalog.pg_proc p
    where p.oid = 'public.fx_apply_snapshot(uuid, timestamp with time zone, timestamp with time zone, jsonb)'::regprocedure);
  found text[];
  n integer;
  claim text := (select p.prosrc from pg_catalog.pg_proc p
                  where p.oid = 'public.fx_claim_refresh(integer)'::regprocedure);
  fail text := (select p.prosrc from pg_catalog.pg_proc p
                 where p.oid = 'public.fx_record_failure(uuid, text)'::regprocedure);
begin
  select array_agg(format('%s|%s', k.conname, pg_catalog.pg_get_constraintdef(k.oid))
                   order by k.conname)
    into found
    from pg_catalog.pg_constraint k
   where k.conrelid in ('public.fx_refresh_state'::regclass,
                        'public.fx_snapshot_quarantine'::regclass);
  if found is distinct from want then
    raise exception 'fx refresher: constraints differ: %', found;
  end if;
  select count(*) into n from public.fx_refresh_state;
  if n <> 1 then
    raise exception 'fx refresher: % state rows, expected 1', n;
  end if;

  select count(*) into n from pg_catalog.pg_proc p
   where p.pronamespace = 'public'::regnamespace
     and p.proname in ('fx_claim_refresh', 'fx_apply_snapshot',
                       'fx_record_failure', 'fx_hold_lease');
  if n <> 4 then
    raise exception 'fx refresher: % overloads, expected 4', n;
  end if;
  if exists (select 1 from pg_catalog.pg_proc p
              where p.pronamespace = 'public'::regnamespace
                and p.proname in ('fx_claim_refresh', 'fx_apply_snapshot',
                                  'fx_record_failure', 'fx_hold_lease')
                and p.provolatile <> 'v') then
    raise exception 'fx refresher: an RPC is not volatile';
  end if;

  if claim not like '%from public.fx_refresh_state where id for update%'
     or claim not like '%interval ''15 minutes''%'
     or claim not like '%attempts_month >= 60%'
     or (select p.prosrc from pg_catalog.pg_proc p
          where p.oid = 'public.fx_hold_lease(uuid)'::regprocedure)
        not like '%from public.fx_refresh_state where id for update%'
     or (select p.prosrc from pg_catalog.pg_proc p
          where p.oid = 'public.fx_apply_snapshot(uuid, timestamp with time zone, timestamp with time zone, jsonb)'::regprocedure)
        not like '%v_now := public.fx_hold_lease(p_token)%'
     or fail not like '%v_now := public.fx_hold_lease(p_token)%' then
    raise exception 'fx refresher: the claim lock, cooldown, budget or lease check changed';
  end if;
  -- The clock is read after the row lock (clock_timestamp(), not the
  -- transaction's now()), and every reader skips untrusted (future-dated)
  -- snapshots, fx_pair included.
  if claim not like '%for update;%v_now := clock_timestamp();%'
     or (select p.prosrc from pg_catalog.pg_proc p
          where p.oid = 'public.fx_hold_lease(uuid)'::regprocedure)
        not like '%for update;%v_now := clock_timestamp();%'
     or claim not like '%where s.provider_updated_at <= v_now + interval ''5 minutes''%'
     or pg_catalog.pg_get_functiondef('public.fx_pair(text, text)'::regprocedure)
        not like '%and s.provider_updated_at <= now() + interval ''5 minutes''%' then
    raise exception 'fx refresher: the lock-then-clock order or the untrusted-snapshot skip changed';
  end if;
  -- A recovery quarantines the untrusted rows it supersedes, and all
  -- three readers skip quarantined rows for good.
  -- The flag (fx_snapshots.quarantined) is what they filter on; the apply
  -- sets it and writes the quarantine row in one statement.
  if claim not like '%and not s.quarantined%'
     or apply_src not like '%and not s.quarantined) then%'
     or apply_src not like '%set quarantined = true%insert into public.fx_snapshot_quarantine (snapshot_id, superseded_by)%'
     or pg_catalog.pg_get_functiondef('public.fx_pair(text, text)'::regprocedure)
        not like '%and not s.quarantined%' then
    raise exception 'fx refresher: the snapshot quarantine changed';
  end if;
  -- Provider times are unique among live snapshots only (round 3): one
  -- partial unique index, and no other unique index on the time alone, so
  -- a real answer can reuse a quarantined row's time.
  select array_agg(pg_catalog.pg_get_indexdef(i.indexrelid)::text
                   order by pg_catalog.pg_get_indexdef(i.indexrelid)::text)
    into found
    from pg_catalog.pg_index i
   where i.indrelid = 'public.fx_snapshots'::regclass and i.indisunique;
  if found is distinct from array[
       'CREATE UNIQUE INDEX fx_snapshots_id_quarantined_key ON public.fx_snapshots USING btree (id, quarantined)',
       'CREATE UNIQUE INDEX fx_snapshots_pkey ON public.fx_snapshots USING btree (id)',
       'CREATE UNIQUE INDEX fx_snapshots_provider_updated_at_live_key ON public.fx_snapshots USING btree (provider_updated_at) WHERE (NOT quarantined)'] then
    raise exception 'fx refresher: fx_snapshots unique indexes differ: %', found;
  end if;
  -- The flag and the audit row agree (the FK covers row → flag).
  select count(*) into n from public.fx_snapshots s
   where s.quarantined
     and not exists (select 1 from public.fx_snapshot_quarantine q
                      where q.snapshot_id = s.id);
  if n <> 0 then
    raise exception 'fx refresher: % snapshots flagged quarantined without a quarantine row', n;
  end if;
  if fail not like '%when p_code in (''quota-reached'', ''invalid-key'', ''inactive-account'',%''MISSING_KEY'', ''INVALID_KEY_FORMAT'')%' then
    raise exception 'fx refresher: the breaker codes changed';
  end if;
  raise notice 'fx refresher: state row, 3 service_role RPCs, lease, budget, breaker OK';
end
$$;

-- #7 behavioural smoke, as a real API caller would run it: role
-- authenticated with a JWT for a user who exists nowhere. They must not be
-- a member of an existing group, and every RLS'd table and the balance
-- view must look empty. Read-only (SET ROLE and set_config only), scoped
-- to this transaction, and run as the migrating role, which Supabase makes
-- a member of authenticated (if not, SET ROLE fails and so does the check).
-- In a DO block so psql prints nothing (no group id in a release log).
do $$
begin
  perform set_config('post_migrate.group',
                     coalesce((select g.id::text from public.groups g limit 1),
                              gen_random_uuid()::text),
                     true);
  perform set_config('request.jwt.claims',
                     json_build_object('sub', gen_random_uuid(),
                                       'role', 'authenticated',
                                       'is_anonymous', false)::text,
                     true);
end
$$;
set local role authenticated;
do $$
declare
  n bigint;
begin
  if public.is_group_member(current_setting('post_migrate.group')::uuid) then
    raise exception 'ledger smoke: a stranger is a member of an existing group';
  end if;
  select (select count(*) from public.groups)
       + (select count(*) from public.members)
       + (select count(*) from public.expenses)
       + (select count(*) from public.expense_splits)
       + (select count(*) from public.settlements)
       + (select count(*) from public.group_balances)
       + (select count(*) from public.categories where group_id is not null)
    into n;
  if n <> 0 then
    raise exception 'ledger smoke: a stranger can read % ledger rows', n;
  end if;
  -- #8: no snapshot of someone else's group; save_expense refuses before
  -- writing anything (this transaction is read-only: a write would fail
  -- with another error).
  if public.get_group_snapshot(current_setting('post_migrate.group')::uuid) is not null then
    raise exception 'ledger smoke: a stranger got a group snapshot';
  end if;
  if public.get_group_list() is distinct from '[]'::jsonb then
    raise exception 'ledger smoke: a stranger got a group list';
  end if;
  begin
    perform public.save_expense(
      current_setting('post_migrate.group')::uuid, gen_random_uuid(), '100',
      'USD', gen_random_uuid(), array[gen_random_uuid()], current_date,
      gen_random_uuid(), 'smoke');
    raise exception 'ledger smoke: save_expense accepted a stranger';
  exception when insufficient_privilege then
    if sqlerrm <> 'NOT_A_MEMBER' then
      raise exception 'ledger smoke: save_expense said %, expected NOT_A_MEMBER', sqlerrm;
    end if;
  end;
  -- #9: record_settlement refuses a stranger the same way.
  begin
    perform public.record_settlement(
      current_setting('post_migrate.group')::uuid, gen_random_uuid(),
      gen_random_uuid(), gen_random_uuid(), '100', 'USD', current_date);
    raise exception 'ledger smoke: record_settlement accepted a stranger';
  exception when insufficient_privilege then
    if sqlerrm <> 'NOT_A_MEMBER' then
      raise exception 'ledger smoke: record_settlement said %, expected NOT_A_MEMBER', sqlerrm;
    end if;
  end;
  -- #16: every group-scoped write refuses a stranger (create_group is
  -- left out: it writes for anyone, and this transaction is read-only).
  declare
    g constant uuid := current_setting('post_migrate.group')::uuid;
    call_sql text;
  begin
    foreach call_sql in array array[
      'select public.update_group($1, gen_random_uuid(), ''x'', null, ''USD'')',
      'select public.delete_group($1, gen_random_uuid(), ''0'')',
      'select public.add_member($1, gen_random_uuid(), ''x'', ''#000000'')',
      'select public.restore_member($1, gen_random_uuid(), gen_random_uuid())',
      'select public.rename_member($1, gen_random_uuid(), gen_random_uuid(), ''x'')',
      'select public.remove_member($1, gen_random_uuid(), gen_random_uuid())',
      'select public.create_category($1, gen_random_uuid(), ''x'', ''zap'')',
      'select public.delete_category($1, gen_random_uuid(), gen_random_uuid(), ''0'')',
      'select public.update_expense($1, gen_random_uuid(), 1, gen_random_uuid(), ''1'', ''USD'', gen_random_uuid(), array[gen_random_uuid()], current_date, gen_random_uuid(), ''x'')',
      'select public.delete_expense($1, gen_random_uuid(), 1, gen_random_uuid())',
      'select public.delete_settlement($1, gen_random_uuid(), gen_random_uuid())'
    ] loop
      begin
        execute call_sql using g;
        raise exception 'ledger smoke: a group write accepted a stranger: %', call_sql;
      exception when insufficient_privilege then
        if sqlerrm <> 'NOT_A_MEMBER' then
          raise exception 'ledger smoke: % said %, expected NOT_A_MEMBER', call_sql, sqlerrm;
        end if;
      end;
    end loop;
    -- #19: a stranger has no auth.users row, so the guest check refuses
    -- first (fail closed).
    begin
      perform public.set_member_email(g, gen_random_uuid(), gen_random_uuid(), null);
      raise exception 'ledger smoke: set_member_email accepted a stranger';
    exception when insufficient_privilege then
      if sqlerrm <> 'ANONYMOUS_USER' then
        raise exception 'ledger smoke: set_member_email said %, expected ANONYMOUS_USER', sqlerrm;
      end if;
    end;
  end;
  -- #12: the refresher is service_role only (step 2).
  begin
    perform public.fx_claim_refresh(60);
    raise exception 'ledger smoke: a stranger claimed an FX refresh';
  exception when insufficient_privilege then
    null;
  end;
  -- #12: market rates are readable by any signed-in user.
  if public.fx_pair('USD', 'USD') is distinct from
     '{"rate": "1", "snapshot_id": null, "next_update_at": null, "provider_updated_at": null}'::jsonb then
    raise exception 'ledger smoke: fx_pair(USD, USD) is not the identity rate';
  end if;
  raise notice 'ledger smoke: a stranger sees nothing and writes nothing';
end
$$;
reset role;

-- #12 step 3: foreign currencies in the write RPCs (docs/fx.md §5–6).
-- EXECUTE and the definer flags are in the ledger block above (the
-- resolver fx_write_rate is internal: nobody). This pins the stale-at-save
-- columns and their constraint, the resolver's one stable invoker, that
-- each RPC parses p_manual_rate, resolves the rate AFTER its receipt
-- lookup and refuses a conversion to 0, the settlement's capped search,
-- and the policy constants and search results by smoke. After the
-- stranger smoke, so a stubbed RPC fails there first, by name.
do $$
declare
  want constant text[] := array[
    'public.expenses|expenses_fx_stale_at_save_market|CHECK (((NOT fx_stale_at_save) OR ((fx_source = ''market''::text) AND (fx_provider_ts IS NOT NULL))))',
    'public.settlements|settlements_fx_stale_at_save_market|CHECK (((NOT fx_stale_at_save) OR ((fx_source = ''market''::text) AND (fx_provider_ts IS NOT NULL))))'
  ];
  found text[];
  n integer;
  src text;
  fn regprocedure;
  t0 constant timestamptz := '2026-12-16 00:00:00+00';
begin
  select array_agg(format('%s|%s|%s', k.conrelid::regclass::text,
                          k.conname, pg_catalog.pg_get_constraintdef(k.oid))
                   order by k.conrelid::regclass::text)
    into found
    from pg_catalog.pg_constraint k
   where k.conrelid in ('public.expenses'::regclass, 'public.settlements'::regclass)
     and k.conname like '%fx_stale_at_save%';
  if found is distinct from want then
    raise exception 'fx writes: stale-at-save constraints differ: %', found;
  end if;
  -- Added NOT VALID, then validated by 20261216120001 (GPT review of
  -- #137): both must be validated, so existing rows are proven too.
  if exists (select 1 from pg_catalog.pg_constraint k
              where k.conrelid in ('public.expenses'::regclass, 'public.settlements'::regclass)
                and k.conname like '%fx_stale_at_save%' and not k.convalidated) then
    raise exception 'fx writes: a stale-at-save constraint is NOT VALID';
  end if;
  select count(*) into n from pg_catalog.pg_attribute a
   where a.attrelid in ('public.expenses'::regclass, 'public.settlements'::regclass)
     and a.attname = 'fx_stale_at_save' and not a.attisdropped
     and a.atttypid = 'boolean'::regtype and a.attnotnull
     and pg_catalog.pg_get_expr(
           (select d.adbin from pg_catalog.pg_attrdef d
             where d.adrelid = a.attrelid and d.adnum = a.attnum),
           a.attrelid) = 'false';
  if n <> 2 then
    raise exception 'fx writes: fx_stale_at_save is not boolean NOT NULL DEFAULT false on both tables';
  end if;

  select count(*) into n from pg_catalog.pg_proc p
   where p.pronamespace = 'public'::regnamespace and p.proname = 'fx_write_rate';
  if n <> 1
     or (select p.provolatile <> 's' or p.prosecdef from pg_catalog.pg_proc p
          where p.oid = 'public.fx_write_rate(text, text, numeric, timestamptz)'::regprocedure)
     or (select p.prosrc from pg_catalog.pg_proc p
          where p.oid = 'public.fx_write_rate(text, text, numeric, timestamptz)'::regprocedure)
        not like '%v_pair := public.fx_pair(p_from, p_to);%' then
    raise exception 'fx writes: fx_write_rate is not one stable invoker reading fx_pair';
  end if;

  foreach fn in array array[
    'public.save_expense(uuid, uuid, text, text, uuid, uuid[], date, uuid, text, text, text, text[], text)'::regprocedure,
    'public.update_expense(uuid, uuid, integer, uuid, text, text, uuid, uuid[], date, uuid, text, text, text, text[], text, integer)'::regprocedure,
    'public.record_settlement(uuid, uuid, uuid, uuid, text, text, date, text, text)'::regprocedure]
  loop
    src := (select p.prosrc from pg_catalog.pg_proc p where p.oid = fn);
    if src not like '%manual := money.parse_manual_rate(p_manual_rate);%perform public.lock_group_ledger(p_group_id);%'
       or (src not like '%from public.ledger_receipts r%fx_write_rate(p_currency, grp.default_currency, manual,%clock_timestamp())%'
           and src not like '%public.group_receipt(%fx_write_rate(p_currency, grp.default_currency, manual,%clock_timestamp())%')
       or src not like '%raise exception ''AMOUNT_CONVERTS_TO_ZERO''%'
       or src not like '%''manual_rate'', manual::text%' then
      raise exception 'fx writes: % lost the manual-rate parse, the resolve-after-receipt order, the zero rule or the hash key', fn;
    end if;
  end loop;
  -- Cross-epoch edits (#20): an unchanged foreign currency keeps the
  -- stored quote currency and epoch, and the result must fit the current
  -- currency (composed) before it is written.
  if (select p.prosrc from pg_catalog.pg_proc p
       where p.oid = 'public.update_expense(uuid, uuid, integer, uuid, text, text, uuid, uuid[], date, uuid, text, text, text, text[], text, integer)'::regprocedure)
     not like '%epoch := cur.fx_epoch;
    quote := cur.fx_quote_ccy;%effective := public.ledger_compose_current(p_group_id, epoch, group_amount);%raise exception ''AMOUNT_OUT_OF_RANGE''%fx_quote_ccy = quote,%' then
    raise exception 'fx writes: update_expense lost the cross-epoch rule (kept epoch, composed checks)';
  end if;
  src := (select p.prosrc from pg_catalog.pg_proc p
           where p.oid = 'public.record_settlement(uuid, uuid, uuid, uuid, text, text, date, text, text)'::regprocedure);
  if src not like '%cap := least(-(from_net::numeric), to_net::numeric, 999999999999999);%'
     or src not like '%max_x := money.max_original(cap,%raise exception ''NO_PAYMENT_FITS''%raise exception ''AMOUNT_EXCEEDS_BALANCE''%detail = max_x::text;%' then
    raise exception 'fx writes: record_settlement lost the transaction-capped cap or the max_original search';
  end if;
  if (select p.prosrc from pg_catalog.pg_proc p
       where p.oid = 'money.max_original(bigint, numeric, numeric, text, text)'::regprocedure)
     not like '%if steps > 50 then%' then
    raise exception 'fx writes: max_original lost its step bound';
  end if;

  -- Smoke. policy.ts: 3 h grace, 25 h cap, 5 min skew.
  if money.fx_rate_status(null, null, t0) is distinct from 'missing'
     or money.fx_rate_status(t0, t0 + interval '24 hours',
                             t0 + interval '27 hours' - interval '1 microsecond') is distinct from 'fresh'
     or money.fx_rate_status(t0, t0 + interval '24 hours', t0 + interval '27 hours') is distinct from 'stale'
     or money.fx_rate_status(t0, t0 + interval '99 hours', t0 + interval '28 hours') is distinct from 'stale'
     or money.fx_rate_status(t0 + interval '5 minutes 1 microsecond',
                             t0 + interval '6 hours', t0) is distinct from 'stale'
     or money.fx_rate_status(t0 + interval '5 minutes', t0 + interval '6 hours', t0) is distinct from 'fresh' then
    raise exception 'fx writes: fx_rate_status is not policy.ts (grace, cap or skew changed)';
  end if;
  -- fx.md §6's example: rate 0.01, cap 2 → 250 (half-even), not 200.
  if money.max_original(2, 10000000000, 1000000000000, 'USD', 'USD') is distinct from 250
     or money.parse_manual_rate('0.50')::text is distinct from '0.5'
     or money.parse_manual_rate('007')::text is distinct from '7' then
    raise exception 'fx writes: max_original or parse_manual_rate smoke failed';
  end if;
  raise notice 'fx writes: stale-at-save columns, resolver, 3 RPCs, capped search, policy twin OK';
end
$$;

-- #20: currency rebase (docs/fx.md §9). The audit table's constraints,
-- one overload of each new function, the internals closed to API roles
-- (the default check above), the balance view built on the composition,
-- and a composition smoke: half-even ties both ways, both scale
-- directions, and the identity of an empty chain.
do $$
declare
  n integer;
begin
  select count(*) into n from pg_catalog.pg_proc p
   where p.pronamespace = 'public'::regnamespace
     and p.proname in ('ledger_round_half_even', 'ledger_compose',
                       'ledger_effective_rows', 'ledger_compose_current',
                       'rebase_plan', 'preview_currency_rebase',
                       'rebase_group_currency');
  if n <> 7 then
    raise exception 'rebase: % overloads, expected 7', n;
  end if;
  if has_function_privilege('authenticated', 'public.rebase_plan(uuid, text, numeric, bigint, timestamp with time zone)', 'execute')
     or has_function_privilege('authenticated', 'public.ledger_compose_current(uuid, integer, bigint)', 'execute') then
    raise exception 'rebase: an internal is executable by authenticated';
  end if;
  if (select p.provolatile from pg_catalog.pg_proc p
       where p.oid = 'public.rebase_group_currency(uuid, uuid, text, text, bigint, text)'::regprocedure) <> 'v'
     or (select p.prosrc from pg_catalog.pg_proc p
          where p.oid = 'public.rebase_group_currency(uuid, uuid, text, text, bigint, text)'::regprocedure)
        not like '%perform public.lock_group_ledger(p_group_id);%perform public.authorize_group(p_group_id, uid, true);%group_receipt(%REBASE_PREVIEW_STALE%rebase_plan(p_group_id, p_currency, manual, p_snapshot_id,%' then
    raise exception 'rebase: rebase_group_currency lost its lock/owner/receipt/stale order';
  end if;
  -- The plan: a moved rate is stale before any amount is computed, and
  -- every prospective balance column is bounded, not just the nets.
  if (select p.prosrc from pg_proc p
       where p.oid = 'public.rebase_plan(uuid, text, numeric, bigint, timestamp with time zone)'::regprocedure)
       not like '%p_expected_snapshot is not null%REBASE_PREVIEW_STALE%FX_RATE_REQUIRED%ledger_effective_rows(%REBASE_AMOUNT_OUT_OF_RANGE%greatest(a.paid, a.owed, a.sent, a.received)%9223372036854775807%REBASE_AMOUNT_OUT_OF_RANGE%' then
    raise exception 'rebase: rebase_plan lost its stale-rate-first order or its balance bounds';
  end if;
  if pg_catalog.pg_get_viewdef('public.group_balances'::regclass)
       not like '%ledger_effective_rows(g.id)%' then
    raise exception 'rebase: group_balances does not compose';
  end if;
  select count(*) into n from pg_catalog.pg_constraint c
   where c.conrelid = 'public.currency_rebases'::regclass and c.contype = 'c';
  if n < 12 then
    raise exception 'rebase: currency_rebases has % checks, expected at least 12', n;
  end if;
  -- 5 / 2 → 2, 7 / 2 → 4 (ties to even); 1 JPY-minor at rate 1 is 1000
  -- KWD-minor (0 → 3 decimals); 1000 KWD-minor at rate 1 is 1 JPY-minor.
  if public.ledger_round_half_even(5, 2) is distinct from 2
     or public.ledger_round_half_even(7, 2) is distinct from 4
     or public.ledger_compose(1, 1, 0, 1000000000000, 1, 0, 3) is distinct from 1000
     or public.ledger_compose(1000, 1, 0, 1000000000000, 1, 3, 0) is distinct from 1
     or public.ledger_compose(1, 1, 0, 1000000000000, 1, 3, 0) is distinct from 0 then
    raise exception 'rebase: composition smoke failed';
  end if;
  raise notice 'rebase: audit table, 7 functions, composed balances, smoke OK';
end
$$;

-- #117: leave a group. One overload, a volatile definer. In order: the
-- lock, the caller's own receipt (a leave ends the membership the check
-- looks for), the membership check, the owner refusal, the confirmed
-- revision, then the unlink, which clears the email too so the next claim
-- can't relink the row, and cancels any pending invite to the caller's
-- address in the group. The caller's auth row is read before the group
-- lock (the claim's order).
do $$
declare
  n integer;
begin
  select count(*) into n from pg_catalog.pg_proc p
   where p.pronamespace = 'public'::regnamespace and p.proname = 'leave_group';
  if n <> 1 then
    raise exception 'leave group: % overloads, expected 1', n;
  end if;
  if (select p.provolatile from pg_catalog.pg_proc p
       where p.oid = 'public.leave_group(uuid, uuid, text)'::regprocedure) <> 'v'
     or (select p.prosrc from pg_catalog.pg_proc p
          where p.oid = 'public.leave_group(uuid, uuid, text)'::regprocedure)
        not like '%from auth.users u where u.id = uid%for share;%perform public.lock_group_ledger(p_group_id);%x.operation = ''leave_group'' and x.created_by = uid%x.request_hash = hash;%perform public.authorize_group(p_group_id, uid, false);%group_receipt(%OWNER_CANNOT_LEAVE%STALE_REVISION%set user_id = null, email = null%m.removed_at is null%set email = null%m.email = addr and m.user_id is null%bump_revision(p_group_id)%' then
    raise exception 'leave group: leave_group lost its lock/receipt/owner/revision order or keeps the email';
  end if;
  raise notice 'leave group: one definer, lock-receipt-authorize order, email cleared OK';
end
$$;

select 'post-migrate checks: OK' as result;
rollback;
