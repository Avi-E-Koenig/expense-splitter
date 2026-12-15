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

select 'post-migrate checks: OK' as result;
rollback;
