-- #12, step 3: foreign currencies in the write RPCs (docs/fx.md §3, §5–6).
-- save_expense, update_expense and record_settlement take a foreign
-- currency at the cached market rate (fx_pair, the preview's own read
-- path) or at a rate the member typed (p_manual_rate), and store beside
-- the rate whether that market pair was stale when it was used.
--
-- Objects:
-- - expenses / settlements .fx_stale_at_save: the policy verdict at save
--   time, stored, never recomputed (fx.md §5);
-- - money.fx_rate_status: the SQL twin of lib/fx/policy.ts rateStatus;
-- - money.parse_manual_rate: the manual-entry grammar (lib/fx/manual.ts
--   validateManualRate), canonical numeric out;
-- - money.convert_exact: money.convert's formula without its range check,
--   for the settlement search;
-- - money.max_original: the largest payment that fits a cap (fx.md §6);
-- - public.fx_write_rate: the resolution order (identity, manual, market,
--   else FX_RATE_REQUIRED), internal;
-- - the three RPCs, with p_manual_rate text default null as a new last
--   argument (a new signature: the old ones are dropped, grants restated);
-- - get_group_snapshot: each row's fx source, provider time and stale
--   flag, for the details view (the UI PR reads them).
--
-- Deploy window: the app deployed before this migration calls all three
-- by name without p_manual_rate; the default keeps those calls meaning
-- what they meant, and their request hashes are byte-identical to before
-- (manual_rate is hashed only when given), so an unconfirmed retry from
-- before the deploy still replays.
--
-- Rates: a stored rate has at most 12 decimals, so it is the integer
-- rate × 10^12 over 10^12, which is what money.convert takes. That integer
-- is made by MULTIPLYING (exact), never by dividing: numeric division
-- keeps only about 16 significant digits.

-- 1. The stale-at-save flag. Only a market rate from a snapshot can be
-- stale: identity, manual and seed rates are never flagged. The column
-- has a constant default, so adding it rewrites nothing. The checks are
-- added NOT VALID (no scan under the ACCESS EXCLUSIVE lock) and validated
-- by the next migration, in its own transaction, under SHARE UPDATE
-- EXCLUSIVE, which lets reads and writes go on.
alter table public.expenses
  add column fx_stale_at_save boolean not null default false,
  add constraint expenses_fx_stale_at_save_market
    check (not fx_stale_at_save
           or (fx_source = 'market' and fx_provider_ts is not null))
    not valid;
alter table public.settlements
  add column fx_stale_at_save boolean not null default false,
  add constraint settlements_fx_stale_at_save_market
    check (not fx_stale_at_save
           or (fx_source = 'market' and fx_provider_ts is not null))
    not valid;

-- 2. lib/fx/policy.ts rateStatus, on whatever clock the caller passes:
-- 'missing' (no snapshot: both times NULL), 'fresh' or 'stale'.
-- - The next update is trusted only up to updated + 25 h
--   (MAX_UPDATE_INTERVAL_MS).
-- - A provider time more than 5 minutes ahead of `at` (MAX_CLOCK_SKEW_MS)
--   is untrusted: stale.
-- - Fresh while at < next + 3 h (STALE_GRACE_MS).
-- TS throws a RangeError for an invalid Date; here a non-finite time is
-- INVALID_TIME and a half-missing snapshot is NULL_INPUT. The constants
-- are pinned by test/db/fx-writes.test.ts's differential test.
create function money.fx_rate_status(
  provider_updated_at timestamptz,
  next_update_at timestamptz,
  at timestamptz
)
returns text
language plpgsql
immutable
security invoker
set search_path = ''
as $$
declare
  trusted_next timestamptz;
begin
  if at is null then
    raise exception 'NULL_INPUT' using errcode = '22004';
  end if;
  if not isfinite(at) then
    raise exception 'INVALID_TIME' using errcode = '22023';
  end if;
  if provider_updated_at is null and next_update_at is null then
    return 'missing';
  end if;
  if provider_updated_at is null or next_update_at is null then
    raise exception 'NULL_INPUT' using errcode = '22004';
  end if;
  if not isfinite(provider_updated_at) or not isfinite(next_update_at) then
    raise exception 'INVALID_TIME' using errcode = '22023';
  end if;
  if provider_updated_at > at + interval '5 minutes' then
    return 'stale';
  end if;
  trusted_next := least(next_update_at,
                        provider_updated_at + interval '25 hours');
  return case when at < trusted_next + interval '3 hours'
              then 'fresh' else 'stale' end;
