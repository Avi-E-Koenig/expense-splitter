-- #10: exact, percentage and shares splits. save_expense and update_expense
-- take p_split_type and p_split_values (the contract: docs/ledger-writes.md,
-- "Split types"; the reference checks: lib/expenses/split-contract.ts's
-- splitWeights, in the same order). New arguments are a new signature, so
-- the old ones are dropped here, and the grants re-applied.
--
-- Deploy window: the app deployed before this migration keeps calling both
-- functions by name without the new arguments. Their defaults keep those
-- calls meaning what they meant: save_expense → equal; update_expense →
-- equal for an equal expense, and SPLIT_TYPE_NOT_EDITABLE (as in #11) for
-- a non-equal one, never a silent conversion. An explicit 'equal'
-- converts one.
--
-- The hash: an equal request (omitted or explicit) is byte-identical to
-- the pre-#10 one, so an unconfirmed retry from before the deploy still
-- replays. A non-equal one adds 'split_type' and 'split_values': the
-- canonical weights (minor units, basis points, share counts) aligned with
-- the uuid-sorted participants, so a reordering that keeps each value with
-- its member replays, a reformatted one ("33.3" / "33.30") too, and a swap
-- that moves amounts between members does not.

-- The split's weights, one row per participant, or the contract's refusal
-- (all 22023, raised before the lock). input_value is what the form needs
-- to rebuild the draft: exact in major units, percentages and shares as
-- typed, NULL for equal.
create function public.split_weights(
  p_type text,
  p_values text[],
  p_participants uuid[],
  p_amount bigint,
  p_currency text
)
returns table (member_id uuid, weight bigint, input_value numeric)
language plpgsql
immutable
security invoker
set search_path = ''
as $$
declare
  n integer := cardinality(p_participants);
  w bigint[] := '{}';
  total numeric := 0;
  v text;
  m text;
  mu integer;
begin
  if p_type is null
     or p_type not in ('equal', 'exact', 'percentage', 'shares') then
    raise exception 'SPLIT_TYPE_INVALID' using errcode = '22023';
  end if;
  if p_type = 'equal' then
    if p_values is not null then
      raise exception 'SPLIT_VALUES_INVALID' using errcode = '22023',
        detail = 'length';
    end if;
    return query
      select x, 1::bigint, null::numeric from unnest(p_participants) as x;
    return;
  end if;
  if p_values is null
     or coalesce(array_ndims(p_values), 1) <> 1
     or coalesce(cardinality(p_values), 0) <> n
     or array_position(p_values, null) is not null then
    raise exception 'SPLIT_VALUES_INVALID' using errcode = '22023',
      detail = 'length';
  end if;

  -- Per value, in the order sent: the first bad one names its member.
  for i in 1 .. n loop
    v := p_values[i];
    if p_type = 'exact' and v collate "C" ~ '^(0|[1-9][0-9]{0,14})$' then
      w := w || v::bigint;
    elsif p_type = 'percentage'
          and v collate "C" ~ '^(0|[1-9][0-9]{0,2})(\.[0-9]{1,2})?$'
          -- One member over 100% is its own bad value, not a bad total.
          and (split_part(v, '.', 1)
               || rpad(split_part(v, '.', 2), 2, '0'))::bigint <= 10000 then
      m := split_part(v, '.', 2);
      w := w || (split_part(v, '.', 1) || rpad(m, 2, '0'))::bigint;
    elsif p_type = 'shares' and v collate "C" ~ '^(0|[1-9][0-9]{0,3})$'
          and v::integer <= 1000 then
      w := w || v::bigint;
    else
      raise exception 'SPLIT_VALUES_INVALID' using errcode = '22023',
        detail = p_participants[i]::text;
    end if;
    total := total + w[i];
  end loop;

  if p_type = 'exact' and total <> p_amount then
    raise exception 'EXACT_SUM_MISMATCH' using errcode = '22023',
      detail = total::text;
  end if;
  if p_type = 'percentage' and total <> 10000 then
    raise exception 'PERCENT_NOT_100' using errcode = '22023',
      detail = total::text;
  end if;
  if total = 0 then
    raise exception 'ZERO_TOTAL_WEIGHT' using errcode = '22023';
  end if;

  if p_type = 'exact' then
    mu := money.minor_units(p_currency);
  end if;
  return query
    select p_participants[i], w[i],
           case p_type
             when 'exact' then round(w[i]::numeric / (10::numeric ^ mu), mu)
             else p_values[i]::numeric
           end
      from generate_subscripts(p_participants, 1) as i;
end
$$;
revoke all on function public.split_weights(text, text[], uuid[], bigint, text)
  from public, anon, authenticated, service_role;

drop function public.save_expense(uuid, uuid, text, text, uuid, uuid[], date, uuid, text, text);
drop function public.update_expense(uuid, uuid, integer, uuid, text, text, uuid, uuid[], date, uuid, text, text);

create function public.save_expense(p_group_id uuid, p_request_id uuid, p_amount_minor text, p_currency text, p_payer_member_id uuid, p_participant_ids uuid[], p_occurred_on date, p_category_id uuid, p_description text, p_notes text DEFAULT NULL::text, p_split_type text DEFAULT 'equal'::text, p_split_values text[] DEFAULT NULL::text[])
 RETURNS jsonb
 LANGUAGE plpgsql
 VOLATILE
 SECURITY DEFINER
 SET search_path TO ''
AS $$
declare
  uid uuid := auth.uid();
  description text;
  notes text;
  participants uuid[];
  amount bigint;
  grp record;
  request jsonb;
  hash text;
  receipt record;
  n integer;
  parts money.allocation_part[];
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

  -- 4. Idempotency.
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
       end;
  hash := encode(sha256(convert_to(request::text, 'UTF8')), 'hex');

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
  if p_currency <> grp.default_currency then
    perform money.minor_units(p_currency);  -- UNSUPPORTED_CURRENCY
    raise exception 'FX_RATE_REQUIRED' using errcode = '22023';
  end if;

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

  -- 6. Compute and write. Same currency: the identity rate, still through
  -- money.convert so the path is the one foreign currencies will take.
  group_amount := money.convert(amount, 1, 1, p_currency, grp.default_currency);

  insert into public.expenses
    (group_id, payer_member_id, description, category_id, notes,
     occurred_on, amount_minor, currency, fx_rate, fx_quote_ccy, fx_epoch,
     fx_source, fx_provider_ts, group_amount_minor, split_type,
     client_request_id, request_hash, created_by)
  values
    (p_group_id, p_payer_member_id, description, p_category_id, notes,
     p_occurred_on, amount, p_currency, 1, grp.default_currency,
     grp.currency_epoch,
     -- The identity rate comes from no provider; 'market' with no
     -- provider time is the closest of the allowed sources.
     'market', null, group_amount, p_split_type, p_request_id, hash, uid)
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
  p_split_values text[] default null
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
  hash text;
  replay jsonb;
  cur public.expenses;
  on_it uuid[];
  grp record;
  rate numeric;
  rate_den numeric;
  quote text;
  epoch integer;
  source text;
  provider_ts timestamptz;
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
  if p_currency = cur.currency then
    -- Keep the snapshot taken when it was saved (story 87). One saved
    -- against another group currency (a #20 rebase) needs a fresh rate.
    if cur.fx_quote_ccy <> grp.default_currency then
      raise exception 'FX_RATE_REQUIRED' using errcode = '22023';
    end if;
    rate := cur.fx_rate;
    quote := cur.fx_quote_ccy;
    epoch := cur.fx_epoch;
    source := cur.fx_source;
    provider_ts := cur.fx_provider_ts;
  elsif p_currency = grp.default_currency then
    rate := 1;
    quote := grp.default_currency;
    epoch := grp.currency_epoch;
    source := 'market';
    provider_ts := null;
  else
    perform money.minor_units(p_currency);  -- UNSUPPORTED_CURRENCY
    raise exception 'FX_RATE_REQUIRED' using errcode = '22023';
  end if;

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

  -- 7. Compute and write. The stored rate has at most 12 decimals: an
  -- integer over 10^scale, which is what money.convert takes.
  rate_den := 10::numeric ^ scale(rate);
  group_amount := money.convert(amount, trunc(rate * rate_den), trunc(rate_den),
                                p_currency, grp.default_currency);

  update public.expenses e
     set payer_member_id = p_payer_member_id,
         description = v_description,
         category_id = p_category_id,
         notes = v_notes,
         occurred_on = p_occurred_on,
         amount_minor = amount,
         currency = p_currency,
         fx_rate = rate,
         fx_quote_ccy = quote,
         fx_epoch = epoch,
         fx_source = source,
         fx_provider_ts = provider_ts,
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

revoke all on function
  public.save_expense(uuid, uuid, text, text, uuid, uuid[], date, uuid, text, text, text, text[]),
  public.update_expense(uuid, uuid, integer, uuid, text, text, uuid, uuid[], date, uuid, text, text, text, text[])
  from public, anon, authenticated, service_role;
grant execute on function
  public.save_expense(uuid, uuid, text, text, uuid, uuid[], date, uuid, text, text, text, text[]),
  public.update_expense(uuid, uuid, integer, uuid, text, text, uuid, uuid[], date, uuid, text, text, text, text[])
  to authenticated;

-- The snapshot: splits[].input_value (text or NULL) for the edit form, and
-- capabilities.split_types. Body otherwise unchanged.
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
               'note', t.note)
             order by t.occurred_on desc, t.created_at desc, t.id)
        from public.settlements t where t.group_id = g.id), '[]'::jsonb)
  )
  from public.groups g
  where g.id = p_group_id
$$;

notify pgrst, 'reload schema';
