-- #11: edit and delete ledger rows. update_expense, delete_expense and
-- delete_settlement on the ledger write contract (docs/ledger-writes.md);
-- get_group_snapshot gains expenses[].version and a capabilities object.
--
-- Who: any active linked member, not only the creator (spec,
-- "Collaboration").
--
-- Order, in every one: arguments → group lock → membership → receipt
-- (a replay answers here, whatever happened since: a later edit, the row's
-- deletion) → the row, in this group (EXPENSE_NOT_FOUND /
-- SETTLEMENT_NOT_FOUND, also for another group's id: nothing to probe) →
-- its version (VERSION_CONFLICT, detail = the current one) → the rest.
--
-- HTTP: PostgREST maps SQLSTATE 'PTxxx' to status xxx (checked live), so
-- the not-found codes are PT404 and VERSION_CONFLICT is PT409. 409 is
-- also IDEMPOTENCY_CONFLICT (23505): clients switch on the message.
--
-- update_expense takes save_expense's inputs and validates them the same
-- way, with two differences:
--   - removed members: one already on the stored expense (payer or
--     participant) stays allowed in either role; one who wasn't is refused
--     (PAYER_NOT_MEMBER / PARTICIPANTS_INVALID), as in a new expense;
--   - split type: only an equal expense can be edited until #10 adds the
--     split arguments (SPLIT_TYPE_NOT_EDITABLE, detail = its type); any
--     expense can be deleted;
--   - the rate: the same currency keeps the stored snapshot (rate, source,
--     provider time, epoch); a change to the group's currency takes the
--     identity rate; a change to any other currency is FX_RATE_REQUIRED
--     until #12.
-- Each edit rewrites the splits, bumps version and updated_at.
--
-- delete_expense needs the version the member saw. Neither delete checks
-- balances: removing an expense can leave earlier settlements above the
-- new net (the settle cap applies to new settlements only), and the
-- balances view shows the result as it is.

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
  p_notes text default null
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
    'notes', v_notes));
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
  -- Equal splits only until #10: rewriting an exact/percentage/shares
  -- expense as equal would silently change who owes what.
  if cur.split_type <> 'equal' then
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
  select array_agg(row(m.id::text, 1, m.sort_order)::money.allocation_part
                   order by m.sort_order, m.id)
    into parts
    from public.members m
   where m.group_id = p_group_id and m.id = any (participants)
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
         version = e.version + 1,
         updated_at = now()
   where e.id = cur.id
  returning e.version into new_version;

  delete from public.expense_splits s where s.expense_id = cur.id;
  insert into public.expense_splits
    (expense_id, group_id, member_id, input_value, share_minor, owed_minor)
  select cur.id, p_group_id, a.id::uuid, null, a.amount_minor, o.amount_minor
    from money.allocate(amount, parts, p_payer_member_id::text)
           as a(id, amount_minor)
    join money.allocate(group_amount, parts, p_payer_member_id::text)
           as o(id, amount_minor)
      on o.id = a.id;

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

create function public.delete_expense(
  p_group_id uuid,
  p_expense_id uuid,
  p_expected_version integer,
  p_request_id uuid
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  uid uuid := auth.uid();
  hash text;
  replay jsonb;
  current_version integer;
  revision bigint;
  result jsonb;
begin
  if uid is null then
    raise exception 'NOT_AUTHENTICATED' using errcode = '42501';
  end if;
  if p_group_id is null or p_expense_id is null
     or p_expected_version is null or p_request_id is null then
    raise exception 'NULL_INPUT' using errcode = '22004';
  end if;

  perform public.lock_group_ledger(p_group_id);
  perform public.authorize_group(p_group_id, uid, false);
  hash := public.request_hash(jsonb_build_object(
    'op', 'delete_expense', 'v', 1, 'actor', uid, 'group', p_group_id,
    'expense', p_expense_id, 'expected_version', p_expected_version));
  replay := public.group_receipt(p_group_id, p_request_id, 'delete_expense', hash);
  if replay is not null then
    return replay;
  end if;

  select e.version into current_version from public.expenses e
   where e.id = p_expense_id and e.group_id = p_group_id
     for update;
  if not found then
    raise exception 'EXPENSE_NOT_FOUND' using errcode = 'PT404';
  end if;
  if current_version <> p_expected_version then
    raise exception 'VERSION_CONFLICT' using errcode = 'PT409',
      detail = current_version::text;
  end if;

  -- Its splits go with it (on delete cascade).
  delete from public.expenses e where e.id = p_expense_id;
  revision := public.bump_revision(p_group_id);

  result := jsonb_build_object(
    'expense_id', p_expense_id, 'replayed', false,
    'ledger_revision', revision::text);
  insert into public.ledger_receipts
    (group_id, request_id, operation, request_hash, result, created_by)
  values (p_group_id, p_request_id, 'delete_expense', hash, result, uid);
  return result;
end
$$;

create function public.delete_settlement(
  p_group_id uuid,
  p_settlement_id uuid,
  p_request_id uuid
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  uid uuid := auth.uid();
  hash text;
  replay jsonb;
  revision bigint;
  result jsonb;
begin
  if uid is null then
    raise exception 'NOT_AUTHENTICATED' using errcode = '42501';
  end if;
  if p_group_id is null or p_settlement_id is null
     or p_request_id is null then
    raise exception 'NULL_INPUT' using errcode = '22004';
  end if;

  perform public.lock_group_ledger(p_group_id);
  perform public.authorize_group(p_group_id, uid, false);
  hash := public.request_hash(jsonb_build_object(
    'op', 'delete_settlement', 'v', 1, 'actor', uid, 'group', p_group_id,
    'settlement', p_settlement_id));
  replay := public.group_receipt(p_group_id, p_request_id, 'delete_settlement', hash);
  if replay is not null then
    return replay;
  end if;

  delete from public.settlements t
   where t.id = p_settlement_id and t.group_id = p_group_id;
  if not found then
    raise exception 'SETTLEMENT_NOT_FOUND' using errcode = 'PT404';
  end if;
  revision := public.bump_revision(p_group_id);

  result := jsonb_build_object(
    'settlement_id', p_settlement_id, 'replayed', false,
    'ledger_revision', revision::text);
  insert into public.ledger_receipts
    (group_id, request_id, operation, request_hash, result, created_by)
  values (p_group_id, p_request_id, 'delete_settlement', hash, result, uid);
  return result;
end
$$;

revoke all on function
  public.update_expense(uuid, uuid, integer, uuid, text, text, uuid, uuid[], date, uuid, text, text),
  public.delete_expense(uuid, uuid, integer, uuid),
  public.delete_settlement(uuid, uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function
  public.update_expense(uuid, uuid, integer, uuid, text, text, uuid, uuid[], date, uuid, text, text),
  public.delete_expense(uuid, uuid, integer, uuid),
  public.delete_settlement(uuid, uuid, uuid)
  to authenticated;

-- The snapshot: expenses[].version (an integer, as the RPCs take it)
-- and the capabilities object. Body otherwise unchanged.
CREATE OR REPLACE FUNCTION public.get_group_snapshot(p_group_id uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $$
  select jsonb_build_object(
    -- What this database's writes support, so a client gates on it even in
    -- a group with no rows to look at. Absent = false (an older database).
    'capabilities', jsonb_build_object('ledger_edit', true),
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