end
$$;

-- 3. A typed rate, by the manual-entry rule (fx.md §3, decided by Avi):
-- the same checks as lib/fx/manual.ts validateManualRate (parseRate over
-- parseDecimal), in the same order, so the form and the RPC refuse the
-- same strings. MANUAL_RATE_INVALID, detail = the TS code:
-- - TOO_LONG: over 24 characters;
-- - INVALID_DECIMAL: not [-]digits[.digits] ("0.5"; ".5", "5.", "+1",
--   "1e3" and spaces are refused);
-- - TOO_MANY_DECIMALS: over 12;
-- - NEGATIVE_NOT_ALLOWED: a negative non-zero value;
-- - TOO_LONG: over 9 characters before the point (so < 1e9);
-- - RATE_NOT_POSITIVE: zero.
-- Returns the canonical value (no leading or trailing zeros): "0.50" and
-- "0.5" are the same rate, and hash the same.
create function money.parse_manual_rate(input text)
returns numeric
language plpgsql
immutable
security invoker
set search_path = ''
as $$
declare
  m text[];
  magnitude numeric;
begin
  if input is null then
    raise exception 'NULL_INPUT' using errcode = '22004';
  end if;
  if char_length(input) > 24 then
    raise exception 'MANUAL_RATE_INVALID' using errcode = '22023',
      detail = 'TOO_LONG';
  end if;
  m := regexp_match(input collate "C", '^(-?)([0-9]+)(?:\.([0-9]+))?$');
  if m is null then
    raise exception 'MANUAL_RATE_INVALID' using errcode = '22023',
      detail = 'INVALID_DECIMAL';
  end if;
  if char_length(coalesce(m[3], '')) > 12 then
    raise exception 'MANUAL_RATE_INVALID' using errcode = '22023',
      detail = 'TOO_MANY_DECIMALS';
  end if;
  magnitude := (m[2] || coalesce(m[3], ''))::numeric;
  if m[1] = '-' and magnitude <> 0 then
    raise exception 'MANUAL_RATE_INVALID' using errcode = '22023',
      detail = 'NEGATIVE_NOT_ALLOWED';
  end if;
  if char_length(m[1] || m[2]) > 9 then
    raise exception 'MANUAL_RATE_INVALID' using errcode = '22023',
      detail = 'TOO_LONG';
  end if;
  if magnitude = 0 then
    raise exception 'MANUAL_RATE_INVALID' using errcode = '22023',
      detail = 'RATE_NOT_POSITIVE';
  end if;
  return trim_scale((m[2] || coalesce('.' || m[3], ''))::numeric);
end
$$;

-- 4. money.convert's formula (rate_num / rate_den, minor-unit factor,
-- rounded once, half-even) WITHOUT its transaction-range check on the
-- amount or the result: amount_minor is any integer >= 0. For the
-- settlement search, where a too-large payment must simply not fit
-- instead of raising. Within range it equals money.convert (a property in
-- test/db/fx-writes.test.ts).
create function money.convert_exact(
  amount_minor numeric,
  rate_num numeric,
  rate_den numeric,
  from_currency text,
  to_currency text
)
returns numeric
language plpgsql
immutable
security invoker
set search_path = ''
as $$
declare
  diff integer;
begin
  if amount_minor is null or rate_num is null or rate_den is null
     or from_currency is null or to_currency is null then
    raise exception 'NULL_INPUT' using errcode = '22004';
  end if;
  perform money.require_integer(amount_minor);
  if amount_minor < 0 then
    raise exception 'NEGATIVE_NOT_ALLOWED' using errcode = '22023';
  end if;
  if rate_num = 'NaN'::numeric or rate_den = 'NaN'::numeric
     or rate_num <= 0 or rate_den <= 0
     or rate_num = 'Infinity'::numeric or rate_den = 'Infinity'::numeric
     or rate_num <> trunc(rate_num) or rate_den <> trunc(rate_den) then
    raise exception 'RATE_NOT_POSITIVE' using errcode = '22023';
  end if;
  diff := money.minor_units(to_currency) - money.minor_units(from_currency);
  if diff >= 0 then
    return money.round_half_even(
      amount_minor * rate_num * trunc(10::numeric ^ diff), rate_den);
  end if;
  return money.round_half_even(
    amount_minor * rate_num, rate_den * trunc(10::numeric ^ (-diff)));
