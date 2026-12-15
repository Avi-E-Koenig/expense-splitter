-- #7: the ledger schema. Groups, members, categories, expenses with their
-- splits, settlements, and the guest-seed marker.
--
-- Integrity lives in the database, not only in the RPCs that write:
-- - Composite FKs: every row that names a member or an expense also names
--   the group, and the FK is on (group_id, id). A split, payer or
--   settlement party from another group cannot be stored.
-- - CHECKs on every amount (money's transaction bound, |x| <=
--   999,999,999,999,999 minor units), currency (the supported set:
--   money.minor_units), rate (positive, at most 1e9, at most 12 decimals),
--   enum and length.
-- - Identity is immutable where a check depends on it: a split can't move
--   to another expense or group, a category can't change group.
-- - A deferred constraint trigger: at commit, each expense's splits sum
--   exactly to its amount (share_minor, original currency) and to its
--   converted amount (owed_minor, group currency), and it has at least one
--   split. Deferred, so an RPC can insert the expense and then its splits
--   in one transaction.
--
-- Money: integer minor units (bigint) everywhere. Rates are exact numerics
-- ("1 currency = fx_rate fx_quote_ccy"); the money schema (#6) converts and
-- allocates them. fx_epoch / fx_quote_ccy are for currency rebasing (#20):
-- epoch 0 until a group's currency changes. fx_rates and currency_rebases
-- come with their tickets (#12, #20).
--
-- Privileges: this migration revokes everything from the API roles; the
-- RLS migration grants back SELECT only. Writes go through SECURITY
-- DEFINER RPCs (seed_guest here, the others in later tickets).

create table public.groups (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(btrim(name)) between 1 and 100),
  description text check (char_length(description) <= 500),
  default_currency text not null
    check (money.minor_units(default_currency) >= 0),
  currency_epoch integer not null default 0 check (currency_epoch >= 0),
  -- Bumped by every financial write (stale-preview checks, #20).
  ledger_revision bigint not null default 0 check (ledger_revision >= 0),
  owner_id uuid not null references auth.users (id),
  -- The FM sample group this was seeded from (seed_guest), else NULL.
  sample_id text check (char_length(sample_id) <= 64),
  created_at timestamptz not null default now()
);
create index groups_owner_id_idx on public.groups (owner_id);

create table public.members (
  id uuid primary key default gen_random_uuid(),
  group_id uuid not null references public.groups (id) on delete cascade,
  user_id uuid references auth.users (id),
  display_name text not null
    check (char_length(btrim(display_name)) between 1 and 80),
  -- Private: only for linking a member to a verified account later. The
  -- RLS migration keeps it out of the API roles' column grants.
  email text check (char_length(email) <= 320),
  avatar_color text not null check (avatar_color ~ '^#[0-9A-Fa-f]{6}$'),
  sort_order integer not null check (sort_order >= 0),
  removed_at timestamptz,
  created_at timestamptz not null default now(),
  -- Target of the composite FKs.
  unique (group_id, id),
  unique (group_id, sort_order)
);
-- A user is at most one member of a group.
create unique index members_group_user_key
  on public.members (group_id, user_id) where user_id is not null;
-- is_group_member() looks members up by user.
create index members_user_id_idx on public.members (user_id)
  where user_id is not null;

-- group_id NULL = predefined (shared by every group); else a group's own.
create table public.categories (
  id uuid primary key default gen_random_uuid(),
  group_id uuid references public.groups (id) on delete cascade,
  name text not null check (char_length(btrim(name)) between 1 and 40),
  -- A Lucide icon name.
  icon text not null check (icon ~ '^[a-z0-9-]{1,40}$')
);
-- Names are unique per group, predefined ones among themselves.
create unique index categories_group_name_key on public.categories (
  coalesce(group_id, '00000000-0000-0000-0000-000000000000'::uuid),
  lower(name)
);

-- FM's nine categories (sample-groups.json uses exactly these names).
insert into public.categories (group_id, name, icon) values
  (null, 'Food & Drink', 'utensils'),
  (null, 'Transport', 'car'),
  (null, 'Accommodation', 'bed'),
  (null, 'Entertainment', 'ticket'),
  (null, 'Shopping', 'shopping-bag'),
  (null, 'Groceries', 'shopping-cart'),
  (null, 'Utilities', 'zap'),
  (null, 'Housing', 'house'),
  (null, 'Other', 'ellipsis');

create table public.expenses (
  id uuid primary key default gen_random_uuid(),
  group_id uuid not null references public.groups (id) on delete cascade,
  payer_member_id uuid not null,
  description text not null
    check (char_length(btrim(description)) between 1 and 120),
  category_id uuid not null references public.categories (id),
  notes text check (char_length(notes) <= 1000),
  occurred_on date not null,
  -- Original currency.
  amount_minor bigint not null
    check (amount_minor between 1 and 999999999999999),
  currency text not null check (money.minor_units(currency) >= 0),
  -- 1 currency = fx_rate fx_quote_ccy (the group currency at fx_epoch).
  -- A stored snapshot: positive, at most 1e9, at most 12 decimals (NaN
  -- by name: it sorts above every number, and scale(NaN) is NULL).
  fx_rate numeric not null
    check (fx_rate <> 'NaN' and fx_rate > 0 and fx_rate <= 1000000000
           and scale(fx_rate) <= 12),
  fx_quote_ccy text not null check (money.minor_units(fx_quote_ccy) >= 0),
  fx_epoch integer not null default 0 check (fx_epoch >= 0),
  fx_source text not null check (fx_source in ('market', 'manual', 'seed')),
  fx_provider_ts timestamptz,
  -- Converted to the group currency. 0 only for seeded history: live RPCs
  -- reject a positive amount that converts to 0.
  group_amount_minor bigint not null
    check (group_amount_minor between 0 and 999999999999999),
  split_type text not null
    check (split_type in ('equal', 'exact', 'percentage', 'shares')),
  recurring_badge text
    check (recurring_badge in ('weekly', 'biweekly', 'monthly')),
  client_request_id uuid,
  request_hash text check (char_length(request_hash) <= 128),
  version integer not null default 1 check (version >= 1),
  created_by uuid references auth.users (id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  -- A same-currency expense converts at exactly 1.
  check (currency <> fx_quote_ccy or fx_rate = 1),
  unique (group_id, id),
  unique (group_id, client_request_id),
  foreign key (group_id, payer_member_id)
    references public.members (group_id, id)
);
create index expenses_group_occurred_idx
  on public.expenses (group_id, occurred_on desc, created_at desc);

-- A custom category must belong to the expense's own group. (Predefined
-- categories have no group, so this can't be a composite FK.)
create function public.expenses_category_in_group()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if not exists (
    select 1 from public.categories c
     where c.id = new.category_id
       and (c.group_id is null or c.group_id = new.group_id)
  ) then
    raise exception 'CATEGORY_NOT_IN_GROUP' using errcode = '23503';
  end if;
  return new;
end
$$;
create trigger expenses_category_in_group
  before insert or update of category_id, group_id on public.expenses
  for each row execute function public.expenses_category_in_group();

create table public.expense_splits (
  expense_id uuid not null,
  group_id uuid not null,
  member_id uuid not null,
  -- What the user entered: an exact amount (major units, original
  -- currency), a percentage or a share count. NULL for equal splits.
  input_value numeric
    check (input_value <> 'NaN' and input_value >= 0
           and input_value <= 999999999999999),
  share_minor bigint not null
    check (share_minor between 0 and 999999999999999),
  owed_minor bigint not null
    check (owed_minor between 0 and 999999999999999),
  primary key (expense_id, member_id),
  foreign key (group_id, expense_id)
    references public.expenses (group_id, id) on delete cascade,
  foreign key (group_id, member_id)
    references public.members (group_id, id)
);
create index expense_splits_group_member_idx
  on public.expense_splits (group_id, member_id);

create table public.settlements (
  id uuid primary key default gen_random_uuid(),
  group_id uuid not null references public.groups (id) on delete cascade,
  from_member uuid not null,
  to_member uuid not null,
  amount_minor bigint not null
    check (amount_minor between 1 and 999999999999999),
  currency text not null check (money.minor_units(currency) >= 0),
  -- A stored snapshot: positive, at most 1e9, at most 12 decimals (NaN
  -- by name: it sorts above every number, and scale(NaN) is NULL).
  fx_rate numeric not null
    check (fx_rate <> 'NaN' and fx_rate > 0 and fx_rate <= 1000000000
           and scale(fx_rate) <= 12),
  fx_quote_ccy text not null check (money.minor_units(fx_quote_ccy) >= 0),
  fx_epoch integer not null default 0 check (fx_epoch >= 0),
  fx_source text not null check (fx_source in ('market', 'manual', 'seed')),
  fx_provider_ts timestamptz,
  group_amount_minor bigint not null
    check (group_amount_minor between 0 and 999999999999999),
  occurred_on date not null,
  note text check (char_length(note) <= 500),
  client_request_id uuid,
  request_hash text check (char_length(request_hash) <= 128),
  created_by uuid references auth.users (id),
  created_at timestamptz not null default now(),
  check (from_member <> to_member),
  check (currency <> fx_quote_ccy or fx_rate = 1),
  unique (group_id, client_request_id),
  foreign key (group_id, from_member)
    references public.members (group_id, id),
  foreign key (group_id, to_member)
    references public.members (group_id, id)
);
create index settlements_group_occurred_idx
  on public.settlements (group_id, occurred_on desc, created_at desc);

-- One row per anonymous user that seed_guest() has seeded: the idempotency
-- marker (its primary key makes a second seed impossible).
create table public.guest_seeds (
  user_id uuid primary key references auth.users (id),
  seeded_at timestamptz not null default now()
);

-- Identity columns that checks and FKs rely on never change: a split
-- can't move to another expense (the split-sum check would see only the
-- new one), nothing changes group, a category can't change owner. The
-- columns to guard are the trigger's arguments.
create function public.forbid_identity_change()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
declare
  col text;
begin
  foreach col in array tg_argv loop
    if (to_jsonb(old) -> col) is distinct from (to_jsonb(new) -> col) then
      raise exception 'IMMUTABLE_COLUMN' using errcode = '55000',
        detail = format('%s.%s', tg_table_name, col);
    end if;
  end loop;
  return new;
end
$$;
create trigger expense_splits_identity before update on public.expense_splits
  for each row execute function public.forbid_identity_change('expense_id', 'group_id', 'member_id');
create trigger expenses_identity before update on public.expenses
  for each row execute function public.forbid_identity_change('id', 'group_id');
create trigger settlements_identity before update on public.settlements
  for each row execute function public.forbid_identity_change('id', 'group_id');
create trigger members_identity before update on public.members
  for each row execute function public.forbid_identity_change('id', 'group_id');
create trigger categories_identity before update on public.categories
  for each row execute function public.forbid_identity_change('id', 'group_id');

-- Deleting a group's own category moves its expenses to the predefined
-- "Other" (the agreed rule), in the same transaction. Predefined
-- categories can't be deleted.
create function public.reassign_deleted_category()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
declare
  other uuid;
begin
  if old.group_id is null then
    raise exception 'PREDEFINED_CATEGORY' using errcode = '55000',
      detail = old.name;
  end if;
  select c.id into strict other from public.categories c
   where c.group_id is null and c.name = 'Other';
  update public.expenses set category_id = other
   where category_id = old.id;
  return old;
end
$$;
create trigger categories_reassign before delete on public.categories
  for each row execute function public.reassign_deleted_category();

-- The split-sum invariant, checked at commit for every expense touched.
create function public.check_expense_split_sums()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
declare
  target uuid;
  exp record;
  sums record;
begin
  if tg_table_name = 'expenses' then
    target := new.id;
  elsif tg_op = 'DELETE' then
    target := old.expense_id;
  else
    target := new.expense_id;
  end if;

  select e.amount_minor, e.group_amount_minor into exp
    from public.expenses e where e.id = target;
  if not found then
    return null;  -- the expense was deleted (its splits cascade)
  end if;

  select count(*) as n,
         coalesce(sum(s.share_minor), 0) as shares,
         coalesce(sum(s.owed_minor), 0) as owed
    into sums
    from public.expense_splits s where s.expense_id = target;
  if sums.n = 0 then
    raise exception 'SPLITS_MISSING' using errcode = '23514',
      detail = target::text;
  end if;
  if sums.shares <> exp.amount_minor or sums.owed <> exp.group_amount_minor then
    raise exception 'SPLIT_SUM_MISMATCH' using errcode = '23514',
      detail = format('expense %s: shares %s of %s, owed %s of %s', target,
                      sums.shares, exp.amount_minor, sums.owed,
                      exp.group_amount_minor);
  end if;
  return null;
end
$$;
-- Splits: inserted, changed or removed. (A split can't move to another
-- expense: forbid_identity_change.)
create constraint trigger expense_splits_sum
  after insert or update or delete on public.expense_splits
  deferrable initially deferred
  for each row execute function public.check_expense_split_sums();
-- Expenses: a new one must get splits; a changed amount must match them.
create constraint trigger expenses_split_sum
  after insert or update of amount_minor, group_amount_minor
  on public.expenses
  deferrable initially deferred
  for each row execute function public.check_expense_split_sums();

-- No API role may touch these tables or functions until the RLS migration
-- grants SELECT back. Supabase's default privileges would otherwise give
-- anon and authenticated full access to new public tables.
revoke all on public.groups, public.members, public.categories,
  public.expenses, public.expense_splits, public.settlements,
  public.guest_seeds
  from public, anon, authenticated, service_role;
revoke all on function public.expenses_category_in_group(),
  public.check_expense_split_sums(), public.forbid_identity_change(),
  public.reassign_deleted_category()
  from public, anon, authenticated, service_role;
