-- #117: a linked member who isn't the owner leaves a group
-- (docs/ledger-writes.md, "Leaving a group").
--
-- Leaving only unlinks: the member row keeps its id, name, colour and
-- history, stays active (removed_at untouched) and becomes name-only,
-- with user_id = NULL and email = NULL. Any balance is allowed (Avi,
-- 2026-12-17): the debts stay on the name-only row, so the group's nets
-- still sum to zero, and the owner can still add expenses for it and
-- settle it. With the email cleared, claim_member_links can't link it
-- again; only the owner setting an email (set_member_email) can.
-- Leaving also cancels any pending invite to the caller's own address in
-- that group (another unlinked row with it): the claim skips such a row
-- only while the caller is a member, so it would relink them at once. The
-- caller's auth row is read FOR SHARE before the group lock, the claim's
-- order. Any address counts, verified or not: an unverified one would
-- link as soon as it was confirmed.
--
-- The owner can't leave (OWNER_CANNOT_LEAVE): ownership passes only when
-- the owner's account is deleted (#28), or the group is deleted.
--
-- Conventions: the group lock first; the revision the confirm showed
-- (it names the caller's balance), STALE_REVISION otherwise; a receipt in
-- ledger_receipts; one revision bump. The receipt is looked up BEFORE the
-- membership check, like delete_group's: after a leave the caller is no
-- longer a member, so a retry must replay rather than get NOT_A_MEMBER.
-- That early lookup replays only an exact match (operation, caller and
-- hash), so it tells a non-member nothing; any other key goes through the
-- usual authorize-then-receipt path. Only the one group lock
-- (docs/members-email.md rule 7).
--
-- Errors (message = code): NOT_AUTHENTICATED, NOT_A_MEMBER (42501);
-- NULL_INPUT (22004); INVALID_REVISION, STALE_REVISION (detail = the
-- current revision), OWNER_CANNOT_LEAVE (22023); IDEMPOTENCY_CONFLICT
-- (23505).

create function public.leave_group(
  p_group_id uuid,
  p_request_id uuid,
  p_expected_revision text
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
  v_member uuid;
  addr text;
  revision bigint;
  result jsonb;
begin
  if uid is null then
    raise exception 'NOT_AUTHENTICATED' using errcode = '42501';
  end if;
  if p_group_id is null or p_request_id is null
     or p_expected_revision is null then
    raise exception 'NULL_INPUT' using errcode = '22004';
  end if;
  if p_expected_revision collate "C" !~ '^(0|[1-9][0-9]{0,17})$' then
    raise exception 'INVALID_REVISION' using errcode = '22023';
  end if;

  -- The caller's address, normalized, held to commit: the claim's lock
  -- order (the auth row before the group lock), and the address can't
  -- change between this read and the commit.
  select public.normalize_member_email(u.email) into addr
    from auth.users u where u.id = uid
     for share;

  perform public.lock_group_ledger(p_group_id);

  hash := public.request_hash(jsonb_build_object(
    'op', 'leave_group', 'v', 1, 'actor', uid, 'group', p_group_id,
    'revision', p_expected_revision));
  -- The caller's own leave, before authorization: a leave ends the
  -- membership the check looks for. Only an exact match replays here (this
  -- group, request id, operation, caller and hash); anything else goes on
  -- to the membership check, so a non-member learns nothing.
  select x.result || jsonb_build_object('replayed', true) into replay
    from public.ledger_receipts x
   where x.group_id = p_group_id and x.request_id = p_request_id
     and x.operation = 'leave_group' and x.created_by = uid
     and x.request_hash = hash;
  if replay is not null then
    return replay;
  end if;

  perform public.authorize_group(p_group_id, uid, false);
  -- Someone else's key: IDEMPOTENCY_CONFLICT (the hash names the actor).
  replay := public.group_receipt(p_group_id, p_request_id, 'leave_group', hash);
  if replay is not null then
    return replay;
  end if;

  if exists (select 1 from public.groups g
              where g.id = p_group_id and g.owner_id = uid) then
    raise exception 'OWNER_CANNOT_LEAVE' using errcode = '22023';
  end if;
  select g.ledger_revision into revision
    from public.groups g where g.id = p_group_id;
  if revision <> p_expected_revision::bigint then
    raise exception 'STALE_REVISION' using errcode = '22023',
      detail = revision::text;
  end if;

  update public.members m set user_id = null, email = null
   where m.group_id = p_group_id and m.user_id = uid
     and m.removed_at is null
  returning m.id into v_member;
  -- Cancel any pending invite to the caller's address in this group: the
  -- claim skips it only while the caller is a member, so it would link
  -- them straight back on their next claim (or a claim already waiting
  -- on the lock). Leaving means no relink until the owner invites again.
  if addr is not null then
    update public.members m set email = null
     where m.group_id = p_group_id and m.email = addr and m.user_id is null;
  end if;
  revision := public.bump_revision(p_group_id);

  result := jsonb_build_object(
    'group_id', p_group_id, 'member_id', v_member, 'replayed', false,
    'ledger_revision', revision::text);
  insert into public.ledger_receipts
    (group_id, request_id, operation, request_hash, result, created_by)
  values (p_group_id, p_request_id, 'leave_group', hash, result, uid);
  return result;
end
$$;

revoke all on function public.leave_group(uuid, uuid, text)
  from public, anon, authenticated, service_role;
grant execute on function public.leave_group(uuid, uuid, text)
  to authenticated;

notify pgrst, 'reload schema';