end
$$;

-- 5. fx.md §6: the largest payment x (payment-currency minor units) with
-- 1 <= x <= 999,999,999,999,999 and convert_exact(x) <= cap, or 0 when
-- even x = 1 converts above the cap. No closed form: floor(cap / rate) is
-- wrong near ties (rate 0.01, cap 2: x = 250 converts to 2.5 → 2, so the
-- max is 250, not 200). convert_exact is non-decreasing in x, so an exact
-- binary search over [0, 10^15 − 1] finds it: the interval halves each
-- step, so at most ⌈log2 10^15⌉ = 50 steps. A 51st is a bug (an invariant
-- break, XX000), never a domain error, so a broken loop fails fast.
-- The caller decides NO_PAYMENT_FITS: the result is 0, or converts to 0.
create function money.max_original(
  cap bigint,
  rate_num numeric,
  rate_den numeric,
  from_currency text,
  to_currency text
)
returns bigint
language plpgsql
immutable
security invoker
set search_path = ''
as $$
declare
  lo numeric := 0;
  hi numeric := 999999999999999;
  mid numeric;
  steps integer := 0;
begin
  if cap is null then
    raise exception 'NULL_INPUT' using errcode = '22004';
  end if;
  if cap < 0 or cap > 999999999999999 then
    raise exception 'AMOUNT_OUT_OF_RANGE' using errcode = '22023';
  end if;
  -- Invariant: convert_exact(lo) <= cap (true for lo = 0), and every
  -- x > hi converts above it.
  while lo < hi loop
    steps := steps + 1;
    if steps > 50 then
      raise exception 'max_original: no convergence in 50 steps'
        using errcode = 'XX000';
    end if;
    mid := div(lo + hi + 1, 2);
    if money.convert_exact(mid, rate_num, rate_den, from_currency,
                           to_currency) <= cap then
      lo := mid;
    else
      hi := mid - 1;
    end if;
  end loop;
  return lo::bigint;
end
$$;

revoke all on function
  money.fx_rate_status(timestamptz, timestamptz, timestamptz),
  money.parse_manual_rate(text),
  money.convert_exact(numeric, numeric, numeric, text, text),
  money.max_original(bigint, numeric, numeric, text, text)
  from public, anon, authenticated, service_role;

-- 6. The rate a NEW write uses for 1 p_from = rate p_to (fx.md §5,
-- Resolution), with p_manual already parsed (money.parse_manual_rate):
-- 1. p_from = p_to: rate 1, source market, no provider time. A manual
--    rate is refused (FX_RATE_NOT_ALLOWED).
-- 2. A manual rate: source manual, no provider time. The cache is never
--    read, let alone written.
-- 3. fx_pair has the pair: source market, its provider time, and whether
--    it was stale at p_now (money.fx_rate_status). A stale pair is still
--    used.
-- 4. Otherwise FX_RATE_REQUIRED.
-- Internal (no EXECUTE for any API role); the RPCs call it as the owner.
create function public.fx_write_rate(
  p_from text,
  p_to text,
  p_manual numeric,
  p_now timestamptz,
  out rate numeric,
  out source text,
  out provider_ts timestamptz,
  out stale boolean
)
language plpgsql
stable
security invoker
set search_path = ''
as $$
declare
  v_pair jsonb;
  v_next timestamptz;
begin
  if p_from is null or p_to is null or p_now is null then
    raise exception 'NULL_INPUT' using errcode = '22004';
  end if;
  if p_from collate "C" = p_to then
    if p_manual is not null then
      raise exception 'FX_RATE_NOT_ALLOWED' using errcode = '22023';
    end if;
    rate := 1;
    source := 'market';
    provider_ts := null;
    stale := false;
    return;
  end if;
  if p_manual is not null then
    rate := p_manual;
    source := 'manual';
    provider_ts := null;
    stale := false;
    return;
  end if;
  v_pair := public.fx_pair(p_from, p_to);
  if v_pair is null then
    raise exception 'FX_RATE_REQUIRED' using errcode = '22023';
  end if;
  rate := (v_pair ->> 'rate')::numeric;
  source := 'market';
  provider_ts := (v_pair ->> 'provider_updated_at')::timestamptz;
  v_next := (v_pair ->> 'next_update_at')::timestamptz;
  stale := money.fx_rate_status(provider_ts, v_next, p_now) = 'stale';
