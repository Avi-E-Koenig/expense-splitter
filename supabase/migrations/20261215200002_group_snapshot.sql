-- #8: get_group_snapshot, one group's dashboard data in one consistent
-- read.
--
-- Why: the dashboard used to fire six separate PostgREST queries (group,
-- members, balances, expenses, splits, settlements). Each is its own
-- statement with its own snapshot, so an expense saved between them could
-- show up in the activity list but not in the balances, or the other way
-- round. Here one SELECT builds the whole document: one statement, one
-- MVCC snapshot, so every part reflects the same committed ledger. It
-- takes no lock (readers never wait for writers), and ledger_revision in
-- the result says which ledger state it is.
--
-- SECURITY INVOKER: runs as the caller, so the tables' RLS decides what
-- they see, exactly as with the direct queries. A group the caller can't
-- see (or that doesn't exist) returns NULL. members.email is never
-- selected (the caller has no grant on it anyway).
--
-- Shape: the same fields as lib/dashboard/selects.ts, every bigint and
-- numeric as a decimal string (lossless into JS). Arrays are ordered:
-- members and balances by sort_order, then id; expenses and settlements
-- newest first (occurred_on, created_at, id); splits by expense, then the
-- member's sort_order.

create function public.get_group_snapshot(p_group_id uuid)
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  select jsonb_build_object(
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
               'category', jsonb_build_object('name', c.name, 'icon', c.icon))
             order by e.occurred_on desc, e.created_at desc, e.id)
        from public.expenses e
        left join public.categories c on c.id = e.category_id
       where e.group_id = g.id), '[]'::jsonb),
    'splits', coalesce((
      select jsonb_agg(jsonb_build_object(
               'expense_id', s.expense_id,
               'member_id', s.member_id,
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

revoke all on function public.get_group_snapshot(uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.get_group_snapshot(uuid) to authenticated;
