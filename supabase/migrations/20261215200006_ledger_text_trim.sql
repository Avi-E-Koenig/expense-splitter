-- #71: save_expense and record_settlement trim text the way the app does.
--
-- Both used btrim, which strips plain spaces only: a direct API call could
-- save a tab-only description (or a note of only newlines / NBSP), and a
-- tab-padded retry hashed as a different request. They now use
-- public.trim_ws (20261215200005_group_writes.sql): exactly the characters
-- JavaScript's String.prototype.trim strips, which is what the app's
-- forms (lib/expenses/draft.ts) apply before sending.
--
-- The bodies below are the current ones verbatim (20261215200001,
-- 20261215200004) with btrim -> public.trim_ws and nothing else changed:
-- same signatures (no new overload), same grants (CREATE OR REPLACE keeps
-- them), same errors.
--
-- The request hash stays v1 on purpose. For any input whose edge
-- whitespace is plain spaces -- everything the app sends, since it trims
-- first -- trim_ws and btrim give the same string, so the canonical
-- request and its hash are unchanged and every stored v1 receipt keeps
-- replaying across the deploy. Only input padded with tabs, newlines or
-- Unicode spaces normalizes differently now, and that is the bug fixed:
-- such a retry used to be a different request.

create or replace function public.save_expense(
  p_group_id uuid,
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
  );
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

  select array_agg(row(m.id::text, 1, m.sort_order)::money.allocation_part
                   order by m.sort_order, m.id)
    into parts
    from public.members m
   where m.group_id = p_group_id and m.id = any (participants)
     and m.removed_at is null;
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
     'market', null, group_amount, 'equal', p_request_id, hash, uid)
  returning id into eid;

  insert into public.expense_splits
    (expense_id, group_id, member_id, input_value, share_minor, owed_minor)
  select eid, p_group_id, a.id::uuid, null, a.amount_minor, o.amount_minor
    from money.allocate(amount, parts, p_payer_member_id::text)
           with ordinality as a(id, amount_minor, ord)
    join money.allocate(group_amount, parts, p_payer_member_id::text)
           as o(id, amount_minor)
      on o.id = a.id;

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

create or replace function public.record_settlement(
  p_group_id uuid,
  p_request_id uuid,
  p_from_member uuid,
  p_to_member uuid,
  p_amount_minor text,
  p_currency text,
  p_occurred_on date,
  p_note text default null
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
  grp record;
  request jsonb;
  hash text;
  receipt record;
  from_net bigint;
  to_net bigint;
  cap bigint;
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
  );
  hash := encode(sha256(convert_to(request::text, 'UTF8')), 'hex');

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
  if p_currency <> grp.default_currency then
    perform money.minor_units(p_currency);  -- UNSUPPORTED_CURRENCY
    raise exception 'FX_RATE_REQUIRED' using errcode = '22023';
  end if;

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

  -- Same currency: the identity rate, through money.convert so the path
  -- is the one foreign currencies will take.
  group_amount := money.convert(amount, 1, 1, p_currency, grp.default_currency);

  -- The cap, from the nets as they are now (we hold the lock, so they
  -- can't move until commit). One statement: both nets from one snapshot.
  -- The view runs as this function's owner here, so RLS doesn't narrow it.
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
  cap := least(-from_net, to_net);
  if group_amount > cap then
    raise exception 'AMOUNT_EXCEEDS_BALANCE' using errcode = '22023',
      detail = cap::text;
  end if;

  -- 6. Write.
  insert into public.settlements
    (group_id, from_member, to_member, amount_minor, currency, fx_rate,
     fx_quote_ccy, fx_epoch, fx_source, fx_provider_ts, group_amount_minor,
     occurred_on, note, client_request_id, request_hash, created_by)
  values
    (p_group_id, p_from_member, p_to_member, amount, p_currency, 1,
     grp.default_currency, grp.currency_epoch,
     -- As in save_expense: the identity rate comes from no provider.
     'market', null, group_amount, p_occurred_on, note, p_request_id, hash,
     uid)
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
