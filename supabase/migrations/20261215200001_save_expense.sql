-- #8: save_expense, the write RPC for a new equal-split expense.
--
-- Takes what the user entered, nothing the client computed: there is no
-- parameter for shares, a total, a converted amount or a rate, so none can
-- be forged (PostgREST rejects unknown arguments). The database
-- recomputes everything with money.allocate / money.convert (#6), the
-- same functions lib/money mirrors for the live preview.
--
-- Scope today: the group's own currency (a foreign currency is
-- FX_RATE_REQUIRED until #12 brings rates) and equal splits (#10 replaces
-- this function with a typed split argument, and drops this signature).
--
-- Order, in one transaction:
--   1. Input shape, no reads: NULL_INPUT for any missing required value
--      (an array with a NULL element too), then each field's own check.
--   2. lock_group_ledger(group): THE group lock (see
--      20261215200000_ledger_write_contract.sql).
--   3. The caller is an active member (after the lock, so a concurrent
--      removal can't slip between check and write). An unknown group is
--      NOT_A_MEMBER too: no probe for which ids exist.
--   4. Idempotency: a receipt for (group, request id)? Same hash: return
--      its stored result with replayed = true. Another hash:
--      IDEMPOTENCY_CONFLICT.
--   5. Checks that read the group: currency, payer and participants
--      active members of this group, category, the 1,000-expense limit.
--   6. Convert (identity today), allocate, insert expense + splits, bump
--      groups.ledger_revision, write the receipt, return the result.
-- Any error rolls the whole transaction back: no expense, split, revision
-- bump or receipt survives a failure. The deferred split-sum trigger runs
-- at commit as the function's owner (SECURITY DEFINER), so RLS can't
-- narrow what it sees.
--
-- Canonical request (the hash input): jsonb of the normalized inputs:
-- op, v (format version), actor (auth.uid), group, amount (the validated
-- digit string: no sign, no leading zero, so one spelling per value),
-- currency, payer, participants (sorted, as text), occurred_on
-- (YYYY-MM-DD), category, description (btrim'd), notes (btrim'd, empty =
-- null). jsonb's text form is deterministic (keys sorted, no whitespace
-- choices), and its sha256 in hex is the hash. Text is compared exactly
-- after trimming: no case folding, no Unicode normalization. The actor is
-- in the hash, so another member reusing your key gets a conflict, not
-- your result.
--
-- Result (jsonb; every amount and the revision as decimal strings, so
-- they cross PostgREST into JS losslessly):
--   { expense_id, replayed, ledger_revision, currency, amount_minor,
--     group_amount_minor, shares: [{ member_id, share_minor, owed_minor }] }
-- shares are ordered by the member's sort_order, then id. A replay
-- returns the first call's result as stored, ledger_revision included
-- (the revision that write produced, not the current one), with
-- replayed = true: the caller refetches for the current state.
--
-- Errors: message = code; detail names the field where it helps.
--   NOT_AUTHENTICATED (42501), NOT_A_MEMBER (42501), NULL_INPUT (22004),
--   INVALID_AMOUNT, UNSUPPORTED_CURRENCY, FX_RATE_REQUIRED,
--   DESCRIPTION_INVALID, NOTES_INVALID, DATE_OUT_OF_RANGE,
--   PARTICIPANTS_INVALID, PAYER_NOT_MEMBER, CATEGORY_NOT_IN_GROUP (22023),
--   EXPENSE_LIMIT (P0001), IDEMPOTENCY_CONFLICT (23505, HTTP 409).
--
-- Dates: from 0001-01-01 (an old receipt is a real use; BC dates are
-- not, and they would break the hash: to_char's YYYY drops the era, so
-- 0044-03-15 BC and 0044-03-15 would hash alike). The upper bound is
-- tomorrow in UTC: the server doesn't know the user's zone, and the
-- furthest-ahead zone (UTC+14) is at most one calendar day past UTC, so
-- "today" anywhere is <= UTC today + 1. An expense records money already
-- spent; a future date is a typo. infinity / -infinity are rejected.
--
-- Guests: an anonymous user is a member of their seeded groups and may
-- write there like anyone else (spec: guests can do everything). Only
-- membership decides; no is_anonymous branch.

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

  description := btrim(p_description);
  if char_length(description) not between 1 and 120 then
    raise exception 'DESCRIPTION_INVALID' using errcode = '22023';
  end if;
  notes := nullif(btrim(p_notes), '');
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

revoke all on function public.save_expense(uuid, uuid, text, text, uuid,
  uuid[], date, uuid, text, text)
  from public, anon, authenticated, service_role;
grant execute on function public.save_expense(uuid, uuid, text, text, uuid,
  uuid[], date, uuid, text, text)
  to authenticated;
