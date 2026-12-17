-- #173 (review of #165): update_expense refuses an edit reviewed against
-- another group currency epoch, and says which currency and epoch it saved
-- against.
--
-- A rebase landing between the editor's review and the write changes what
-- the amount and a typed rate mean (a rate typed as EUR→USD would be read
-- as EUR→JPY after a rebase to JPY), and it doesn't bump the expense's
-- version, so VERSION_CONFLICT can't catch it. The client now sends the
-- epoch it reviewed (p_expected_epoch); a mismatch is refused under the
-- group lock with GROUP_CURRENCY_CHANGED (PT409, detail "<epoch>
-- <currency>"), after the receipt lookup (a committed write still replays)
-- and before the rate is resolved. Nothing is written.
--
-- Backward-compatible: the parameter is optional and last. An older
-- client calling without it is not checked, exactly as before, and the
-- request hash is unchanged (the epoch is not part of it), so a retry of
-- an earlier request replays its receipt whether or not it carries the
-- epoch. The result adds group_currency and group_epoch: the group's
-- currency and epoch the write was made against.
--
-- Body otherwise as 20261217100000_currency_rebase.sql §7. A new
-- signature, so the old one is dropped (PostgREST resolves named
-- arguments; a call without p_expected_epoch still matches through its
-- default).

drop function public.update_expense(uuid, uuid, integer, uuid, text, text, uuid, uuid[], date, uuid, text, text, text, text[], text);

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
  p_manual_rate text default null,
  p_expected_epoch integer default null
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
  if p_expected_epoch is not null and p_expected_epoch < 0 then
    raise exception 'EPOCH_INVALID' using errcode = '22023';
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
  -- The group currency the client reviewed the edit against (#173): a
  -- rebase since (another tab, another member) changes what the amount
  -- and a typed rate mean, and doesn't bump the expense's version. Under
  -- the group lock and after the receipt (a committed write still
  -- replays), before the rate is resolved. Detail: "<epoch> <currency>".
  -- Without the parameter (an older client), no check, as before.
  if p_expected_epoch is not null
     and p_expected_epoch <> grp.currency_epoch then
    raise exception 'GROUP_CURRENCY_CHANGED' using errcode = 'PT409',
      detail = grp.currency_epoch::text || ' ' || grp.default_currency;
  end if;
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
           'group_currency', grp.default_currency,
           'group_epoch', grp.currency_epoch,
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

revoke all on function
  public.update_expense(uuid, uuid, integer, uuid, text, text, uuid, uuid[], date, uuid, text, text, text, text[], text, integer)
  from public, anon, authenticated, service_role;
grant execute on function
  public.update_expense(uuid, uuid, integer, uuid, text, text, uuid, uuid[], date, uuid, text, text, text, text[], text, integer)
  to authenticated;
