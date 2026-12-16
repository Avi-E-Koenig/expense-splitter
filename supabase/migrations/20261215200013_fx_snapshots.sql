-- #12, step 1: the market-rate cache and its one read path (docs/fx.md
-- §2–3). The refresher's state and RPCs and the write-RPC changes come in
-- later PRs; nothing here writes a rate.
--
-- - fx_snapshots / fx_snapshot_rates: whole provider answers (base USD),
--   append-only. USD is implicit (rate 1) and never stored.
-- - money.cross_rate: A→B from the two USD legs, b / a rounded once,
--   half-even, to 12 decimals, in integers only.
-- - fx_pair(from, to): the newest snapshot holding BOTH legs, never legs
--   from two snapshots; that snapshot's times are the pair's freshness.
--   The preview and (later) the write RPCs share it, so they agree.
--
-- Privileges: authenticated reads both tables (market rates aren't secret;
-- guests are authenticated) and executes fx_pair. No API role writes
-- either table; the refresher will, through service_role-only definers.

-- One provider answer. provider_updated_at orders snapshots (unique: no
-- duplicate answer). The times must be finite: 'infinity' would make a
-- snapshot the newest, or fresh, forever (for the two provider times the
-- range check below implies it too; isfinite says it by name).
-- next_update_at is stored capped at updated + 25 h (lib/fx/policy.ts
-- MAX_UPDATE_INTERVAL_MS), and never before the update itself.
create table public.fx_snapshots (
  id bigint generated always as identity primary key,
  provider_updated_at timestamptz not null unique
    check (isfinite(provider_updated_at)),
  next_update_at timestamptz not null
    check (isfinite(next_update_at)),
  fetched_at timestamptz not null default now()
    check (isfinite(fetched_at)),
  check (next_update_at >= provider_updated_at
         and next_update_at <= provider_updated_at + interval '25 hours')
);

-- 1 USD = rate quote. Same bounds as expenses.fx_rate: NaN by name (it
-- sorts above every number), > 0 and <= 1e9 (so neither infinity), at most
-- 12 decimals. quote: a supported code other than USD, COLLATE "C" so
-- fx_pair's byte-wise lookups (quote collate "C" = …) can use the primary
-- key; under the default collation they could not.
create table public.fx_snapshot_rates (
  snapshot_id bigint not null references public.fx_snapshots (id),
  quote text collate "C" not null
    check (quote <> 'USD' and money.minor_units(quote) >= 0),
  rate numeric not null
    check (rate <> 'NaN' and rate > 0 and rate <= 1000000000
           and scale(rate) <= 12),
  primary key (snapshot_id, quote)
);

alter table public.fx_snapshots enable row level security;
alter table public.fx_snapshot_rates enable row level security;
create policy fx_snapshots_select on public.fx_snapshots
  for select to authenticated using (true);
create policy fx_snapshot_rates_select on public.fx_snapshot_rates
  for select to authenticated using (true);

revoke all on public.fx_snapshots, public.fx_snapshot_rates
  from public, anon, authenticated, service_role;
grant select on public.fx_snapshots, public.fx_snapshot_rates
  to authenticated;

-- A→B from 1 USD = from_usd A and 1 USD = to_usd B: to_usd / from_usd.
-- Each leg has at most 12 decimals, so it is an integer over 10^12:
-- from_usd = a / 10^12, to_usd = b / 10^12, and the rate is
-- round_half_even(b × 10^12, a) / 10^12, rounded once. Bounds: a, b are
-- in [1, 10^21] (legs in (0, 1e9]), so b × 10^12 <= 10^33, exact in
-- numeric. A leg of exactly 1 (USD) gives the other leg exactly, or its
-- inverse rounded the same way.
--
-- NULL when the rounded rate is 0 or above 1e9: no usable rate (`missing`
-- in docs/fx.md §3), never a clamped one. A bad leg raises, with
-- lib/money's codes: NULL_INPUT (22004), RATE_NOT_POSITIVE (NaN, ±Infinity,
-- <= 0), TOO_MANY_DECIMALS (> 12), TOO_LONG (> 1e9).
-- Returns the canonical numeric (no trailing zeros).
create or replace function money.cross_rate(from_usd numeric, to_usd numeric)
returns numeric
language plpgsql
immutable
security invoker
set search_path = ''
as $$
declare
  leg numeric;
  scaled numeric[] := '{}';
  rounded numeric;
begin
  if from_usd is null or to_usd is null then
    raise exception 'NULL_INPUT' using errcode = '22004';
  end if;
  foreach leg in array array[from_usd, to_usd] loop
    -- NaN by name: NaN <= 0 is false. ±Infinity: no scale.
    if leg = 'NaN'::numeric or leg <= 0 or leg = 'Infinity'::numeric then
      raise exception 'RATE_NOT_POSITIVE' using errcode = '22023';
    end if;
    if scale(leg) > 12 then
      raise exception 'TOO_MANY_DECIMALS' using errcode = '22023';
    end if;
    if leg > 1000000000 then
      raise exception 'TOO_LONG' using errcode = '22023';
    end if;
    scaled := scaled || money.require_integer(leg * 1000000000000);
  end loop;
  rounded := money.round_half_even(scaled[2] * 1000000000000, scaled[1]);
  if rounded = 0 or rounded > 1000000000000000000000 then
    return null;
  end if;
  -- × 10^-12, not ÷ 10^12: numeric division keeps only about 16
  -- significant digits (a rate near 1e9 would lose its last decimals);
  -- multiplication is exact.
  return trim_scale(rounded * 0.000000000001);
end
$$;

revoke all on function money.cross_rate(numeric, numeric)
  from public, anon, authenticated, service_role;

-- The rate for 1 p_from = rate p_to, from the cache. jsonb:
-- - same currency: {"rate": "1"} and null snapshot fields;
-- - a pair: {"rate", "snapshot_id", "provider_updated_at",
--   "next_update_at"}, all from the newest snapshot (by
--   provider_updated_at) that holds BOTH legs. When the newest omits a
--   leg, an older one that had both answers, with ITS older times, so a
--   stale leg is never shown as fresh. rate and snapshot_id are text;
-- - SQL NULL: no snapshot holds both legs, or the rounded rate is unusable
--   (money.cross_rate): the caller needs a manual rate.
-- Freshness (fresh/stale) is the caller's, from those times
-- (lib/fx/policy.ts). An unsupported or null code raises
-- UNSUPPORTED_CURRENCY / NULL_INPUT (clean_currency).
--
-- SECURITY DEFINER because money is owner-only (as for #27's readers);
-- STABLE and read-only: it takes no lock and writes nothing.
create function public.fx_pair(p_from text, p_to text)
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
