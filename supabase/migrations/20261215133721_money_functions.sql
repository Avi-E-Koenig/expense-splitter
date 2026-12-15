-- Money core in SQL (#6): allocate and convert, a port of lib/money/.
--
-- "TS previews, Postgres decides": the write RPCs compute allocations and
-- FX conversions here, so these functions must give exactly what the TS
-- reference gives (allocate.ts, convert.ts, decimal.ts, currencies.ts).
-- test/db/money.diff.test.ts proves it with generated inputs, rejections
-- included. Change both sides together, or that test fails.
--
-- Security:
-- - Schema `money` is not in the API's exposed schemas (config: public,
--   graphql_public), so PostgREST never serves these as RPCs.
-- - EXECUTE is revoked from PUBLIC, anon and authenticated, and nothing is
--   granted back. The later write RPCs are SECURITY DEFINER, owned by
--   postgres, so they call these as the owner; no client role needs them.
-- - Every function is IMMUTABLE (pure: same input, same output),
--   SECURITY INVOKER (no privilege change) and pins search_path = '' (every
--   name below is schema-qualified; nothing resolves through the caller's
--   search_path).
--
-- Errors: errcode 22023 (invalid_parameter_value), message = the TS error
-- code (NEGATIVE_TOTAL, RATE_NOT_POSITIVE, AMOUNT_OUT_OF_RANGE…). A null
-- argument TS's types can't express raises NULL_INPUT (22004).
--
-- Arithmetic: every product and sum is computed in numeric (arbitrary
-- precision, exact for integers) and range-checked before it is cast to
-- bigint, so an overflow is AMOUNT_OUT_OF_RANGE, never a cast error.
--
-- Re-runnable: create … if not exists / create or replace throughout.

create schema if not exists money;
revoke all on schema money from public;

-- One split participant: canonical lowercase UUID text, weight >= 0,
-- order = the member's sort order (a tie-breaker). Mirrors AllocationPart.
do $$
begin
  if not exists (
    select 1 from pg_catalog.pg_type t
    join pg_catalog.pg_namespace n on n.oid = t.typnamespace
    where n.nspname = 'money' and t.typname = 'allocation_part'
  ) then
    create type money.allocation_part as (
      id text,
      weight bigint,
      sort_order bigint
    );
  end if;
end
$$;

-- ISO 4217 minor units (decimal places). Same table as
-- lib/money/currencies.ts MINOR_UNITS; the differential test checks both
-- lists match.
create or replace function money.minor_units(currency text)
returns integer
language plpgsql
immutable
security invoker
set search_path = ''
as $$
begin
  case currency
    when 'USD', 'EUR', 'GBP', 'CAD', 'AUD', 'CHF', 'CNY', 'INR', 'MXN' then
      return 2;
    when 'JPY', 'KRW' then
      return 0;
    when 'KWD', 'BHD' then
      return 3;
    else
      raise exception 'UNSUPPORTED_CURRENCY'
        using errcode = '22023', detail = coalesce(currency, '<null>');
  end case;
end
$$;

-- decimal.ts checkRange: |amount| <= the scope's limit, else
-- AMOUNT_OUT_OF_RANGE. Takes numeric so a sum or product is checked BEFORE
-- the cast to bigint. Checks abs() explicitly: bigint allows -2^63, which
-- is one past the symmetric limit.
create or replace function money.check_range(amount numeric, scope text)
returns numeric
language plpgsql
immutable
security invoker
set search_path = ''
as $$
declare
  max_abs numeric;
begin
  max_abs := case scope
    when 'transaction' then 999999999999999          -- one transaction
    when 'aggregate' then 9223372036854775807        -- 2^63 - 1
  end;
  if max_abs is null then
    raise exception 'unknown amount scope: %', coalesce(scope, '<null>')
      using errcode = '22023';
  end if;
  if amount is null then
    raise exception 'NULL_INPUT' using errcode = '22004';
  end if;
  if abs(amount) > max_abs then
    raise exception 'AMOUNT_OUT_OF_RANGE' using errcode = '22023';
  end if;
  return amount;
end
$$;

-- num / den rounded to the nearest integer, exact halves to the even
-- neighbour (2.5 -> 2, 3.5 -> 4, -2.5 -> -2). Written out by hand because
-- Postgres round() rounds halves AWAY from zero (round(2.5) = 3).
-- Integer num and den only; den > 0. Mirrors convert.ts roundHalfEven.
create or replace function money.round_half_even(num numeric, den numeric)
returns numeric
language plpgsql
immutable
security invoker
set search_path = ''
as $$
declare
  magnitude numeric;
  quotient numeric;
  twice_remainder numeric;
begin
  if num is null or den is null then
    raise exception 'NULL_INPUT' using errcode = '22004';
  end if;
  if den <= 0 then
    raise exception 'den must be > 0' using errcode = '22023';
  end if;
  magnitude := abs(num);
  quotient := div(magnitude, den);              -- truncates: floor for >= 0
  twice_remainder := mod(magnitude, den) * 2;
  if twice_remainder > den
     or (twice_remainder = den and mod(quotient, 2) = 1) then
    quotient := quotient + 1;
  end if;
  return case when num < 0 then -quotient else quotient end;
end
$$;

