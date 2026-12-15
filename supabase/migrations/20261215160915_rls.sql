-- #7: row-level security. Reads only: a signed-in user sees the groups they
-- are an active member of, and those groups' rows. Nothing else.
--
-- - Every table has RLS on. SELECT policies only, for `authenticated`;
--   `anon` (no session) gets no grant at all. No INSERT/UPDATE/DELETE
--   grant exists for any API role: writes go through SECURITY DEFINER RPCs
--   that check membership themselves.
-- - Anonymous (guest) and permanent users share the `authenticated` role.
--   Reading needs no distinction: a guest reads its own seeded groups like
--   anyone else reads theirs. Where permissions do differ, the check is in
--   the RPC, from the database's own auth.users.is_anonymous (a JWT may
--   still say is_anonymous after the user converted): seed_guest() serves
--   only anonymous users. Email linking (anonymous users excluded) arrives
--   with its own ticket.
-- - members.email is private (only for linking), so `authenticated` gets
--   SELECT on every members column except it.
-- - guest_seeds stays invisible: RLS on, no policy, no grant.

-- True when the caller is an active (not removed) member of the group.
-- SECURITY DEFINER so the members policy can use it without recursing
-- into its own RLS; it reveals one boolean about the caller only.
create function public.is_group_member(target_group uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.members m
     where m.group_id = target_group
       and m.user_id = (select auth.uid())
       and m.removed_at is null
  )
$$;
revoke all on function public.is_group_member(uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.is_group_member(uuid) to authenticated;

alter table public.groups enable row level security;
alter table public.members enable row level security;
alter table public.categories enable row level security;
alter table public.expenses enable row level security;
alter table public.expense_splits enable row level security;
alter table public.settlements enable row level security;
alter table public.guest_seeds enable row level security;

create policy groups_select on public.groups
  for select to authenticated
  using (public.is_group_member(id));

create policy members_select on public.members
  for select to authenticated
  using (public.is_group_member(group_id));

create policy categories_select on public.categories
  for select to authenticated
  using (group_id is null or public.is_group_member(group_id));

create policy expenses_select on public.expenses
  for select to authenticated
  using (public.is_group_member(group_id));

create policy expense_splits_select on public.expense_splits
  for select to authenticated
  using (public.is_group_member(group_id));

create policy settlements_select on public.settlements
  for select to authenticated
  using (public.is_group_member(group_id));

grant select on public.groups, public.categories, public.expenses,
  public.expense_splits, public.settlements
  to authenticated;
-- Every column but email.
grant select (id, group_id, user_id, display_name, avatar_color, sort_order,
              removed_at, created_at)
  on public.members to authenticated;
