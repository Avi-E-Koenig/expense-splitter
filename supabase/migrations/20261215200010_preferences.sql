-- #27: a user's preferences (docs/preferences.md). One profiles row per
-- user (guests too: a guest is an anonymous auth user, and the #18 upgrade
-- keeps the id, so the row carries over). Read through RLS, own row only;
-- written only through set_preferences, like every other write: no API
-- role has a write grant (the post-migrate check enforces it).

create table public.profiles (
  user_id uuid primary key references auth.users (id) on delete cascade,
  -- NULL: no preference (new groups start in USD).
  default_currency text
    check (default_currency is null or money.minor_units(default_currency) >= 0),
  -- Styles, not locales; the app maps each to one ('auto' follows the
  -- request).
  number_format text not null default 'auto'
    check (number_format in ('auto', '1,234.56', '1.234,56', '1 234,56',
                             '1''234.56')),
  theme text not null default 'system'
    check (theme in ('system', 'light', 'dark')),
  updated_at timestamptz not null default now()
);

create function public.touch_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end
$$;

create trigger profiles_touch before update on public.profiles
  for each row execute function public.touch_updated_at();

alter table public.profiles enable row level security;
create policy profiles_select on public.profiles
  for select to authenticated using (user_id = (select auth.uid()));

revoke all on public.profiles from public, anon, authenticated, service_role;
grant select on public.profiles to authenticated;
revoke all on function public.touch_updated_at()
  from public, anon, authenticated, service_role;

-- The caller's row only (no user id argument). NULL leaves a field
-- unchanged, never resets it; on the first save a NULL field takes the
-- column default. p_default_currency = '' clears it to NULL ("no
-- preference"); '' for the others is invalid. No receipt: it has no
-- ledger effect, and a retry sets the same values again.
create function public.set_preferences(
  p_default_currency text,
  p_number_format text,
  p_theme text
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  uid uuid := auth.uid();
  v_currency text;
  r public.profiles;
begin
  if uid is null then
    raise exception 'NOT_AUTHENTICATED' using errcode = '42501';
  end if;
  if p_default_currency is not null and p_default_currency <> '' then
    v_currency := public.clean_currency(p_default_currency);
  end if;
  if p_number_format is not null
     and p_number_format not in ('auto', '1,234.56', '1.234,56', '1 234,56',
                                 '1''234.56') then
    raise exception 'NUMBER_FORMAT_INVALID' using errcode = '22023';
  end if;
  if p_theme is not null and p_theme not in ('system', 'light', 'dark') then
    raise exception 'THEME_INVALID' using errcode = '22023';
  end if;

  insert into public.profiles as p
    (user_id, default_currency, number_format, theme)
  values (uid, v_currency, coalesce(p_number_format, 'auto'),
          coalesce(p_theme, 'system'))
  on conflict (user_id) do update
     set default_currency = case when p_default_currency is null
                                 then p.default_currency
                                 else excluded.default_currency end,
         number_format = coalesce(p_number_format, p.number_format),
         theme = coalesce(p_theme, p.theme)
  returning p.* into r;

  return jsonb_build_object(
    'default_currency', r.default_currency,
    'number_format', r.number_format,
    'theme', r.theme,
    'updated_at', r.updated_at);
end
$$;

revoke all on function public.set_preferences(text, text, text)
  from public, anon, authenticated, service_role;
grant execute on function public.set_preferences(text, text, text)
  to authenticated;
