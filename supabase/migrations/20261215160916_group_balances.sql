-- #7: each member's net balance in their group's currency.
--
-- net = paid - owed + settled_out - settled_in, in group minor units:
-- paying an expense or a settlement moves your net up; your share of an
-- expense, or money you receive, moves it down. Positive = others owe you.
-- Every group's nets sum to zero, because each expense's owed_minor splits
-- sum to its group_amount_minor (the deferred trigger) and a settlement
-- adds and removes the same amount.
--
-- Paid, owed and settlements are aggregated separately and then joined to
-- members, so no join multiplies rows. Removed members stay: a removed
-- member with a balance still has it.
--
-- Overflow policy: sums run in numeric, and every output goes through
-- ledger_amount(), which fails loudly (AMOUNT_OUT_OF_RANGE) beyond money's
-- aggregate bound, |x| <= 2^63 - 1, the same both ways, instead of a
-- bigint cast's asymmetric range. With the RPC limits (each amount <=
-- 999,999,999,999,999; 1,000 expenses a group) it can't trigger; it's
-- there so no limit change ever wraps or truncates.

-- money.check_range(x, 'aggregate') for callers without access to the
-- money schema: the view runs as its caller, who can't execute money.*.
create function public.ledger_amount(amount numeric)
returns bigint
language plpgsql
immutable
security invoker
set search_path = ''
as $$
begin
  if amount is null then
    raise exception 'NULL_INPUT' using errcode = '22004';
  end if;
  if amount <> trunc(amount) or abs(amount) > 9223372036854775807 then
    raise exception 'AMOUNT_OUT_OF_RANGE' using errcode = '22023';
  end if;
  return amount::bigint;
end
$$;
revoke all on function public.ledger_amount(numeric)
  from public, anon, authenticated, service_role;
grant execute on function public.ledger_amount(numeric) to authenticated;

-- security_invoker: the view runs with the caller's privileges, so the
-- tables' RLS applies and a user sees balances for their own groups only.
create view public.group_balances
with (security_invoker = true)
as
with paid as (
  select e.group_id, e.payer_member_id as member_id,
         sum(e.group_amount_minor::numeric) as amount
    from public.expenses e
   group by e.group_id, e.payer_member_id
),
owed as (
  select s.group_id, s.member_id, sum(s.owed_minor::numeric) as amount
    from public.expense_splits s
   group by s.group_id, s.member_id
),
settled_out as (
  select t.group_id, t.from_member as member_id,
         sum(t.group_amount_minor::numeric) as amount
    from public.settlements t
   group by t.group_id, t.from_member
),
settled_in as (
  select t.group_id, t.to_member as member_id,
         sum(t.group_amount_minor::numeric) as amount
    from public.settlements t
   group by t.group_id, t.to_member
)
select
  m.group_id,
  m.id as member_id,
  public.ledger_amount(coalesce(p.amount, 0)) as paid_minor,
  public.ledger_amount(coalesce(o.amount, 0)) as owed_minor,
  public.ledger_amount(coalesce(so.amount, 0)) as settled_out_minor,
  public.ledger_amount(coalesce(si.amount, 0)) as settled_in_minor,
  public.ledger_amount(coalesce(p.amount, 0) - coalesce(o.amount, 0)
    + coalesce(so.amount, 0) - coalesce(si.amount, 0)) as net_minor
from public.members m
left join paid p on p.group_id = m.group_id and p.member_id = m.id
left join owed o on o.group_id = m.group_id and o.member_id = m.id
left join settled_out so on so.group_id = m.group_id and so.member_id = m.id
left join settled_in si on si.group_id = m.group_id and si.member_id = m.id;

revoke all on public.group_balances
  from public, anon, authenticated, service_role;
grant select on public.group_balances to authenticated;
