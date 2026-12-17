-- #20: currency rebase (docs/fx.md §9). The owner changes a group's
-- currency after money exists: preview, then confirm. Stored rows are
-- never rewritten; every read composes each row's group amount at its
-- epoch with the rates of every later rebase.
--
-- Decisions (Avi and the orchestrator, 2026-12-16/17):
-- - Compose at read time, from the row's STORED group amount at its epoch
--   (docs/fx.md §9, binding). That amount was itself rounded once when it
--   was saved, so an old row is rounded twice in all: once at save, once
--   here (one rounding per read, however many rebases followed).
-- - Identity rule: a row whose ORIGINAL currency is the current group
--   currency counts its exact amount_minor (and, for an expense, each
--   member's share_minor), never a round trip through other currencies.
--   Expenses and settlements alike.
-- - A rebase that reopens a settled balance (net 0 → not 0) warns and is
--   allowed. At most 10 rebases a group. A group with no transactions
--   changes currency through update_group (REBASE_NOT_NEEDED here).
-- - Manual rebase rate: only when no FRESH market pair exists (the SQL
--   twin of lib/fx/policy.ts), entry domain of fx.md §3. Recorded as such
--   in the member-visible audit list (currency_rebases).
--
-- Zero-sum: each expense's effective total is allocated across its splits
-- with money.allocate's rule (largest remainder, payer, sort order, id),
-- weighted by the stored owed_minor; a settlement is one number on both
-- sides. So every expense and every settlement nets to zero, and so does
-- the group, after any number of rebases.
--
-- Objects:
-- - public.currency_rebases: the audit list, one row per rebase;
-- - public.ledger_round_half_even, public.ledger_compose: the composition
--   math in plain SQL (invoker), so the balance view, which runs as the
--   caller, can use it without access to the money schema. Pinned to
--   money.round_half_even by test/db/currency-rebase.test.ts;
-- - public.ledger_effective_rows(group, [next step]): every row's amount in
--   the current (or a previewed) group currency;
-- - group_balances: rebuilt on it. Every consumer (snapshot, group list,
--   settle cap, delete_group, remove_member, account deletion) composes;
-- - get_group_snapshot: effective amounts in the existing fields, the
--   stored ones beside them, the epoch and the rebase list;
-- - update_expense: edits of rows from an earlier epoch;
-- - preview_currency_rebase / rebase_group_currency: the owner flow.

-- 1. The audit list. One row per rebase, append-only (no API role writes;
-- members read their groups' rows). epoch is the epoch the rebase opened:
-- rows saved before it have fx_epoch < epoch.
-- cum_num: the product of every rate up to and including this one, each
-- as an integer over 10^12 (rate × 10^12), so the composed rate from epoch
-- e to epoch k is cum_num(k) × 10^(12e) / (cum_num(e) × 10^(12k)), exact.
-- At most 10 factors of at most 10^21 each: below 10^211, exact in numeric.
-- The minor units of both currencies are stored so the composition (run as
-- the caller) needs no money.minor_units; checked against it here.
create table public.currency_rebases (
  id uuid primary key default gen_random_uuid(),
  group_id uuid not null references public.groups (id) on delete cascade,
  epoch integer not null check (epoch between 1 and 10),
  from_currency text not null check (money.minor_units(from_currency) >= 0),
  to_currency text not null check (money.minor_units(to_currency) >= 0),
  from_minor_units integer not null,
  to_minor_units integer not null,
  -- 1 from_currency = rate to_currency. The stored domain (fx.md §3).
  rate numeric not null
    check (rate <> 'NaN' and rate > 0 and rate <= 1000000000
           and scale(rate) <= 12),
  rate_source text not null check (rate_source in ('market', 'manual')),
  snapshot_id bigint references public.fx_snapshots (id),
  provider_updated_at timestamptz,
  -- Whether the market pair was stale when the rebase used it (stored,
  -- never recomputed, as fx_stale_at_save).
  stale_at_rebase boolean not null,
  cum_num numeric not null
    check (cum_num <> 'NaN' and cum_num >= 1 and cum_num = trunc(cum_num)
           and cum_num < 1e231),
  -- The ledger revision the owner confirmed, and every member's net before
  -- and after ([{member_id, old_net_minor, new_net_minor, reopened}]).
  revision_before bigint not null check (revision_before >= 0),
  balances jsonb not null check (jsonb_typeof(balances) = 'array'),
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  unique (group_id, epoch),
  check (from_currency <> to_currency),
  check (from_minor_units = money.minor_units(from_currency)
         and to_minor_units = money.minor_units(to_currency)),
  check ((rate_source = 'market') = (snapshot_id is not null)),
  check ((rate_source = 'market') = (provider_updated_at is not null)),
  check (not stale_at_rebase or rate_source = 'market')
);
create trigger currency_rebases_identity before update on public.currency_rebases
  for each row execute function public.forbid_identity_change('id', 'group_id');

alter table public.currency_rebases enable row level security;
create policy currency_rebases_select on public.currency_rebases
  for select to authenticated using (public.is_group_member(group_id));
revoke all on public.currency_rebases
  from public, anon, authenticated, service_role;
grant select on public.currency_rebases to authenticated;

-- 2. Half-even division of two non-negative integers (numeric), d > 0:
-- money.round_half_even for the composition's operands, in plain SQL so
-- the caller-run view can use it. Callers pass integers only.
create function public.ledger_round_half_even(n numeric, d numeric)
returns numeric
language sql
immutable
strict
security invoker
set search_path = ''
as $$
  select q + case when 2 * (n - q * d) > d
                    or (2 * (n - q * d) = d and mod(q, 2) = 1)
                  then 1 else 0 end
    from (select div(n, d) as q) x
$$;

-- 3. A stored group amount at epoch e, in the currency of epoch k (k > e):
-- amount × cum_k × 10^(12e) / (cum_e × 10^(12k)), with the minor units of
-- the two currencies folded in (10^(mu_k − mu_e) on whichever side keeps
-- it an integer), rounded once, half-even. Powers of ten are built as
-- text, so every operand is an exact integer. Bounds (fx.md §9): amount ≤
-- 10^15, cum ≤ 10^210, 10^(12e) ≤ 10^108, 10^3: far inside numeric.
create function public.ledger_compose(
  amount numeric,
  cum_e numeric,
  epoch_e integer,
  cum_k numeric,
  epoch_k integer,
  mu_e integer,
  mu_k integer
)
returns numeric
language sql
immutable
strict
security invoker
set search_path = ''
as $$
  select public.ledger_round_half_even(
    amount * cum_k * ('1' || repeat('0', 12 * epoch_e
                                         + greatest(mu_k - mu_e, 0)))::numeric,
    cum_e * ('1' || repeat('0', 12 * epoch_k
                                + greatest(mu_e - mu_k, 0)))::numeric)
$$;

-- 4. Every row of a group in the current group currency, or (preview) in
-- the currency one more rebase would make it: p_next_currency at
-- p_next_rate (1 current = rate next), with both currencies' minor units
-- (the caller, a definer, looks them up).
--
-- kind / id / member_id / amount_minor:
-- - 'expense', expense id, payer, the effective total;
-- - 'split', expense id, member, the effective owed;
-- - 'settlement_out' / 'settlement_in', settlement id, from / to member.
--
-- Per row, in order:
-- - stored: saved at the target epoch: group_amount_minor / owed_minor;
-- - identity: its currency IS the target currency: amount_minor /
--   share_minor (shares sum to the amount: the split-sum trigger);
-- - composed: ledger_compose of the stored amount, then the splits get
--   money.allocate's largest-remainder rule over the stored owed_minor
--   (ties: the payer if owed > 0, then sort_order, then id by bytes).
-- A composed total of 0 gives every split 0 (no division by a 0 weight).
--
-- SECURITY INVOKER: RLS on the tables decides what the caller sees.
-- Composed amounts are not range-checked here: rebase_plan and
-- update_expense refuse anything above the transaction bound, and the
-- balance view narrows its sums through ledger_amount.
--
-- The target currency's minor units come from the newest rebase. If the
-- currency changed through update_group after that (only possible with no
-- rows at all), no row is older than the current epoch, so nothing is
-- composed with them.
create function public.ledger_effective_rows(
  p_group_id uuid,
  p_next_currency text default null,
  p_next_rate numeric default null,
  p_current_minor_units integer default null,
  p_next_minor_units integer default null
)
returns table (kind text, id uuid, member_id uuid, amount_minor numeric)
language sql
stable
security invoker
set search_path = ''
as $$
  with grp as (
    select g.currency_epoch as k, g.default_currency as ccy
      from public.groups g where g.id = p_group_id
  ),
  chain as (
    select r.epoch, r.cum_num, r.from_minor_units, r.to_minor_units
      from public.currency_rebases r where r.group_id = p_group_id
    union all
    select grp.k + 1,
           coalesce((select r.cum_num from public.currency_rebases r
                      where r.group_id = p_group_id and r.epoch = grp.k), 1)
             * (p_next_rate * 1000000000000),
           p_current_minor_units, p_next_minor_units
      from grp where p_next_currency is not null
  ),
  tgt as (
    select case when p_next_currency is null then grp.k else grp.k + 1 end as k,
           coalesce(p_next_currency, grp.ccy) as ccy,
           c.cum_num, c.to_minor_units as mu
      from grp
      left join chain c
        on c.epoch = case when p_next_currency is null then grp.k
                          else grp.k + 1 end
  ),
  exp as (
    select e.id, e.payer_member_id, e.amount_minor, e.group_amount_minor,
           case when e.fx_epoch = t.k then 'stored'
                when e.currency collate "C" = t.ccy then 'identity'
                else 'composed' end as mode,
           case when e.fx_epoch = t.k then e.group_amount_minor::numeric
                when e.currency collate "C" = t.ccy then e.amount_minor::numeric
                else public.ledger_compose(e.group_amount_minor,
                       coalesce(ce.cum_num, 1), e.fx_epoch, t.cum_num, t.k,
                       cn.from_minor_units, t.mu) end as total
      from public.expenses e
      cross join tgt t
      left join chain ce on ce.epoch = e.fx_epoch
      left join chain cn on cn.epoch = e.fx_epoch + 1
     where e.group_id = p_group_id
  ),
  split_base as (
    select s.expense_id, s.member_id, s.owed_minor, s.share_minor, x.mode,
           x.total, x.payer_member_id, m.sort_order,
           sum(s.owed_minor::numeric) over (partition by s.expense_id) as w_total
      from public.expense_splits s
      join exp x on x.id = s.expense_id
      join public.members m on m.group_id = s.group_id and m.id = s.member_id
     where s.group_id = p_group_id
  ),
  split_floor as (
    select b.*,
           case when b.mode = 'composed' and b.total > 0
                then div(b.total * b.owed_minor, b.w_total) end as fl,
           case when b.mode = 'composed' and b.total > 0
                then mod(b.total * b.owed_minor, b.w_total) end as rem
      from split_base b
  ),
  split_ranked as (
    select f.*,
           f.total - sum(f.fl) over (partition by f.expense_id) as leftover,
           row_number() over (
             partition by f.expense_id
             order by f.rem desc,
                      (f.member_id = f.payer_member_id and f.owed_minor > 0) desc,
                      f.sort_order,
                      f.member_id::text collate "C") as rnk
      from split_floor f
  )
  select 'expense', x.id, x.payer_member_id, x.total from exp x
  union all
  select 'split', r.expense_id, r.member_id,
         case r.mode
           when 'stored' then r.owed_minor::numeric
           when 'identity' then r.share_minor::numeric
           else case when r.total = 0 then 0
                     else r.fl + case when r.rnk <= r.leftover then 1 else 0 end
                end
         end
    from split_ranked r
  union all
  select k.kind, t.id, k.member_id,
         case when t.fx_epoch = g.k then t.group_amount_minor::numeric
              when t.currency collate "C" = g.ccy then t.amount_minor::numeric
              else public.ledger_compose(t.group_amount_minor,
                     coalesce(ce.cum_num, 1), t.fx_epoch, g.cum_num, g.k,
                     cn.from_minor_units, g.mu) end
    from public.settlements t
    cross join tgt g
    left join chain ce on ce.epoch = t.fx_epoch
    left join chain cn on cn.epoch = t.fx_epoch + 1
    cross join lateral (values ('settlement_out', t.from_member),
                               ('settlement_in', t.to_member)) as k(kind, member_id)
   where t.group_id = p_group_id
$$;

-- 5. The balances, composed. Same columns, same meaning (group minor units,
-- now the CURRENT group currency for every row), same overflow policy.
create or replace view public.group_balances
with (security_invoker = true)
as
with eff as (
  select g.id as group_id, r.member_id,
         sum(r.amount_minor) filter (where r.kind = 'expense') as paid,
         sum(r.amount_minor) filter (where r.kind = 'split') as owed,
         sum(r.amount_minor) filter (where r.kind = 'settlement_out') as settled_out,
         sum(r.amount_minor) filter (where r.kind = 'settlement_in') as settled_in
    from public.groups g
    cross join lateral public.ledger_effective_rows(g.id) r
   group by g.id, r.member_id
)
select
  m.group_id,
  m.id as member_id,
  public.ledger_amount(coalesce(x.paid, 0)) as paid_minor,
  public.ledger_amount(coalesce(x.owed, 0)) as owed_minor,
  public.ledger_amount(coalesce(x.settled_out, 0)) as settled_out_minor,
  public.ledger_amount(coalesce(x.settled_in, 0)) as settled_in_minor,
  public.ledger_amount(coalesce(x.paid, 0) - coalesce(x.owed, 0)
    + coalesce(x.settled_out, 0) - coalesce(x.settled_in, 0)) as net_minor
from public.members m
left join eff x on x.group_id = m.group_id and x.member_id = m.id;

revoke all on public.group_balances
  from public, anon, authenticated, service_role;
grant select on public.group_balances to authenticated;

-- 6. A stored group amount of `p_group_id` saved at epoch p_epoch, in the
-- current group currency (for update_expense's checks). Internal.
create function public.ledger_compose_current(
  p_group_id uuid, p_epoch integer, p_amount bigint)
returns numeric
language sql
stable
security invoker
set search_path = ''
as $$
  select case when p_epoch = g.currency_epoch then p_amount::numeric
              else public.ledger_compose(p_amount, coalesce(ce.cum_num, 1),
                     p_epoch, ck.cum_num, g.currency_epoch,
                     cn.from_minor_units, ck.to_minor_units) end
    from public.groups g
    left join public.currency_rebases ce
      on ce.group_id = g.id and ce.epoch = p_epoch
    left join public.currency_rebases cn
      on cn.group_id = g.id and cn.epoch = p_epoch + 1
    left join public.currency_rebases ck
      on ck.group_id = g.id and ck.epoch = g.currency_epoch
   where g.id = p_group_id
$$;

revoke all on function
  public.ledger_round_half_even(numeric, numeric),
  public.ledger_compose(numeric, numeric, integer, numeric, integer, integer, integer),
  public.ledger_effective_rows(uuid, text, numeric, integer, integer),
  public.ledger_compose_current(uuid, integer, bigint)
  from public, anon, authenticated, service_role;
-- The view and the snapshot run as the caller: they need these three.
grant execute on function
  public.ledger_round_half_even(numeric, numeric),
  public.ledger_compose(numeric, numeric, integer, numeric, integer, integer, integer),
  public.ledger_effective_rows(uuid, text, numeric, integer, integer)
  to authenticated;

-- 7. update_expense (#12's body; signature, grants and hash unchanged).
-- Only the rate step changes (see its comment), plus:
-- - a row kept at an earlier epoch must convert to a non-zero amount in
--   the current currency, within the transaction bound;
-- - the result adds fx_quote_ccy, fx_epoch and
--   effective_group_amount_minor (the amount in the current currency).
create or replace function public.update_expense(
  p_group_id uuid,
  p_expense_id uuid,
  p_expected_version integer,
  p_request_id uuid,
  p_amount_minor text,
  p_currency text,
  p_payer_member_id uuid,
  p_participant_ids uuid[],
  p_occurred_on date,
  p_category_id uuid,
  p_description text,
  p_notes text default null,
  p_split_type text default null,
  p_split_values text[] default null,
  p_manual_rate text default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  uid uuid := auth.uid();
  v_description text;
  v_notes text;
  participants uuid[];
  amount bigint;
  manual numeric;
  hash text;
  replay jsonb;
  cur public.expenses;
  on_it uuid[];
  grp record;
  fx record;
  epoch integer;
  quote text;
  effective numeric;
  parts money.allocation_part[];
  group_amount bigint;
  new_version integer;
  revision bigint;
  result jsonb;
  v_split_type text := coalesce(p_split_type, 'equal');
  w_members uuid[];
  w_weights bigint[];
  w_inputs numeric[];
begin
  if uid is null then
    raise exception 'NOT_AUTHENTICATED' using errcode = '42501';
  end if;

  -- 1. Shape, as save_expense.
  if coalesce(array_ndims(p_participant_ids), 1) <> 1 then
    raise exception 'PARTICIPANTS_INVALID' using errcode = '22023',
      detail = 'not a flat list';
  end if;
  if p_group_id is null or p_expense_id is null
     or p_expected_version is null or p_request_id is null
     or p_amount_minor is null or p_currency is null
     or p_payer_member_id is null or p_participant_ids is null
     or p_occurred_on is null or p_category_id is null
     or p_description is null
     or array_position(p_participant_ids, null) is not null then
    raise exception 'NULL_INPUT' using errcode = '22004';
  end if;
  if p_amount_minor collate "C" !~ '^[1-9][0-9]{0,14}$' then
    raise exception 'INVALID_AMOUNT' using errcode = '22023';
  end if;
  amount := p_amount_minor::bigint;
  if p_currency collate "C" !~ '^[A-Z]{3}$' then
    raise exception 'UNSUPPORTED_CURRENCY' using errcode = '22023';
  end if;
  v_description := public.trim_ws(p_description);
  if char_length(v_description) not between 1 and 120 then
    raise exception 'DESCRIPTION_INVALID' using errcode = '22023';
  end if;
  v_notes := nullif(public.trim_ws(p_notes), '');
  if char_length(v_notes) > 1000 then
    raise exception 'NOTES_INVALID' using errcode = '22023';
  end if;
  if not isfinite(p_occurred_on)
     or p_occurred_on < date '0001-01-01'
     or p_occurred_on > (now() at time zone 'UTC')::date + 1 then
    raise exception 'DATE_OUT_OF_RANGE' using errcode = '22023';
  end if;
  if cardinality(p_participant_ids) not between 1 and 20 then
    raise exception 'PARTICIPANTS_INVALID' using errcode = '22023',
      detail = 'count';
  end if;
  select array_agg(distinct x order by x) into participants
    from unnest(p_participant_ids) as x;
  if cardinality(participants) <> cardinality(p_participant_ids) then
    raise exception 'PARTICIPANTS_INVALID' using errcode = '22023',
      detail = 'duplicate';
  end if;
  select array_agg(w.member_id order by w.member_id),
         array_agg(w.weight order by w.member_id),
         array_agg(w.input_value order by w.member_id)
    into w_members, w_weights, w_inputs
    from public.split_weights(v_split_type, p_split_values, p_participant_ids,
                              amount, p_currency) as w;
  if p_manual_rate is not null then
    manual := money.parse_manual_rate(p_manual_rate);
  end if;

  -- 2. Lock, 3. membership, 4. receipt.
  perform public.lock_group_ledger(p_group_id);
  perform public.authorize_group(p_group_id, uid, false);
  hash := public.request_hash(jsonb_build_object(
    'op', 'update_expense', 'v', 1, 'actor', uid, 'group', p_group_id,
    'expense', p_expense_id, 'expected_version', p_expected_version,
    'amount', p_amount_minor, 'currency', p_currency,
    'payer', p_payer_member_id, 'participants', to_jsonb(participants),
    'occurred_on', to_char(p_occurred_on, 'YYYY-MM-DD'),
    'category', p_category_id, 'description', v_description,
    'notes', v_notes)
    || case when v_split_type = 'equal' then '{}'::jsonb
            else jsonb_build_object(
                   'split_type', v_split_type,
                   'split_values', (select to_jsonb(array_agg(x::text order by o))
                                      from unnest(w_weights) with ordinality as u(x, o)))
       end
    || case when manual is null then '{}'::jsonb
            else jsonb_build_object('manual_rate', manual::text)
       end);
  replay := public.group_receipt(p_group_id, p_request_id, 'update_expense', hash);
  if replay is not null then
    return replay;
  end if;

  -- 5. The row, then its version.
  select e.* into cur from public.expenses e
   where e.id = p_expense_id and e.group_id = p_group_id
     for update;
  if not found then
    raise exception 'EXPENSE_NOT_FOUND' using errcode = 'PT404';
  end if;
  if cur.version <> p_expected_version then
    raise exception 'VERSION_CONFLICT' using errcode = 'PT409',
      detail = cur.version::text;
  end if;
  -- Omitting the split type on a non-equal expense (an old client) must
  -- not silently rewrite it as equal: only an explicit type changes it.
  if p_split_type is null and cur.split_type <> 'equal' then
    raise exception 'SPLIT_TYPE_NOT_EDITABLE' using errcode = '22023',
      detail = cur.split_type;
  end if;

  -- 6. Checks that read the group.
  select g.default_currency, g.currency_epoch into grp
    from public.groups g where g.id = p_group_id;
  perform money.minor_units(p_currency);  -- UNSUPPORTED_CURRENCY

  -- Removed members: allowed only if already on this expense.
  select array_agg(s.member_id) || cur.payer_member_id into on_it
    from public.expense_splits s where s.expense_id = cur.id;
  if not exists (
    select 1 from public.members m
     where m.group_id = p_group_id and m.id = p_payer_member_id
       and (m.removed_at is null or m.id = any (on_it))
  ) then
    raise exception 'PAYER_NOT_MEMBER' using errcode = '22023';
  end if;
  select array_agg(row(m.id::text, w.weight, m.sort_order)::money.allocation_part
                   order by m.sort_order, m.id)
    into parts
    from public.members m
    join unnest(w_members, w_weights) as w(member_id, weight)
      on w.member_id = m.id
   where m.group_id = p_group_id
     and (m.removed_at is null or m.id = any (on_it));
  if coalesce(cardinality(parts), 0) <> cardinality(participants) then
    raise exception 'PARTICIPANTS_INVALID' using errcode = '22023',
      detail = 'not an active member';
  end if;

  if not exists (
    select 1 from public.categories c
     where c.id = p_category_id
       and (c.group_id is null or c.group_id = p_group_id)
  ) then
    raise exception 'CATEGORY_NOT_IN_GROUP' using errcode = '22023';
  end if;

  -- 7. The rate (#20: rows saved before a rebase too).
  -- - The group's current currency: identity at the current epoch (a
  --   manual rate refused), whatever epoch the row was saved at.
  -- - Foreign, unchanged, no manual rate: the stored rate, source,
  --   provider time, stale flag, quote currency AND epoch are kept, so an
  --   edit of a row saved before a rebase is converted at its own rate into
  --   its own epoch's currency, then composed at read time like any row of
  --   that epoch (story 87 across epochs).
  -- - A manual rate or a changed currency: resolved afresh at the current
  --   epoch, against the current currency.
  if p_currency = cur.currency
     and p_currency <> grp.default_currency
     and manual is null then
    select cur.fx_rate as rate, cur.fx_source as source,
           cur.fx_provider_ts as provider_ts, cur.fx_stale_at_save as stale
      into fx;
    epoch := cur.fx_epoch;
    quote := cur.fx_quote_ccy;
  else
    select * into fx
      from public.fx_write_rate(p_currency, grp.default_currency, manual,
                                clock_timestamp());
    epoch := grp.currency_epoch;
    quote := grp.default_currency;
  end if;

  -- 8. Compute and write. A row kept at an earlier epoch must also fit in
  -- the current currency: not 0 (an edit writes the row anew) and within
  -- the transaction bound (reads never narrow past it).
  group_amount := money.convert(amount,
                                money.require_integer(fx.rate * 1000000000000),
                                1000000000000, p_currency, quote);
  if group_amount = 0 then
    raise exception 'AMOUNT_CONVERTS_TO_ZERO' using errcode = '22023';
  end if;
  if p_currency = grp.default_currency then
    effective := amount;
  else
    effective := public.ledger_compose_current(p_group_id, epoch, group_amount);
  end if;
  if effective = 0 then
    raise exception 'AMOUNT_CONVERTS_TO_ZERO' using errcode = '22023';
  end if;
  if effective > 999999999999999 then
    raise exception 'AMOUNT_OUT_OF_RANGE' using errcode = '22023';
  end if;

  update public.expenses e
     set payer_member_id = p_payer_member_id,
         description = v_description,
         category_id = p_category_id,
         notes = v_notes,
         occurred_on = p_occurred_on,
         amount_minor = amount,
         currency = p_currency,
         fx_rate = fx.rate,
         fx_quote_ccy = quote,
         fx_epoch = epoch,
         fx_source = fx.source,
         fx_provider_ts = fx.provider_ts,
         fx_stale_at_save = fx.stale,
         group_amount_minor = group_amount,
         split_type = v_split_type,
         version = e.version + 1,
         updated_at = now()
   where e.id = cur.id
  returning e.version into new_version;

  delete from public.expense_splits s where s.expense_id = cur.id;
  insert into public.expense_splits
    (expense_id, group_id, member_id, input_value, share_minor, owed_minor)
  select cur.id, p_group_id, a.id::uuid, i.input_value, a.amount_minor,
         o.amount_minor
    from money.allocate(amount, parts, p_payer_member_id::text)
           as a(id, amount_minor)
    join money.allocate(group_amount, parts, p_payer_member_id::text)
           as o(id, amount_minor)
      on o.id = a.id
    join unnest(w_members, w_inputs) as i(member_id, input_value)
      on i.member_id = a.id::uuid;

  revision := public.bump_revision(p_group_id);

  select jsonb_build_object(
           'expense_id', cur.id,
           'replayed', false,
           'version', new_version,
           'ledger_revision', revision::text,
           'currency', p_currency,
           'amount_minor', amount::text,
           'group_amount_minor', group_amount::text,
           'fx_quote_ccy', quote,
           'fx_epoch', epoch,
           'effective_group_amount_minor', effective::text,
           'fx_rate', fx.rate::text,
           'fx_source', fx.source,
           'fx_provider_ts', fx.provider_ts,
           'fx_stale_at_save', fx.stale,
           'shares', jsonb_agg(
             jsonb_build_object(
               'member_id', s.member_id,
               'share_minor', s.share_minor::text,
               'owed_minor', s.owed_minor::text)
             order by m.sort_order, m.id))
    into result
    from public.expense_splits s
    join public.members m on m.group_id = s.group_id and m.id = s.member_id
   where s.expense_id = cur.id;

  insert into public.ledger_receipts
    (group_id, request_id, operation, request_hash, result, created_by)
  values (p_group_id, p_request_id, 'update_expense', hash, result, uid);
  return result;
end
$$;


-- 8. The snapshot: effective amounts (current group currency) in
-- group_amount_minor / owed_minor, the stored ones beside them, each row's
-- quote currency and epoch, the rebase list (newest first) and
-- capabilities.currency_rebase. Body otherwise as 20261216120000.
CREATE OR REPLACE FUNCTION public.get_group_snapshot(p_group_id uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $$
  with eff as materialized (
    select r.kind, r.id, r.member_id, r.amount_minor
      from public.ledger_effective_rows(p_group_id) r
  )
  select jsonb_build_object(
    -- What this database's writes support, so a client gates on it even in
    -- a group with no rows to look at. Absent = false (an older database).
    'capabilities', jsonb_build_object(
      'ledger_edit', true,
      'split_types', jsonb_build_array('equal', 'exact', 'percentage', 'shares'),
      'currency_rebase', true),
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
               'group_amount_minor', x.amount_minor::text,
               'stored_group_amount_minor', e.group_amount_minor::text,
               'fx_rate', e.fx_rate::text,
               'fx_quote_ccy', e.fx_quote_ccy,
               'fx_epoch', e.fx_epoch,
               'fx_source', e.fx_source,
               'fx_provider_ts', e.fx_provider_ts,
               'fx_stale_at_save', e.fx_stale_at_save,
               'split_type', e.split_type,
               'recurring_badge', e.recurring_badge,
               'notes', e.notes,
               'version', e.version,
               'category', jsonb_build_object('name', c.name, 'icon', c.icon))
             order by e.occurred_on desc, e.created_at desc, e.id)
        from public.expenses e
        join eff x on x.kind = 'expense' and x.id = e.id
        left join public.categories c on c.id = e.category_id
       where e.group_id = g.id), '[]'::jsonb),
    'splits', coalesce((
      select jsonb_agg(jsonb_build_object(
               'expense_id', s.expense_id,
               'member_id', s.member_id,
               'input_value', s.input_value::text,
               'share_minor', s.share_minor::text,
               'owed_minor', x.amount_minor::text,
               'stored_owed_minor', s.owed_minor::text)
             order by s.expense_id, m.sort_order, m.id)
        from public.expense_splits s
        join public.members m on m.group_id = s.group_id and m.id = s.member_id
        join eff x on x.kind = 'split' and x.id = s.expense_id
                  and x.member_id = s.member_id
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
               'group_amount_minor', x.amount_minor::text,
               'stored_group_amount_minor', t.group_amount_minor::text,
               'fx_rate', t.fx_rate::text,
               'fx_quote_ccy', t.fx_quote_ccy,
               'fx_epoch', t.fx_epoch,
               'fx_source', t.fx_source,
               'fx_provider_ts', t.fx_provider_ts,
               'fx_stale_at_save', t.fx_stale_at_save,
               'note', t.note)
             order by t.occurred_on desc, t.created_at desc, t.id)
        from public.settlements t
        join eff x on x.kind = 'settlement_out' and x.id = t.id
       where t.group_id = g.id), '[]'::jsonb),
    'rebases', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', r.id,
               'epoch', r.epoch,
               'from_currency', r.from_currency,
               'to_currency', r.to_currency,
               'rate', r.rate::text,
               'rate_source', r.rate_source,
               'snapshot_id', r.snapshot_id::text,
               'provider_updated_at', r.provider_updated_at,
               'stale_at_rebase', r.stale_at_rebase,
               'created_by', r.created_by,
               'created_at', r.created_at,
               'balances', r.balances)
             order by r.epoch desc)
        from public.currency_rebases r where r.group_id = g.id), '[]'::jsonb)
  )
  from public.groups g
  where g.id = p_group_id