end
$$;
revoke all on function
  public.fx_write_rate(text, text, numeric, timestamptz)
  from public, anon, authenticated, service_role;

drop function public.save_expense(uuid, uuid, text, text, uuid, uuid[], date, uuid, text, text, text, text[]);
drop function public.update_expense(uuid, uuid, integer, uuid, text, text, uuid, uuid[], date, uuid, text, text, text, text[]);
drop function public.record_settlement(uuid, uuid, uuid, uuid, text, text, date, text);

-- 7. save_expense (#10's body, plus):
-- - p_manual_rate, parsed with the arguments (before the lock);
-- - its canonical text in the request hash, only when given;
-- - the rate resolved after the receipt lookup and the group checks, so a
--   replay returns the stored result whatever the cache holds now;
-- - AMOUNT_CONVERTS_TO_ZERO for a positive amount that converts to 0;
-- - fx_stale_at_save stored; the result carries the authoritative rate.
create function public.save_expense(
  p_group_id uuid,
  p_request_id uuid,
  p_amount_minor text,
  p_currency text,
  p_payer_member_id uuid,
  p_participant_ids uuid[],
  p_occurred_on date,
  p_category_id uuid,
  p_description text,
  p_notes text default null,
  p_split_type text default 'equal',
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
  description text;
  notes text;
  participants uuid[];
  amount bigint;
  manual numeric;
  grp record;
  request jsonb;
  hash text;
  receipt record;
  n integer;
  parts money.allocation_part[];
  fx record;
  group_amount bigint;
  eid uuid;
  revision bigint;
  result jsonb;
  w_members uuid[];
  w_weights bigint[];
  w_inputs numeric[];
begin
  if uid is null then
    raise exception 'NOT_AUTHENTICATED' using errcode = '42501';
  end if;

  -- 1. Shape. A nested participant array first: array_position (below)
  -- raises a raw 0A000 on one. Then NULLs: SQL's three-valued logic would
  -- let a NULL slip past the comparisons below.
  if coalesce(array_ndims(p_participant_ids), 1) <> 1 then
    raise exception 'PARTICIPANTS_INVALID' using errcode = '22023',
      detail = 'not a flat list';
  end if;
  if p_group_id is null or p_request_id is null or p_amount_minor is null
     or p_currency is null or p_payer_member_id is null
     or p_participant_ids is null or p_occurred_on is null
     or p_category_id is null or p_description is null
     or array_position(p_participant_ids, null) is not null then
    raise exception 'NULL_INPUT' using errcode = '22004';
  end if;

  -- 1 .. 999,999,999,999,999 (money's transaction bound), digits only.
  if p_amount_minor collate "C" !~ '^[1-9][0-9]{0,14}$' then
    raise exception 'INVALID_AMOUNT' using errcode = '22023';
  end if;
  amount := p_amount_minor::bigint;

  if p_currency collate "C" !~ '^[A-Z]{3}$' then
    raise exception 'UNSUPPORTED_CURRENCY' using errcode = '22023';
  end if;

  description := public.trim_ws(p_description);
  if char_length(description) not between 1 and 120 then
    raise exception 'DESCRIPTION_INVALID' using errcode = '22023';
  end if;
  notes := nullif(public.trim_ws(p_notes), '');
  if char_length(notes) > 1000 then
    raise exception 'NOTES_INVALID' using errcode = '22023';
  end if;

  if not isfinite(p_occurred_on)
     or p_occurred_on < date '0001-01-01'
     or p_occurred_on > (now() at time zone 'UTC')::date + 1 then
    raise exception 'DATE_OUT_OF_RANGE' using errcode = '22023';
  end if;

  -- 1 .. 20 (a group's member limit), no duplicates.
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

  -- The split (#10): weights per participant, sorted by member id, or the
  -- contract's refusal.
  select array_agg(w.member_id order by w.member_id),
         array_agg(w.weight order by w.member_id),
         array_agg(w.input_value order by w.member_id)
    into w_members, w_weights, w_inputs
    from public.split_weights(p_split_type, p_split_values, p_participant_ids,
                              amount, p_currency) as w;

  -- The manual rate's grammar (MANUAL_RATE_INVALID), canonical.
  if p_manual_rate is not null then
    manual := money.parse_manual_rate(p_manual_rate);
  end if;

  -- 2. The group lock.
  perform public.lock_group_ledger(p_group_id);

  -- 3. Authorization, after the lock.
  if not exists (
    select 1 from public.members m
     where m.group_id = p_group_id and m.user_id = uid
       and m.removed_at is null
  ) then
    raise exception 'NOT_A_MEMBER' using errcode = '42501';
  end if;

  -- 4. Idempotency. Without a manual rate the request is byte-identical
  -- to #10's, so older receipts still match.
  request := jsonb_build_object(
    'op', 'save_expense',
    'v', 1,
    'actor', uid,
    'group', p_group_id,
    'amount', p_amount_minor,
    'currency', p_currency,
    'payer', p_payer_member_id,
    'participants', to_jsonb(participants),
    'occurred_on', to_char(p_occurred_on, 'YYYY-MM-DD'),
    'category', p_category_id,
    'description', description,
    'notes', notes
  ) || case when p_split_type = 'equal' then '{}'::jsonb
            else jsonb_build_object(
                   'split_type', p_split_type,
                   'split_values', (select to_jsonb(array_agg(x::text order by o))
                                      from unnest(w_weights) with ordinality as u(x, o)))
       end
    || case when manual is null then '{}'::jsonb
            else jsonb_build_object('manual_rate', manual::text)
       end;
  hash := public.request_hash(request);

  select r.operation, r.request_hash, r.result into receipt
    from public.ledger_receipts r
   where r.group_id = p_group_id and r.request_id = p_request_id;
  if found then
    if receipt.operation = 'save_expense' and receipt.request_hash = hash then
      return receipt.result || jsonb_build_object('replayed', true);
    end if;
    raise exception 'IDEMPOTENCY_CONFLICT' using errcode = '23505';
  end if;

  -- 5. Checks that read the group.
  select g.default_currency, g.currency_epoch into grp
    from public.groups g where g.id = p_group_id;
  perform money.minor_units(p_currency);  -- UNSUPPORTED_CURRENCY

  if not exists (
    select 1 from public.members m
     where m.group_id = p_group_id and m.id = p_payer_member_id
       and m.removed_at is null
  ) then
    raise exception 'PAYER_NOT_MEMBER' using errcode = '22023';
  end if;

  select array_agg(row(m.id::text, w.weight, m.sort_order)::money.allocation_part
                   order by m.sort_order, m.id)
    into parts
    from public.members m
    join unnest(w_members, w_weights) as w(member_id, weight)
      on w.member_id = m.id
   where m.group_id = p_group_id and m.removed_at is null;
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

  select count(*) into n from public.expenses e where e.group_id = p_group_id;
  if n >= 1000 then
    raise exception 'EXPENSE_LIMIT' using errcode = 'P0001';
  end if;

  -- 6. The rate, judged on the clock once the lock is held.
  select * into fx
    from public.fx_write_rate(p_currency, grp.default_currency, manual,
                              clock_timestamp());

  -- 7. Convert once, then allocate both totals by the same weights.
  group_amount := money.convert(amount,
                                money.require_integer(fx.rate * 1000000000000),
                                1000000000000, p_currency,
                                grp.default_currency);
  if group_amount = 0 then
    raise exception 'AMOUNT_CONVERTS_TO_ZERO' using errcode = '22023';
  end if;

  insert into public.expenses
    (group_id, payer_member_id, description, category_id, notes,
     occurred_on, amount_minor, currency, fx_rate, fx_quote_ccy, fx_epoch,
     fx_source, fx_provider_ts, fx_stale_at_save, group_amount_minor,
     split_type, client_request_id, request_hash, created_by)
  values
    (p_group_id, p_payer_member_id, description, p_category_id, notes,
     p_occurred_on, amount, p_currency, fx.rate, grp.default_currency,
     grp.currency_epoch, fx.source, fx.provider_ts, fx.stale, group_amount,
     p_split_type, p_request_id, hash, uid)
  returning id into eid;

  insert into public.expense_splits
    (expense_id, group_id, member_id, input_value, share_minor, owed_minor)
  select eid, p_group_id, a.id::uuid, i.input_value, a.amount_minor,
         o.amount_minor
    from money.allocate(amount, parts, p_payer_member_id::text)
           with ordinality as a(id, amount_minor, ord)
    join money.allocate(group_amount, parts, p_payer_member_id::text)
           as o(id, amount_minor)
      on o.id = a.id
    join unnest(w_members, w_inputs) as i(member_id, input_value)
      on i.member_id = a.id::uuid;

  update public.groups g set ledger_revision = g.ledger_revision + 1
   where g.id = p_group_id
  returning g.ledger_revision into revision;

  select jsonb_build_object(
           'expense_id', eid,
           'replayed', false,
           'ledger_revision', revision::text,
           'currency', p_currency,
           'amount_minor', amount::text,
           'group_amount_minor', group_amount::text,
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
   where s.expense_id = eid;

  insert into public.ledger_receipts
    (group_id, request_id, operation, request_hash, result, created_by)
  values (p_group_id, p_request_id, 'save_expense', hash, result, uid);

  return result;
end
$$;

-- 8. update_expense (#10's body). The rate (fx.md §5, Edits):
-- - currency unchanged and it is the group currency: rate 1; a manual
--   rate is refused (FX_RATE_NOT_ALLOWED);
-- - currency unchanged and foreign: the stored rate, source, provider
--   time, stale flag and epoch are all kept, whatever the cache holds
--   (story 87). A manual rate replaces them (manual, not stale);
-- - currency changed: resolved afresh, as for a new expense (story 88);
-- - currency unchanged but the row was saved against another group
--   currency (a #20 rebase; none exist yet): FX_RATE_REQUIRED, as before
--   this migration, so no edit reprices a historical row until #20
--   defines cross-epoch edits (GPT review of #137).
-- AMOUNT_CONVERTS_TO_ZERO as for a new expense: an edit writes the row
-- anew.
create function public.update_expense(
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

  -- 7. The rate. An unchanged currency saved against another group
  -- currency keeps #11's refusal (see above).
  if p_currency = cur.currency
     and cur.fx_quote_ccy <> grp.default_currency then
    raise exception 'FX_RATE_REQUIRED' using errcode = '22023';
  end if;
  if p_currency = cur.currency
     and cur.fx_quote_ccy = grp.default_currency
     and p_currency <> grp.default_currency
     and manual is null then
    -- Foreign and unchanged: the snapshot taken when it was saved.
    select cur.fx_rate as rate, cur.fx_source as source,
           cur.fx_provider_ts as provider_ts, cur.fx_stale_at_save as stale
      into fx;
    epoch := cur.fx_epoch;
  else
    -- Identity (a manual rate refused), manual, or a fresh market rate.
    select * into fx
      from public.fx_write_rate(p_currency, grp.default_currency, manual,
                                clock_timestamp());
    epoch := grp.currency_epoch;
  end if;

  -- 8. Compute and write.
  group_amount := money.convert(amount,
                                money.require_integer(fx.rate * 1000000000000),
                                1000000000000, p_currency,
                                grp.default_currency);
  if group_amount = 0 then
    raise exception 'AMOUNT_CONVERTS_TO_ZERO' using errcode = '22023';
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
         fx_quote_ccy = grp.default_currency,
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

-- 9. record_settlement (#71's body, plus). The cap (fx.md §6) is in the
-- group currency: min(|payer net|, recipient net, 999,999,999,999,999),
-- since one settlement is one transaction and nets aggregate past it.
-- - A payment that converts to 0 is AMOUNT_CONVERTS_TO_ZERO.
-- - One that converts above the cap is AMOUNT_EXCEEDS_BALANCE with
--   detail = the largest payment that fits, IN THE PAYMENT'S CURRENCY
--   (money.max_original). For a group-currency payment that is the cap,
--   as before.
-- - NO_PAYMENT_FITS when no positive payment converts to a positive
--   amount within the cap.
create function public.record_settlement(
  p_group_id uuid,
  p_request_id uuid,
  p_from_member uuid,
  p_to_member uuid,
  p_amount_minor text,
  p_currency text,
  p_occurred_on date,
  p_note text default null,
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
  note text;
  amount bigint;
  manual numeric;
  grp record;
  request jsonb;
  hash text;
  receipt record;
  from_net bigint;
  to_net bigint;
  cap bigint;
  fx record;
  rate_num numeric;
  converted numeric;
  max_x bigint;
  group_amount bigint;
  sid uuid;
  revision bigint;
  result jsonb;
begin
  if uid is null then
    raise exception 'NOT_AUTHENTICATED' using errcode = '42501';
  end if;

  -- 1. Shape. NULLs first: SQL's three-valued logic would let a NULL slip
  -- past the comparisons below.
  if p_group_id is null or p_request_id is null or p_from_member is null
     or p_to_member is null or p_amount_minor is null or p_currency is null
     or p_occurred_on is null then
    raise exception 'NULL_INPUT' using errcode = '22004';
  end if;

  -- 1 .. 999,999,999,999,999 (money's transaction bound), digits only.
  if p_amount_minor collate "C" !~ '^[1-9][0-9]{0,14}$' then
    raise exception 'INVALID_AMOUNT' using errcode = '22023';
  end if;
  amount := p_amount_minor::bigint;

  if p_currency collate "C" !~ '^[A-Z]{3}$' then
    raise exception 'UNSUPPORTED_CURRENCY' using errcode = '22023';
  end if;

  note := nullif(public.trim_ws(p_note), '');
  if char_length(note) > 500 then
    raise exception 'NOTE_INVALID' using errcode = '22023';
  end if;

  if not isfinite(p_occurred_on)
     or p_occurred_on < date '0001-01-01'
     or p_occurred_on > (now() at time zone 'UTC')::date + 1 then
    raise exception 'DATE_OUT_OF_RANGE' using errcode = '22023';
  end if;

  if p_from_member = p_to_member then
    raise exception 'SAME_MEMBER' using errcode = '22023';
  end if;

  if p_manual_rate is not null then
    manual := money.parse_manual_rate(p_manual_rate);
  end if;

  -- 2. The group lock.
  perform public.lock_group_ledger(p_group_id);

  -- 3. Authorization, after the lock.
  if not exists (
    select 1 from public.members m
     where m.group_id = p_group_id and m.user_id = uid
       and m.removed_at is null
  ) then
    raise exception 'NOT_A_MEMBER' using errcode = '42501';
  end if;

  -- 4. Idempotency; byte-identical to #71's without a manual rate.
  request := jsonb_build_object(
    'op', 'record_settlement',
    'v', 1,
    'actor', uid,
    'group', p_group_id,
    'from', p_from_member,
    'to', p_to_member,
    'amount', p_amount_minor,
    'currency', p_currency,
    'occurred_on', to_char(p_occurred_on, 'YYYY-MM-DD'),
    'note', note
  ) || case when manual is null then '{}'::jsonb
            else jsonb_build_object('manual_rate', manual::text)
       end;
  hash := public.request_hash(request);

  select r.operation, r.request_hash, r.result into receipt
    from public.ledger_receipts r
   where r.group_id = p_group_id and r.request_id = p_request_id;
  if found then
    if receipt.operation = 'record_settlement' and receipt.request_hash = hash then
      return receipt.result || jsonb_build_object('replayed', true);
    end if;
    raise exception 'IDEMPOTENCY_CONFLICT' using errcode = '23505';
  end if;

  -- 5. Checks that read the group.
  select g.default_currency, g.currency_epoch into grp
    from public.groups g where g.id = p_group_id;
  perform money.minor_units(p_currency);  -- UNSUPPORTED_CURRENCY

  if not exists (
    select 1 from public.members m
     where m.group_id = p_group_id and m.id = p_from_member
  ) then
    raise exception 'SETTLEMENT_MEMBER_INVALID' using errcode = '22023',
      detail = 'from';
  end if;
  if not exists (
    select 1 from public.members m
     where m.group_id = p_group_id and m.id = p_to_member
  ) then
    raise exception 'SETTLEMENT_MEMBER_INVALID' using errcode = '22023',
      detail = 'to';
  end if;

  -- The nets as they are now (we hold the lock, so they can't move until
  -- commit). One statement: both nets from one snapshot. The view runs as
  -- this function's owner here, so RLS doesn't narrow it.
  select max(b.net_minor) filter (where b.member_id = p_from_member),
         max(b.net_minor) filter (where b.member_id = p_to_member)
    into from_net, to_net
    from public.group_balances b
   where b.group_id = p_group_id
     and b.member_id in (p_from_member, p_to_member);
  if from_net >= 0 then
    raise exception 'PAYER_NOT_OWING' using errcode = '22023';
  end if;
  if to_net <= 0 then
    raise exception 'RECIPIENT_NOT_OWED' using errcode = '22023';
  end if;
  -- numeric: -from_net can't overflow even at bigint's minimum.
  cap := least(-(from_net::numeric), to_net::numeric, 999999999999999);

  -- 6. The rate, judged on the clock once the lock is held.
  select * into fx
    from public.fx_write_rate(p_currency, grp.default_currency, manual,
                              clock_timestamp());
  rate_num := money.require_integer(fx.rate * 1000000000000);

  -- 7. Convert (unchecked: an over-large result is "doesn't fit", not a
  -- range error), then the zero rule, then the cap.
  converted := money.convert_exact(amount, rate_num, 1000000000000,
                                   p_currency, grp.default_currency);
  if converted = 0 then
    raise exception 'AMOUNT_CONVERTS_TO_ZERO' using errcode = '22023';
  end if;
  if converted > cap then
    max_x := money.max_original(cap, rate_num, 1000000000000, p_currency,
                                grp.default_currency);
    if max_x = 0
       or money.convert_exact(max_x, rate_num, 1000000000000, p_currency,
                              grp.default_currency) = 0 then
      raise exception 'NO_PAYMENT_FITS' using errcode = '22023';
    end if;
    raise exception 'AMOUNT_EXCEEDS_BALANCE' using errcode = '22023',
      detail = max_x::text;
  end if;
  group_amount := converted::bigint;

  -- 8. Write.
  insert into public.settlements
    (group_id, from_member, to_member, amount_minor, currency, fx_rate,
     fx_quote_ccy, fx_epoch, fx_source, fx_provider_ts, fx_stale_at_save,
     group_amount_minor, occurred_on, note, client_request_id, request_hash,
     created_by)
  values
    (p_group_id, p_from_member, p_to_member, amount, p_currency, fx.rate,
     grp.default_currency, grp.currency_epoch, fx.source, fx.provider_ts,
     fx.stale, group_amount, p_occurred_on, note, p_request_id, hash, uid)
  returning id into sid;

  update public.groups g set ledger_revision = g.ledger_revision + 1
   where g.id = p_group_id
  returning g.ledger_revision into revision;

  -- Paying moves the payer's net up and the recipient's down, each by the
  -- group amount, neither past zero (the cap).
  from_net := from_net + group_amount;
  to_net := to_net - group_amount;

  result := jsonb_build_object(
    'settlement_id', sid,
    'replayed', false,
    'ledger_revision', revision::text,
    'currency', p_currency,
    'amount_minor', amount::text,
    'group_amount_minor', group_amount::text,
    'fx_rate', fx.rate::text,
    'fx_source', fx.source,
    'fx_provider_ts', fx.provider_ts,
    'fx_stale_at_save', fx.stale,
    'from_member', p_from_member,
    'to_member', p_to_member,
    'from_net_minor', from_net::text,
    'to_net_minor', to_net::text,
    'remaining_minor', least(-from_net, to_net)::text
  );

  insert into public.ledger_receipts
    (group_id, request_id, operation, request_hash, result, created_by)
  values (p_group_id, p_request_id, 'record_settlement', hash, result, uid);

  return result;
end
$$;

revoke all on function
  public.save_expense(uuid, uuid, text, text, uuid, uuid[], date, uuid, text, text, text, text[], text),
  public.update_expense(uuid, uuid, integer, uuid, text, text, uuid, uuid[], date, uuid, text, text, text, text[], text),
  public.record_settlement(uuid, uuid, uuid, uuid, text, text, date, text, text)
  from public, anon, authenticated, service_role;
grant execute on function
  public.save_expense(uuid, uuid, text, text, uuid, uuid[], date, uuid, text, text, text, text[], text),
  public.update_expense(uuid, uuid, integer, uuid, text, text, uuid, uuid[], date, uuid, text, text, text, text[], text),
  public.record_settlement(uuid, uuid, uuid, uuid, text, text, date, text, text)
  to authenticated;

-- 10. The snapshot: each row's fx source, provider time and stale-at-save
-- flag (and a settlement's rate), for the details view (fx.md §7). Body
-- otherwise as 20261215200012_members_email.sql.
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
               'group_amount_minor', e.group_amount_minor::text,
               'fx_rate', e.fx_rate::text,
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
               'fx_rate', t.fx_rate::text,
               'fx_source', t.fx_source,
               'fx_provider_ts', t.fx_provider_ts,
               'fx_stale_at_save', t.fx_stale_at_save,
               'note', t.note)
             order by t.occurred_on desc, t.created_at desc, t.id)
        from public.settlements t where t.group_id = g.id), '[]'::jsonb)
  )
  from public.groups g
  where g.id = p_group_id
$$;


notify pgrst, 'reload schema';
