-- #12, step 2: the rate refresher's state and its three RPCs (docs/fx.md
-- §4). The cron route (app/api/fx/refresh) calls them with the dedicated
-- secret key, in this order:
--
--   fx_claim_refresh(lease)  → a token, or NULL (nothing to do now);
--   fetch USD from the provider (Bearer auth);
--   fx_apply_snapshot(token, …) on success, fx_record_failure(token, code)
--   on any failure.
--
-- Every rule runs on the DB clock, so the route's clock never decides
-- anything: clock_timestamp() read AFTER the state row's lock is held, not
-- now() (the transaction's start). A call that waited on the lock past a
-- lease's expiry must see it expired. The policy, mirrored from lib/fx/policy.ts:
-- - one refresher at a time: a claim takes a lease (a token with an expiry);
-- - not before the newest snapshot's (capped) next update;
-- - not within 15 minutes of the last attempt, failed or not;
-- - at most 60 attempts per UTC month (the budget; the provider's free
--   tier is 1,500), counted at the claim, so it holds for every trigger;
-- - a quota or credential failure opens a 24 h breaker; anything else is
--   transient (only the 15-minute cooldown).
--
-- Privileges: service_role EXECUTEs the three RPCs and nothing else here
-- (the carve-out allow-listed by name in supabase/checks/post-migrate.sql).
-- No API role touches fx_refresh_state or writes the snapshot tables
-- directly: the definers below are the only writers.

-- The refresher's one row. lease_token and lease_until are set together
-- (a live or expired claim) or not at all.
create table public.fx_refresh_state (
  id boolean primary key default true check (id),
  lease_token uuid,
  lease_until timestamptz,
  last_attempt_at timestamptz,
  last_success_at timestamptz,
  failures integer not null default 0 check (failures >= 0),
  breaker_until timestamptz,
  last_error_code text check (last_error_code ~ '^[A-Za-z0-9_-]{1,40}$'),
  month_key text check (month_key ~ '^[0-9]{4}-[0-9]{2}$'),
  attempts_month integer not null default 0
    check (attempts_month between 0 and 60),
  check ((lease_token is null) = (lease_until is null))
);
insert into public.fx_refresh_state (id) values (true);

alter table public.fx_refresh_state enable row level security;
revoke all on public.fx_refresh_state
  from public, anon, authenticated, service_role;

-- Untrusted snapshots a recovery superseded, for good (GPT review of
-- #134). A snapshot dated more than 5 minutes ahead of the clock is
-- skipped while it is in the future; once a real answer is applied past
-- it, it is listed here, so it stays out when the clock catches up: never
-- served (fx_pair), never "due" (claim), never ordering an apply. The
-- snapshot history itself stays append-only; this only records the
-- verdict and which snapshot superseded it. Written only by
-- fx_apply_snapshot; RLS on, no policy, no grant.
--
-- fx_snapshots.quarantined mirrors it (GPT review of #134, round 3), so
-- that the provider time's uniqueness can hold among live snapshots only:
-- a real answer dated exactly at a quarantined row's time must be
-- storable, not a 23505. The two can't disagree:
-- - every quarantine row references (id, quarantined = true), so it can't
--   exist for an unflagged snapshot, and a flagged one can't be unflagged
--   while its row exists;
-- - fx_apply_snapshot sets the flag and writes the row in one statement,
--   and post-migrate checks that no snapshot is flagged without a row.
-- No API role writes either (fx_snapshots has no write grant at all).
alter table public.fx_snapshots
  add column quarantined boolean not null default false;
alter table public.fx_snapshots
  add constraint fx_snapshots_id_quarantined_key unique (id, quarantined);
-- #125's UNIQUE (provider_updated_at), now among live snapshots only.
-- Duplicates among them are still refused (and the apply's ordering check
-- refuses them by name first).
alter table public.fx_snapshots
  drop constraint fx_snapshots_provider_updated_at_key;
create unique index fx_snapshots_provider_updated_at_live_key
  on public.fx_snapshots (provider_updated_at) where not quarantined;

create table public.fx_snapshot_quarantine (
  snapshot_id bigint primary key,
  quarantined boolean not null default true check (quarantined),
  superseded_by bigint not null references public.fx_snapshots (id),
  quarantined_at timestamptz not null default now()
    check (isfinite(quarantined_at)),
  check (superseded_by <> snapshot_id),
  foreign key (snapshot_id, quarantined)
    references public.fx_snapshots (id, quarantined)
);
alter table public.fx_snapshot_quarantine enable row level security;
revoke all on public.fx_snapshot_quarantine
  from public, anon, authenticated, service_role;

-- Claim the next refresh. Returns a fresh token (the lease, for
-- p_lease_seconds) or NULL when any rule says not now:
-- - a live lease (another run holds it);
-- - the breaker is open;
-- - the last attempt was under 15 minutes ago (an attempt time ahead of
--   now counts as now, as in policy.ts);
-- - the newest TRUSTED snapshot isn't due: its next update, capped at
--   updated + 25 h, hasn't arrived. A snapshot dated more than 5 minutes
--   ahead of the clock is not trusted (policy.ts): it neither blocks a
--   refresh nor makes every claim due;
-- - this UTC month's 60 attempts are spent.
-- A successful claim counts the attempt (attempts_month, month_key,
-- last_attempt_at). The row lock (FOR UPDATE) serialises claims: of two
-- concurrent ones, the second waits and then sees the first's lease.
create function public.fx_claim_refresh(p_lease_seconds integer)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_now timestamptz;
  v_month text;
  st public.fx_refresh_state;
  newest record;
  due timestamptz;
  token uuid;
begin
  if p_lease_seconds is null then
    raise exception 'NULL_INPUT' using errcode = '22004';
  end if;
  -- Long enough for the provider's 10 s timeout and the apply; short
  -- enough that a crashed run frees the slot within minutes.
  if p_lease_seconds not between 10 and 300 then
    raise exception 'LEASE_SECONDS_INVALID' using errcode = '22023';
  end if;

  select * into strict st from public.fx_refresh_state where id for update;
  -- The clock once the lock is held: a claim that queued behind another
  -- judges (and dates its lease) from when it actually runs.
  v_now := clock_timestamp();
  v_month := to_char(v_now at time zone 'UTC', 'YYYY-MM');

  if st.lease_until > v_now then
    return null;
  end if;
  if st.breaker_until > v_now then
    return null;
  end if;
  -- least() skips a NULL, so a first-ever run needs the explicit test.
  if st.last_attempt_at is not null
     and least(st.last_attempt_at, v_now) + interval '15 minutes' > v_now then
    return null;
  end if;

  select s.provider_updated_at, s.next_update_at into newest
    from public.fx_snapshots s
   where s.provider_updated_at <= v_now + interval '5 minutes'
     and not s.quarantined
   order by s.provider_updated_at desc
   limit 1;
  if found then
    due := least(newest.next_update_at,
                 newest.provider_updated_at + interval '25 hours');
    if due > v_now then
      return null;
    end if;
  end if;

  if st.month_key is distinct from v_month then
    st.attempts_month := 0;
  end if;
  if st.attempts_month >= 60 then
    return null;
  end if;

  token := gen_random_uuid();
  update public.fx_refresh_state s
     set lease_token = token,
         lease_until = v_now + make_interval(secs => p_lease_seconds),
         last_attempt_at = v_now,
         month_key = v_month,
         attempts_month = st.attempts_month + 1
   where s.id;
  return token;
end
$$;

-- The token rule both closing RPCs share: p_token is the live lease's
-- token and the lease hasn't expired. Locks the state row, then reads the
-- clock (clock_timestamp(), not the transaction's start), and returns that
-- instant for the caller's own time maths. Raises LEASE_NOT_HELD (PT409)
-- otherwise: an expired run, even one that waited on the lock past its
-- expiry, or a token from another run, never writes.
create function public.fx_hold_lease(p_token uuid)
returns timestamptz
language plpgsql
volatile
security invoker
set search_path = ''
as $$
declare
  st public.fx_refresh_state;
  v_now timestamptz;
begin
  if p_token is null then
    raise exception 'NULL_INPUT' using errcode = '22004';
  end if;
  select * into strict st from public.fx_refresh_state where id for update;
  v_now := clock_timestamp();
  if st.lease_token is distinct from p_token or st.lease_until <= v_now then
    raise exception 'LEASE_NOT_HELD' using errcode = 'PT409';
  end if;
  return v_now;
end
$$;

-- Store one provider answer (1 USD = rate quote) under the lease, in one
-- transaction: the snapshot and its rates, then the state (success,
-- failures reset, lease released). Refused, with nothing written:
-- - LEASE_NOT_HELD: see fx_hold_lease;
-- - INVALID_TIMES: a time that is NULL-free but infinite, or a next
--   update not after the update (provider.ts refuses the same);
-- - SNAPSHOT_IN_FUTURE: updated more than 5 minutes ahead of now;
-- - SNAPSHOT_NOT_NEWER: not newer than the newest TRUSTED snapshot (no
--   duplicate, no out-of-order answer). An accepted answer is never
--   dated past the skew, so it can't collide with an untrusted row's
--   (unique) time. A stored snapshot dated more than 5 minutes ahead of the clock
--   (a clock that went back, or a bad row) is untrusted: it doesn't block
--   a real answer, so the refresher recovers instead of spending its
--   budget on refusals; fx_pair skips it the same way;
-- - INVALID_RATES: p_rates is not a JSON object;
-- - INVALID_RATE (detail: the quote): a supported quote whose rate is not
--   a decimal string within the stored domain (> 0, <= 1e9, at most 12
--   decimals). One bad value and none is trusted;
-- - NO_RATES: no supported quote other than USD.
-- Filtering: unknown codes are ignored (the answer carries ~160); USD is
-- dropped (implicit, rate 1); a supported quote that is absent is just
-- absent (fx_pair falls back for it). next_update_at is stored capped at
-- updated + 25 h. Returns {"snapshot_id": text, "quotes": count}.
create function public.fx_apply_snapshot(
  p_token uuid,
  p_provider_updated_at timestamptz,
  p_next_update_at timestamptz,
  p_rates jsonb
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_now timestamptz;
  k text;
  v jsonb;
  t text;
  r numeric;
  quotes text[] := '{}';
  rates numeric[] := '{}';
  sid bigint;
begin
  if p_token is null or p_provider_updated_at is null
     or p_next_update_at is null or p_rates is null then
    raise exception 'NULL_INPUT' using errcode = '22004';
  end if;
  v_now := public.fx_hold_lease(p_token);

  if not isfinite(p_provider_updated_at) or not isfinite(p_next_update_at)
     or p_next_update_at <= p_provider_updated_at then
    raise exception 'INVALID_TIMES' using errcode = '22023';
  end if;
  if p_provider_updated_at > v_now + interval '5 minutes' then
    raise exception 'SNAPSHOT_IN_FUTURE' using errcode = '22023';
  end if;
  if exists (select 1 from public.fx_snapshots s
              where s.provider_updated_at >= p_provider_updated_at
                and s.provider_updated_at <= v_now + interval '5 minutes'
                and not s.quarantined) then
    raise exception 'SNAPSHOT_NOT_NEWER' using errcode = '22023';
  end if;
  if jsonb_typeof(p_rates) is distinct from 'object' then
    raise exception 'INVALID_RATES' using errcode = '22023';
  end if;

  for k, v in select e.key, e.value from jsonb_each(p_rates) as e
               order by e.key collate "C" loop
    -- Supported, and not USD; anything else is skipped unread.
    continue when k collate "C" !~ '^[A-Z]{3}$' or k = 'USD';
    begin
      perform money.minor_units(k);
    exception when sqlstate '22023' then
      continue;
    end;
    -- The stored domain (the column's own check, applied before the
    -- insert so the error names the quote): a plain decimal string.
    t := case when jsonb_typeof(v) = 'string' then v #>> '{}' end;
    if t is null or t collate "C" !~ '^(0|[1-9][0-9]{0,9})(\.[0-9]{1,12})?$' then
      raise exception 'INVALID_RATE' using errcode = '22023', detail = k;
    end if;
    r := t::numeric;
    if r <= 0 or r > 1000000000 then
      raise exception 'INVALID_RATE' using errcode = '22023', detail = k;
    end if;
    quotes := quotes || k;
    rates := rates || r;
  end loop;
  if cardinality(quotes) = 0 then
    raise exception 'NO_RATES' using errcode = '22023';
  end if;

  insert into public.fx_snapshots (provider_updated_at, next_update_at)
  values (p_provider_updated_at,
          least(p_next_update_at, p_provider_updated_at + interval '25 hours'))
  returning id into sid;
  insert into public.fx_snapshot_rates (snapshot_id, quote, rate)
  select sid, q, x from unnest(quotes, rates) as u(q, x);
  -- This answer supersedes every untrusted (future-dated) snapshot: they
  -- stay out for good, even once the clock passes their date.
  with flagged as (
    update public.fx_snapshots s
       set quarantined = true
     where s.provider_updated_at > v_now + interval '5 minutes'
       and not s.quarantined
    returning s.id
  )
  insert into public.fx_snapshot_quarantine (snapshot_id, superseded_by)
  select f.id, sid from flagged f;

  update public.fx_refresh_state s
     set last_success_at = v_now,
         failures = 0,
         last_error_code = null,
         lease_token = null,
         lease_until = null
   where s.id;

  return jsonb_build_object('snapshot_id', sid::text,
                            'quotes', cardinality(quotes));
end
$$;

-- Record a failed run under the lease (same token rule) and release it.
-- p_code is the route's own code (an FxError code or a provider
-- error-type), never error text. Quota and credential codes open the
-- breaker for 24 h; any other is transient: no breaker, and the claim's
-- 15-minute cooldown (from last_attempt_at) applies. Returns when the
-- breaker closes, or NULL when it is closed (an expired breaker_until
-- from an earlier failure counts as closed), so the route can report it.
create function public.fx_record_failure(p_token uuid, p_code text)
returns timestamptz
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_now timestamptz;
  v_breaker timestamptz;
begin
  if p_token is null or p_code is null then
    raise exception 'NULL_INPUT' using errcode = '22004';
  end if;
  if p_code collate "C" !~ '^[A-Za-z0-9_-]{1,40}$' then
    raise exception 'FAILURE_CODE_INVALID' using errcode = '22023';
  end if;
  v_now := public.fx_hold_lease(p_token);

  update public.fx_refresh_state s
     set failures = s.failures + 1,
         last_error_code = p_code,
         breaker_until = case
           when p_code in ('quota-reached', 'invalid-key', 'inactive-account',
                           'MISSING_KEY', 'INVALID_KEY_FORMAT')
             then v_now + interval '24 hours'
           else s.breaker_until
         end,
         lease_token = null,
         lease_until = null
   where s.id
  returning case when s.breaker_until > v_now then s.breaker_until end
    into v_breaker;
  return v_breaker;
end
$$;

revoke all on function
  public.fx_claim_refresh(integer),
  public.fx_hold_lease(uuid),
  public.fx_apply_snapshot(uuid, timestamptz, timestamptz, jsonb),
  public.fx_record_failure(uuid, text)
  from public, anon, authenticated, service_role;
grant execute on function
  public.fx_claim_refresh(integer),
  public.fx_apply_snapshot(uuid, timestamptz, timestamptz, jsonb),
  public.fx_record_failure(uuid, text)
  to service_role;

-- fx_pair (#125), now skipping untrusted snapshots: one dated more than
-- 5 minutes ahead of the clock (policy.ts MAX_CLOCK_SKEW_MS). Body
-- otherwise unchanged; same grants (CREATE OR REPLACE keeps them, restated
-- below). now() is right here: a STABLE read takes no lock to wait on.
create or replace function public.fx_pair(p_from text, p_to text)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_from constant text := public.clean_currency(p_from);
  v_to constant text := public.clean_currency(p_to);
  v_snapshot record;
  v_rate numeric;
begin
  if v_from collate "C" = v_to then
    return jsonb_build_object('rate', '1', 'snapshot_id', null,
                              'provider_updated_at', null,
                              'next_update_at', null);
  end if;

  select s.id, s.provider_updated_at, s.next_update_at,
         case when v_from collate "C" = 'USD' then 1 else rf.rate end as from_usd,
         case when v_to collate "C" = 'USD' then 1 else rt.rate end as to_usd
    into v_snapshot
    from public.fx_snapshots s
    left join public.fx_snapshot_rates rf
      on rf.snapshot_id = s.id and rf.quote collate "C" = v_from
    left join public.fx_snapshot_rates rt
      on rt.snapshot_id = s.id and rt.quote collate "C" = v_to
   where (v_from collate "C" = 'USD' or rf.rate is not null)
     and (v_to collate "C" = 'USD' or rt.rate is not null)
     -- Trusted only (#12 step 2): a snapshot dated more than 5 minutes
     -- ahead of now is skipped, as fx_claim_refresh and fx_apply_snapshot
     -- skip it, so the snapshot the refresher recovers with is the one
     -- served. A recovery quarantines it for good (fx_snapshot_quarantine),
     -- so it stays out once the clock passes its date.
     and s.provider_updated_at <= now() + interval '5 minutes'
     and not s.quarantined
   order by s.provider_updated_at desc
   limit 1;
  if not found then
    return null;
  end if;

  v_rate := money.cross_rate(v_snapshot.from_usd, v_snapshot.to_usd);
  if v_rate is null then
    return null;
  end if;
  return jsonb_build_object(
    'rate', v_rate::text,
    'snapshot_id', v_snapshot.id::text,
    'provider_updated_at', v_snapshot.provider_updated_at,
    'next_update_at', v_snapshot.next_update_at);
end
$$;

revoke all on function public.fx_pair(text, text)
  from public, anon, authenticated, service_role;
grant execute on function public.fx_pair(text, text) to authenticated;

notify pgrst, 'reload schema';
