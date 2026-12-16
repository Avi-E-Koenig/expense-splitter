-- #72 (DB half of #14): custom categories. create_category and
-- delete_category on the ledger write contract (docs/ledger-writes.md),
-- built from #16's helpers (20261215200005_group_writes.sql).
--
-- Who: any active member, guests included (spec #1 stories 8, 112, 114):
-- categories are not owner-managed.
--
-- create_category(group, request, name, icon):
--   - name normalized to NFC, then trimmed with trim_ws (JS trim's
--     whitespace) and checked at 1..40 characters of that stored form;
--   - unique against the nine predefined categories and the group's own
--     (DUPLICATE_NAME), compared NFC then lower(). Case tables differ by
--     Unicode version between Postgres and JS, so no SQL fold can match
--     toLowerCase() exactly: the dashboard filter (lib/dashboard/filters.ts)
--     takes the exact name first and refuses an ambiguous folded match;
--   - icon from category_icons(): the Lucide names the UI can render
--     (app/groups/_components/activity-list.tsx). A picker that adds
--     icons extends both in one change (ICON_INVALID otherwise);
--   - 50 custom categories a group, counted under the group lock
--     (CATEGORY_LIMIT).
--
-- delete_category(group, request, category, expected revision):
--   - only this group's custom categories; a predefined, foreign or
--     unknown id is CATEGORY_NOT_FOUND (no probing which ids exist);
--   - only at the revision the member confirmed (STALE_REVISION, detail =
--     the current one): the confirm showed "N expenses", and nothing
--     changed since;
--   - moves its expenses to Other here, not in the trigger, so each moved
--     expense also gets version + 1 (an edit form opened before the move
--     can't overwrite it, #11); the reassign trigger then finds nothing;
--   - returns moved_count (decimal string).
--
-- Errors: NOT_AUTHENTICATED, NOT_A_MEMBER (42501); NULL_INPUT (22004);
-- NAME_INVALID, ICON_INVALID, DUPLICATE_NAME, CATEGORY_NOT_FOUND,
-- INVALID_REVISION, STALE_REVISION (22023); CATEGORY_LIMIT (P0001);
-- IDEMPOTENCY_CONFLICT (23505).

-- The icons the UI renders, in one place.
create function public.category_icons()
returns text[]
language sql
immutable
parallel safe
security invoker
set search_path = ''
as $$
  select array['utensils', 'car', 'bed', 'ticket', 'shopping-bag',
               'shopping-cart', 'zap', 'house', 'ellipsis']
$$;
revoke all on function public.category_icons()
  from public, anon, authenticated, service_role;

create function public.create_category(
  p_group_id uuid,
  p_request_id uuid,
  p_name text,
  p_icon text
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  uid uuid := auth.uid();
  v_name text;
  hash text;
  replay jsonb;
  cid uuid;
  revision bigint;
  result jsonb;
begin
  if uid is null then
    raise exception 'NOT_AUTHENTICATED' using errcode = '42501';
  end if;
  if p_group_id is null or p_request_id is null or p_name is null
     or p_icon is null then
    raise exception 'NULL_INPUT' using errcode = '22004';
  end if;
  -- NFC first: it can expand (U+0958 → 2 code points) or contract
  -- (e + U+0301 → é), and the 40 limit is on the stored form.
  v_name := public.clean_name(normalize(p_name, NFC), 40);
  if not (p_icon = any (public.category_icons())) then
    raise exception 'ICON_INVALID' using errcode = '22023';
  end if;

  perform public.lock_group_ledger(p_group_id);
  perform public.authorize_group(p_group_id, uid, false);

  hash := public.request_hash(jsonb_build_object(
    'op', 'create_category', 'v', 1, 'actor', uid, 'group', p_group_id,
    'name', v_name, 'icon', p_icon));
  replay := public.group_receipt(p_group_id, p_request_id, 'create_category', hash);
  if replay is not null then
    return replay;
  end if;

  if exists (
    select 1 from public.categories c
     where (c.group_id is null or c.group_id = p_group_id)
       and lower(normalize(public.trim_ws(c.name), NFC)) = lower(v_name)
  ) then
    raise exception 'DUPLICATE_NAME' using errcode = '22023';
  end if;
  if (select count(*) from public.categories c
       where c.group_id = p_group_id) >= 50 then
    raise exception 'CATEGORY_LIMIT' using errcode = 'P0001';
  end if;

  insert into public.categories (group_id, name, icon)
  values (p_group_id, v_name, p_icon)
  returning id into cid;
  revision := public.bump_revision(p_group_id);

  result := jsonb_build_object(
    'category_id', cid, 'replayed', false,
    'ledger_revision', revision::text);
  insert into public.ledger_receipts
    (group_id, request_id, operation, request_hash, result, created_by)
  values (p_group_id, p_request_id, 'create_category', hash, result, uid);
  return result;
end
$$;

create function public.delete_category(
  p_group_id uuid,
  p_request_id uuid,
  p_category_id uuid,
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
  current_revision bigint;
  other uuid;
  moved bigint;
  revision bigint;
  result jsonb;
begin
  if uid is null then
    raise exception 'NOT_AUTHENTICATED' using errcode = '42501';
  end if;
  if p_group_id is null or p_request_id is null or p_category_id is null
     or p_expected_revision is null then
    raise exception 'NULL_INPUT' using errcode = '22004';
  end if;
  if p_expected_revision collate "C" !~ '^(0|[1-9][0-9]{0,17})$' then
    raise exception 'INVALID_REVISION' using errcode = '22023';
  end if;

  perform public.lock_group_ledger(p_group_id);
  perform public.authorize_group(p_group_id, uid, false);

  hash := public.request_hash(jsonb_build_object(
    'op', 'delete_category', 'v', 1, 'actor', uid, 'group', p_group_id,
    'category', p_category_id, 'revision', p_expected_revision));
  replay := public.group_receipt(p_group_id, p_request_id, 'delete_category', hash);
  if replay is not null then
    return replay;
  end if;

  if not exists (select 1 from public.categories c
                  where c.id = p_category_id and c.group_id = p_group_id) then
    raise exception 'CATEGORY_NOT_FOUND' using errcode = '22023';
  end if;
  select g.ledger_revision into current_revision
    from public.groups g where g.id = p_group_id;
  if current_revision <> p_expected_revision::bigint then
    raise exception 'STALE_REVISION' using errcode = '22023',
      detail = current_revision::text;
  end if;

  select c.id into strict other from public.categories c
   where c.group_id is null and c.name = 'Other';
  update public.expenses e
     set category_id = other, version = e.version + 1
   where e.group_id = p_group_id and e.category_id = p_category_id;
  get diagnostics moved = row_count;
  delete from public.categories c where c.id = p_category_id;
  revision := public.bump_revision(p_group_id);

  result := jsonb_build_object(
    'category_id', p_category_id, 'deleted', true,
    'moved_count', moved::text, 'replayed', false,
    'ledger_revision', revision::text);
  insert into public.ledger_receipts
    (group_id, request_id, operation, request_hash, result, created_by)
  values (p_group_id, p_request_id, 'delete_category', hash, result, uid);
  return result;
end
$$;

revoke all on function
  public.create_category(uuid, uuid, text, text),
  public.delete_category(uuid, uuid, uuid, text)
  from public, anon, authenticated, service_role;
grant execute on function
  public.create_category(uuid, uuid, text, text),
  public.delete_category(uuid, uuid, uuid, text)
  to authenticated;
