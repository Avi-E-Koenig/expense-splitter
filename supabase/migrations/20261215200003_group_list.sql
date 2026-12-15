-- #8: get_group_list, the sidebar's read: every group the caller can see,
-- with each group's members and ALL its balances, in one statement.
--
-- Why all balances, not just the caller's net: the dashboard validates a
-- group's balances before showing them (one row per member, nets summing
-- to zero; lib/dashboard balancesByMember) and says "Balances
-- unavailable" when they don't reconcile. A sidebar reading only the
-- caller's own row would skip that check and could say "settled up" for
-- the same group. With the full set, both views run the same validation
-- on the same kind of data. Groups are small (at most 20 members), so the
-- extra rows are cheap.
--
-- One statement, one MVCC snapshot: every group's balances and revision
-- come from the same committed ledger. SECURITY INVOKER, so RLS decides
-- what is visible; no groups = an empty array, never NULL.
--
-- Shape: an array, newest group first (created_at desc, then id: the
-- sidebar's order), of { group, members, balances }, each object exactly
-- as get_group_snapshot returns it (same fields, same order, amounts and
-- the revision as decimal strings). test/db/group-list.test.ts checks
-- that the two agree.

create function public.get_group_list()
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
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
                 'removed_at', m.removed_at)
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

revoke all on function public.get_group_list()
  from public, anon, authenticated, service_role;
grant execute on function public.get_group_list() to authenticated;
