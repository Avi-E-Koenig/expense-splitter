-- #9: record_settlement, the write RPC for "from paid to this much".
--
-- Follows the ledger write contract (20261215200000_ledger_write_contract
-- .sql, docs/ledger-writes.md) the way save_expense does: inputs only, the
-- group lock first, authorization after it, an idempotency receipt in the
-- same transaction, one revision bump, every number out as a string.
--
-- The single settlement rule (spec #1): the net-position cap. The payer
-- must have a negative net, the recipient a positive one, and the group
-- amount must be <= min(|payer net|, recipient net). The nets are read
-- from group_balances AFTER the lock, in this transaction, so two
-- concurrent settlements against one balance can't both pass on the same
-- stale nets: the second waits for the lock, then sees the first. A
-- settlement under the cap moves both nets toward zero without crossing
-- it, so total |net| over the group drops by exactly 2 x the amount.
--
-- Scope today: the group's own currency (a foreign currency is
-- FX_RATE_REQUIRED until #12 brings rates, as for save_expense). Any
-- active member may record a settlement between any two members of the
-- group, as any member may record an expense paid by another. Either end
-- may be a removed member: a removed member keeps their balance (and a
-- later edit can reopen one, spec #1 story 44), so their debts must stay
-- settleable. The cap still applies to them like anyone.
--
-- Order, in one transaction:
--   1. Input shape, no reads: NULL_INPUT, then each field's own check.
--   2. lock_group_ledger(group).
--   3. The caller is an active member (an unknown group is NOT_A_MEMBER
--      too: no probe for which ids exist).
--   4. Idempotency: a receipt for (group, request id)? Same hash: its
--      stored result with replayed = true. Another hash or another
--      operation: IDEMPOTENCY_CONFLICT.
--   5. Checks that read the group: currency, both members in this group
--      (removed ones included), the net cap.
--   6. Insert the settlement, bump groups.ledger_revision, write the
--      receipt, return the result.
--
-- Canonical request (the hash input): jsonb of op, v, actor (auth.uid),
-- group, from, to, amount (the validated digit string), currency,
-- occurred_on (YYYY-MM-DD), note (btrim'd, empty = null). Same rules as
-- save_expense: text compared exactly after trimming; the actor is in the
-- hash, so another member reusing your key gets a conflict.
--
-- Result (jsonb; amounts and the revision as decimal strings):
--   { settlement_id, replayed, ledger_revision, currency, amount_minor,
--     group_amount_minor, from_member, to_member, from_net_minor,
--     to_net_minor, remaining_minor }
-- from_net_minor / to_net_minor are the two nets after this settlement;
-- remaining_minor = min(|from net|, to net) after it: what this pair could
-- still settle (0 when either is square). A replay returns the first
-- call's result as stored, nets and revision included: the caller
-- refetches for the current state.
--
-- Errors: message = code; detail names the field or the cap.
--   NOT_AUTHENTICATED (42501), NOT_A_MEMBER (42501), NULL_INPUT (22004),
--   INVALID_AMOUNT, UNSUPPORTED_CURRENCY, FX_RATE_REQUIRED, NOTE_INVALID,
--   DATE_OUT_OF_RANGE, SAME_MEMBER, SETTLEMENT_MEMBER_INVALID
--   (detail 'from' / 'to'), PAYER_NOT_OWING, RECIPIENT_NOT_OWED,
--   AMOUNT_EXCEEDS_BALANCE (detail = the cap, a decimal string) (22023),
--   IDEMPOTENCY_CONFLICT (23505, HTTP 409).
--
-- Dates: the same range as save_expense, 0001-01-01 .. tomorrow in UTC
-- (see docs/ledger-writes.md, "Dates").

create function public.record_settlement(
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

  note := nullif(btrim(p_note), '');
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

revoke all on function public.record_settlement(uuid, uuid, uuid, uuid, text,
  text, date, text)
  from public, anon, authenticated, service_role;
grant execute on function public.record_settlement(uuid, uuid, uuid, uuid,
  text, text, date, text)
  to authenticated;