-- Largest-remainder allocation; contract in lib/money/types.ts.
-- Validation in the same order as allocate.ts: the total, the list, then
-- each part in input order (id, duplicate, order, weight), then the weight
-- sum, so the same bad input reports the same code.
-- Leftover units go by: larger remainder, then the payer (only if in the
-- parts with weight > 0), then lower sort_order, then id by bytes
-- (COLLATE "C": a locale collation could order ids differently from JS).
-- Returns one row per part, in input order.
create or replace function money.allocate(
  total_minor bigint,
  parts money.allocation_part[],
  payer_id text
)
returns table (id text, amount_minor bigint)
language plpgsql
immutable
security invoker
set search_path = ''
as $$
declare
  part money.allocation_part;
  seen text[] := '{}';
  total_weight numeric := 0;
begin
  if total_minor is null then
    raise exception 'NULL_INPUT' using errcode = '22004';
  end if;
  if total_minor < 0 then
    raise exception 'NEGATIVE_TOTAL' using errcode = '22023';
  end if;
  if parts is null then
    raise exception 'NULL_INPUT' using errcode = '22004';
  end if;
  if coalesce(cardinality(parts), 0) = 0 then
    raise exception 'EMPTY_PARTS' using errcode = '22023';
  end if;

  foreach part in array parts loop
    if part is null or part.id is null or part.weight is null
       or part.sort_order is null then
      raise exception 'NULL_INPUT' using errcode = '22004';
    end if;
    if part.id !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
      raise exception 'INVALID_ID' using errcode = '22023', detail = part.id;
    end if;
    if part.id = any (seen) then
      raise exception 'DUPLICATE_ID' using errcode = '22023', detail = part.id;
    end if;
    seen := seen || part.id;
    -- 0 .. 2^53 - 1: JS Number.isSafeInteger, as allocate.ts requires.
    if part.sort_order < 0 or part.sort_order > 9007199254740991 then
      raise exception 'INVALID_ORDER' using errcode = '22023', detail = part.id;
    end if;
    if part.weight < 0 then
      raise exception 'NEGATIVE_WEIGHT' using errcode = '22023', detail = part.id;
    end if;
    total_weight := total_weight + part.weight;
  end loop;
  if total_weight = 0 then
    raise exception 'ZERO_TOTAL_WEIGHT' using errcode = '22023';
  end if;

  return query
  with shares as (
    -- Floor and remainder of total × weight / total_weight, in numeric:
    -- the product can exceed bigint. Every remainder is over the same
    -- total_weight, so remainders compare as plain integers.
    select
      u.ord,
      u.part_id,
      u.weight,
      u.sort_order,
      div(total_minor::numeric * u.weight, total_weight) as floor_amount,
      mod(total_minor::numeric * u.weight, total_weight) as remainder
    from unnest(parts) with ordinality as u(part_id, weight, sort_order, ord)
  ),
  ranked as (
    select
      s.*,
      total_minor - sum(s.floor_amount) over () as leftover,
      row_number() over (
        order by
          s.remainder desc,
          coalesce(s.part_id = payer_id and s.weight > 0, false) desc,
          s.sort_order asc,
          s.part_id collate "C" asc
      ) as rank
    from shares s
  )
  select
    r.part_id,
    (r.floor_amount + case when r.rank <= r.leftover then 1 else 0 end)::bigint
  from ranked r
  order by r.ord;
end
$$;

-- convert.ts convertMinor: FROM minor units to TO minor units at the rate
-- rate_num / rate_den ("1 FROM = rate TO", major units), rounded once,
-- half-even. Same checks in the same order: amount in transaction range,
-- rate num and den positive integers, result in transaction range. The
-- rate is a fraction (not one numeric) so composed and inverted rates stay
-- exact; amount × num can far exceed bigint, so it is computed in numeric.
create or replace function money.convert(
  amount_minor bigint,
  rate_num numeric,
  rate_den numeric,
  from_currency text,
  to_currency text
)
returns bigint
language plpgsql
immutable
security invoker
set search_path = ''
as $$
declare
  diff integer;
  factor_num numeric;
  factor_den numeric;
  result numeric;
begin
  perform money.check_range(amount_minor, 'transaction');
  if rate_num is null or rate_den is null
     or rate_num <= 0 or rate_den <= 0
     or rate_num <> trunc(rate_num) or rate_den <> trunc(rate_den) then
    raise exception 'RATE_NOT_POSITIVE' using errcode = '22023';
  end if;
  -- Minor-unit factor: rate × 10^(exp(TO) − exp(FROM)). A negative
  -- difference (KWD → JPY) scales the denominator instead.
  diff := money.minor_units(to_currency) - money.minor_units(from_currency);
  if diff >= 0 then
    factor_num := rate_num * trunc(10::numeric ^ diff);
    factor_den := rate_den;
  else
    factor_num := rate_num;
    factor_den := rate_den * trunc(10::numeric ^ (-diff));
  end if;
  -- TS reduces the fraction first; rounding is the same either way
  -- (scaling num and den scales the remainder test too).
  result := money.round_half_even(amount_minor * factor_num, factor_den);
  return money.check_range(result, 'transaction')::bigint;
end
$$;

revoke all on all functions in schema money from public, anon, authenticated;
