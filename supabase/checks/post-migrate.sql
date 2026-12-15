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
begin read only;
-- A hung check fails instead of holding the release job.
set local statement_timeout = '30s';

-- #6: schema money (allocate, convert and helpers).
-- Owner: the role that ran the migrations, i.e. the role running this
-- check through the same connection (current_user). Locally that is
-- postgres; on hosted it is the role behind the pooler's postgres.<ref>
-- login, expected to be postgres too. The NOTICE prints it either way.
do $$
declare
  fns constant text[] := array[
    'allocate', 'check_range', 'convert', 'minor_units', 'require_integer',
    'round_half_even'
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

  raise notice 'money: 6 functions, owner %, owner-only, smoke OK', current_user;
end
$$;

-- #7: ledger tables, RLS, the balance view and the guest seed.
do $$
declare
  tables constant text[] := array[
    'categories', 'expense_splits', 'expenses', 'groups', 'guest_seeds',
    'members', 'settlements'
  ];
  readable constant text[] := array[
    'categories', 'expense_splits', 'expenses', 'groups', 'settlements'
  ];
  t text;
  role_name text;
  priv text;
  bad text;
  n integer;
begin
  -- Tables: present, owned by the migrating role, RLS on.
  select string_agg(x.t, ', ') into bad
    from unnest(tables) x(t)
    left join pg_catalog.pg_class c
      on c.relnamespace = 'public'::regnamespace and c.relname = x.t
         and c.relkind = 'r'
   where c.oid is null or not c.relrowsecurity
      or c.relowner is distinct from (select r.oid from pg_catalog.pg_roles r
                                       where r.rolname = current_user);
  if bad is not null then
    raise exception 'ledger: missing, not owned by %, or RLS off: %',
      current_user, bad;
  end if;

  -- Policies: one SELECT policy on each readable table and members, for
  -- authenticated only; none anywhere else (guest_seeds stays sealed).
  select string_agg(format('%s.%s (%s)', c.relname, p.polname, p.polcmd), ', ')
    into bad
    from pg_catalog.pg_policy p
    join pg_catalog.pg_class c on c.oid = p.polrelid
   where c.relname = any (tables) and c.relnamespace = 'public'::regnamespace
     and (p.polcmd <> 'r' or c.relname = 'guest_seeds' or not p.polpermissive
          or p.polroles <> array['authenticated'::regrole::oid]);
  if bad is not null then
    raise exception 'ledger: unexpected policies: %', bad;
  end if;
  select count(*) into n
    from pg_catalog.pg_policy p
    join pg_catalog.pg_class c on c.oid = p.polrelid
   where c.relnamespace = 'public'::regnamespace
     and c.relname = any (readable || 'members'::text);
  if n <> 6 then
    raise exception 'ledger: % SELECT policies, expected 6', n;
  end if;

  -- Grants: no API role writes anything; anon reads nothing;
  -- authenticated reads the readable tables, the view and members minus
  -- email.
  foreach role_name in array array['public', 'anon', 'authenticated', 'service_role'] loop
    foreach t in array tables || 'group_balances'::text loop
      foreach priv in array array['INSERT', 'UPDATE', 'DELETE', 'TRUNCATE',
                                  'REFERENCES', 'TRIGGER'] loop
        if has_table_privilege(role_name, format('public.%I', t), priv) then
          raise exception 'ledger: % has % on %', role_name, priv, t;
        end if;
      end loop;
      if role_name <> 'authenticated'
         and (has_table_privilege(role_name, format('public.%I', t), 'SELECT')
              or has_any_column_privilege(role_name, format('public.%I', t), 'SELECT')) then
        raise exception 'ledger: % can read %', role_name, t;
      end if;
    end loop;
  end loop;
  foreach t in array readable || 'group_balances'::text loop
    if not has_table_privilege('authenticated', format('public.%I', t), 'SELECT') then
      raise exception 'ledger: authenticated cannot read %', t;
    end if;
  end loop;
  if has_column_privilege('authenticated', 'public.members', 'email', 'SELECT')
     or not has_column_privilege('authenticated', 'public.members', 'display_name', 'SELECT')
     or has_any_column_privilege('authenticated', 'public.guest_seeds', 'SELECT') then
    raise exception 'ledger: members/guest_seeds column grants are wrong';
  end if;

  -- The view runs as the caller, so the tables' RLS applies.
  if not exists (select 1 from pg_catalog.pg_class c
                  where c.oid = 'public.group_balances'::regclass
                    and c.relkind = 'v'
                    and 'security_invoker=true' = any (c.reloptions)) then
    raise exception 'ledger: group_balances is not a security_invoker view';
  end if;

  -- The split-sum triggers: present and deferred to commit.
  select count(*) into n from pg_catalog.pg_trigger g
   where g.tgname in ('expense_splits_sum', 'expenses_split_sum')
     and g.tgconstraint <> 0 and g.tgdeferrable and g.tginitdeferred
     and g.tgenabled = 'O';
  if n <> 2 then
    raise exception 'ledger: % of 2 deferred split-sum triggers', n;
  end if;

  -- Definer functions: pinned search_path, owned by the migrating role,
  -- EXECUTE for authenticated only. Seed internals: nobody.
  select string_agg(p.oid::regprocedure::text, ', ') into bad
    from pg_catalog.pg_proc p
   where p.oid in ('public.is_group_member(uuid)'::regprocedure,
                   'public.seed_guest()'::regprocedure)
     and (not p.prosecdef
          or p.proconfig is distinct from array['search_path=""']
          or p.proowner is distinct from (select r.oid from pg_catalog.pg_roles r
                                           where r.rolname = current_user)
          or not has_function_privilege('authenticated', p.oid, 'execute')
          or has_function_privilege('anon', p.oid, 'execute')
          or has_function_privilege('public', p.oid, 'execute')
          or has_function_privilege('service_role', p.oid, 'execute'));
  if bad is not null then
    raise exception 'ledger: definer function not locked down: %', bad;
  end if;
  foreach role_name in array array['public', 'anon', 'authenticated', 'service_role'] loop
    if has_schema_privilege(role_name, 'seed', 'usage')
       or exists (select 1 from pg_catalog.pg_proc p
                   where p.pronamespace = 'seed'::regnamespace
                     and has_function_privilege(role_name, p.oid, 'execute'))
       or exists (select 1 from pg_catalog.pg_proc p
                   where p.oid in ('public.check_expense_split_sums()'::regprocedure,
                                   'public.expenses_category_in_group()'::regprocedure)
                     and has_function_privilege(role_name, p.oid, 'execute')) then
      raise exception 'ledger: % can reach the seed or trigger internals', role_name;
    end if;
  end loop;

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
  select string_agg(b.group_id::text, ', ') into bad
    from (select group_id from public.group_balances
           group by group_id having sum(net_minor) <> 0) b;
  if bad is not null then
    raise exception 'ledger: groups not netting to zero: %', bad;
  end if;

  raise notice 'ledger: 7 tables, RLS, view, seed_guest locked down, smoke OK';
end
$$;

select 'post-migrate checks: OK' as result;
rollback;