$$;

-- 9. What a rebase of p_group_id to p_currency would do now: the rate and
-- every member's net before and after. Shared by the preview and the
-- confirm, so they agree by construction. Internal (the two definers call
-- it as the owner, after their own authorization).
--
-- Refusals, in order: SAME_CURRENCY; REBASE_LIMIT (10 done);
-- REBASE_NOT_NEEDED (no expense or settlement: update_group changes it);
-- the rate (MANUAL_RATE_NOT_ALLOWED while a fresh pair exists;
-- REBASE_PREVIEW_STALE 'rate' when the confirm's p_expected_snapshot is no
-- longer the pair's, or the pair is gone; FX_RATE_REQUIRED with no pair
-- and no manual rate); then REBASE_AMOUNT_OUT_OF_RANGE if any row would
-- land above the transaction bound in the new currency, or any member's
-- paid, owed, settled out, settled in or net would pass bigint (then
-- group_balances could not read the group). The stale-rate check comes
-- before any amount, so a confirm whose rate moved is always "stale",
-- whatever the new rate would do.
--
-- The rate: a manual one (only when the pair is stale or missing), else
-- fx_pair's, stale or not (the stale flag is recorded). p_expected_snapshot
-- is null for the preview and for a manual confirm.
create function public.rebase_plan(
  p_group_id uuid,
  p_currency text,
  p_manual numeric,
  p_expected_snapshot bigint,
  p_now timestamptz
)
returns jsonb
language plpgsql
stable
security invoker
set search_path = ''
as $$
declare
  grp record;
  pair jsonb;
  status text;
  v_rate numeric;
  v_source text;
  v_snapshot bigint;
  v_provider timestamptz;
  v_stale boolean;
  mu_from integer;
  mu_to integer;
  prev_cum numeric;
  balances jsonb;
  total numeric;
  too_large boolean;
begin
  select g.default_currency, g.currency_epoch, g.ledger_revision into grp
    from public.groups g where g.id = p_group_id;
  if p_currency collate "C" = grp.default_currency then
    raise exception 'SAME_CURRENCY' using errcode = '22023';
  end if;
  if grp.currency_epoch >= 10 then
    raise exception 'REBASE_LIMIT' using errcode = 'P0001';
  end if;
  if not exists (select 1 from public.expenses e where e.group_id = p_group_id)
     and not exists (select 1 from public.settlements t
                      where t.group_id = p_group_id) then
    raise exception 'REBASE_NOT_NEEDED' using errcode = '22023';
  end if;

  pair := public.fx_pair(grp.default_currency, p_currency);
  status := case when pair is null then 'missing'
                 else money.fx_rate_status(
                        (pair ->> 'provider_updated_at')::timestamptz,
                        (pair ->> 'next_update_at')::timestamptz, p_now) end;
  if p_manual is not null then
    if status = 'fresh' then
      raise exception 'MANUAL_RATE_NOT_ALLOWED' using errcode = '22023';
    end if;
    v_rate := p_manual;
    v_source := 'manual';
    v_stale := false;
  else
    if p_expected_snapshot is not null
       and (pair is null
            or (pair ->> 'snapshot_id')::bigint <> p_expected_snapshot) then
      raise exception 'REBASE_PREVIEW_STALE' using errcode = '22023',
        detail = 'rate';
    end if;
    if pair is null then
      raise exception 'FX_RATE_REQUIRED' using errcode = '22023';
    end if;
    v_rate := (pair ->> 'rate')::numeric;
    v_source := 'market';
    v_snapshot := (pair ->> 'snapshot_id')::bigint;
    v_provider := (pair ->> 'provider_updated_at')::timestamptz;
    v_stale := status = 'stale';
  end if;

  mu_from := money.minor_units(grp.default_currency);
  mu_to := money.minor_units(p_currency);

  if exists (
    select 1
      from public.ledger_effective_rows(p_group_id, p_currency, v_rate,
                                        mu_from, mu_to) r
     where r.amount_minor > 999999999999999
  ) then
    raise exception 'REBASE_AMOUNT_OUT_OF_RANGE' using errcode = '22023';
  end if;

  -- group_balances' five columns as they would read after the rebase,
  -- each checked against bigint (ledger_amount's bound) before any is
  -- accepted: offsetting rows keep a net small while the gross grows.
  with after as (
    select r.member_id,
           coalesce(sum(r.amount_minor)
                    filter (where r.kind = 'expense'), 0) as paid,
           coalesce(sum(r.amount_minor)
                    filter (where r.kind = 'split'), 0) as owed,
           coalesce(sum(r.amount_minor)
                    filter (where r.kind = 'settlement_out'), 0) as sent,
           coalesce(sum(r.amount_minor)
                    filter (where r.kind = 'settlement_in'), 0) as received
      from public.ledger_effective_rows(p_group_id, p_currency, v_rate,
                                        mu_from, mu_to) r
     group by r.member_id
  ),
  rows_ as (
    select m.id, m.sort_order, b.net_minor as old_net,
           coalesce(a.paid - a.owed + a.sent - a.received, 0) as new_net,
           greatest(a.paid, a.owed, a.sent, a.received) as gross
      from public.members m
      join public.group_balances b
        on b.group_id = p_group_id and b.member_id = m.id
      left join after a on a.member_id = m.id
     where m.group_id = p_group_id
  )
  select jsonb_agg(jsonb_build_object(
           'member_id', x.id,
           'old_net_minor', x.old_net::text,
           'new_net_minor', x.new_net::text,
           'reopened', x.old_net = 0 and x.new_net <> 0)
         order by x.sort_order, x.id),
         sum(x.new_net),
         coalesce(bool_or(x.gross > 9223372036854775807
                          or abs(x.new_net) > 9223372036854775807), false)
    into balances, total, too_large
    from rows_ x;
  if too_large then
    raise exception 'REBASE_AMOUNT_OUT_OF_RANGE' using errcode = '22023';
  end if;
  -- Each expense and settlement nets to zero by construction; a non-zero
  -- group is a bug, never a domain error.
  if total is distinct from 0 then
    raise exception 'rebase_plan: group not zero-sum (%)', total
      using errcode = 'XX000';
  end if;

  select r.cum_num into prev_cum from public.currency_rebases r
   where r.group_id = p_group_id and r.epoch = grp.currency_epoch;

  return jsonb_build_object(
    'group_id', p_group_id,
    'ledger_revision', grp.ledger_revision::text,
    'epoch', grp.currency_epoch + 1,
    'rebases_left', 10 - grp.currency_epoch - 1,
    'from_currency', grp.default_currency,
    'to_currency', p_currency,
    'from_minor_units', mu_from,
    'to_minor_units', mu_to,
    'rate', v_rate::text,
    'rate_source', v_source,
    'snapshot_id', v_snapshot::text,
    'provider_updated_at', v_provider,
    'stale', v_stale,
    'cum_num', (coalesce(prev_cum, 1)
                * money.require_integer(v_rate * 1000000000000))::text,
    'balances', coalesce(balances, '[]'::jsonb),
    'reopened', coalesce((select jsonb_agg(b -> 'member_id')
                            from jsonb_array_elements(balances) b
                           where (b ->> 'reopened')::boolean), '[]'::jsonb));
end
$$;

-- 10. The preview (owner only, read-only, no lock): rebase_plan's answer
-- without the internals. The owner confirms with its ledger_revision and
-- snapshot_id (or the same manual rate).
create function public.preview_currency_rebase(
  p_group_id uuid,
  p_currency text,
  p_manual_rate text default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  uid uuid := auth.uid();
  manual numeric;
begin
  if uid is null then
    raise exception 'NOT_AUTHENTICATED' using errcode = '42501';
  end if;
  if p_group_id is null or p_currency is null then
    raise exception 'NULL_INPUT' using errcode = '22004';
  end if;
  perform public.clean_currency(p_currency);
  if p_manual_rate is not null then
    manual := money.parse_manual_rate(p_manual_rate);
  end if;
  perform public.authorize_group(p_group_id, uid, true);
  return public.rebase_plan(p_group_id, p_currency, manual, null,
                            clock_timestamp())
         - 'from_minor_units' - 'to_minor_units' - 'cum_num';
end
$$;

-- 11. The confirm. Ledger-write rules (docs/ledger-writes.md): arguments,
-- the group lock, owner, receipt, then:
-- - p_expected_revision is the preview's ledger_revision. Any write since
--   (an expense, a settlement, an edit, another rebase) makes the preview
--   stale: REBASE_PREVIEW_STALE, detail 'revision'.
-- - A market preview names its snapshot (p_snapshot_id). If the pair now
--   comes from another snapshot, the rate the owner saw is gone:
--   REBASE_PREVIEW_STALE, detail 'rate'. Snapshots are append-only, so
--   the same snapshot is the same rate.
-- - A manual preview sends the same p_manual_rate and no snapshot.
-- Then the plan is the preview's, recomputed under the lock: it is
-- written to the audit list, and the group moves to the new currency and
-- epoch. Stored rows are not touched.
create function public.rebase_group_currency(
  p_group_id uuid,
  p_request_id uuid,
  p_currency text,
  p_expected_revision text,
  p_snapshot_id bigint default null,
  p_manual_rate text default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  uid uuid := auth.uid();
  manual numeric;
  hash text;
  replay jsonb;
  plan jsonb;
  rid uuid;
  revision bigint;
  result jsonb;
begin
  if uid is null then
    raise exception 'NOT_AUTHENTICATED' using errcode = '42501';
  end if;
  if p_group_id is null or p_request_id is null or p_currency is null
     or p_expected_revision is null then
    raise exception 'NULL_INPUT' using errcode = '22004';
  end if;
  if p_expected_revision collate "C" !~ '^(0|[1-9][0-9]{0,18})$' then
    raise exception 'REVISION_INVALID' using errcode = '22023';
  end if;
  perform public.clean_currency(p_currency);
  if p_manual_rate is not null then
    manual := money.parse_manual_rate(p_manual_rate);
  end if;
  -- Exactly one rate reference: the snapshot (market) or the manual rate.
  if (manual is null) = (p_snapshot_id is null) then
    raise exception 'REBASE_RATE_INVALID' using errcode = '22023';
  end if;

  perform public.lock_group_ledger(p_group_id);
  perform public.authorize_group(p_group_id, uid, true);

  hash := public.request_hash(jsonb_build_object(
    'op', 'rebase_group_currency', 'v', 1, 'actor', uid,
    'group', p_group_id, 'currency', p_currency,
    'expected_revision', p_expected_revision,
    'snapshot', p_snapshot_id::text, 'manual_rate', manual::text));
  replay := public.group_receipt(p_group_id, p_request_id,
                                 'rebase_group_currency', hash);
  if replay is not null then
    return replay;
  end if;

  if (select g.ledger_revision from public.groups g where g.id = p_group_id)
     <> p_expected_revision::numeric then
    raise exception 'REBASE_PREVIEW_STALE' using errcode = '22023',
      detail = 'revision';
  end if;

  -- A market confirm's snapshot is checked inside the plan, right after
  -- the pair is resolved and before any amount (REBASE_PREVIEW_STALE
  -- 'rate').
  plan := public.rebase_plan(p_group_id, p_currency, manual, p_snapshot_id,
                             clock_timestamp());

  insert into public.currency_rebases
    (group_id, epoch, from_currency, to_currency, from_minor_units,
     to_minor_units, rate, rate_source, snapshot_id, provider_updated_at,
     stale_at_rebase, cum_num, revision_before, balances, created_by)
  values
    (p_group_id, (plan ->> 'epoch')::integer, plan ->> 'from_currency',
     p_currency, (plan ->> 'from_minor_units')::integer,
     (plan ->> 'to_minor_units')::integer, (plan ->> 'rate')::numeric,
     plan ->> 'rate_source', (plan ->> 'snapshot_id')::bigint,
     (plan ->> 'provider_updated_at')::timestamptz,
     (plan ->> 'stale')::boolean, (plan ->> 'cum_num')::numeric,
     p_expected_revision::bigint, plan -> 'balances', uid)
  returning id into rid;

  update public.groups g
     set default_currency = p_currency,
         currency_epoch = (plan ->> 'epoch')::integer
   where g.id = p_group_id;
  revision := public.bump_revision(p_group_id);

  result := (plan - 'from_minor_units' - 'to_minor_units' - 'cum_num'
                  - 'ledger_revision')
            || jsonb_build_object('rebase_id', rid, 'replayed', false,
                                  'ledger_revision', revision::text);
  insert into public.ledger_receipts
    (group_id, request_id, operation, request_hash, result, created_by)
  values (p_group_id, p_request_id, 'rebase_group_currency', hash, result, uid);
  return result;
end
$$;

revoke all on function
  public.rebase_plan(uuid, text, numeric, bigint, timestamptz),
  public.preview_currency_rebase(uuid, text, text),
  public.rebase_group_currency(uuid, uuid, text, text, bigint, text)
  from public, anon, authenticated, service_role;
grant execute on function
  public.preview_currency_rebase(uuid, text, text),
  public.rebase_group_currency(uuid, uuid, text, text, bigint, text)
  to authenticated;

notify pgrst, 'reload schema';
