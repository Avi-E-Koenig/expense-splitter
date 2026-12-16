# Preferences: #27

A user's settings: the default currency for new groups, the number format for amounts, and the theme. They are stored on the profile, one row per user. Guests have a row too, since a guest is an anonymous user.

This is the contract for L1's migration slot (after #72, #11 and #10). The UI is built against it and stays gated until the migration lands. Shapes in TypeScript: `lib/preferences/contract.ts`.

## Table: `public.profiles`

| column             | type                                 | rule                                                                                                |
| ------------------ | ------------------------------------ | --------------------------------------------------------------------------------------------------- |
| `user_id`          | `uuid` primary key                   | `references auth.users (id) on delete cascade`                                                      |
| `default_currency` | `text` null                          | a supported currency (the same list as `clean_currency`); `null` = no preference (the app uses USD) |
| `number_format`    | `text not null default 'auto'`       | `check (number_format in ('auto', '1,234.56', '1.234,56', '1 234,56', '1''234.56'))`                |
| `theme`            | `text not null default 'system'`     | `check (theme in ('system', 'light', 'dark'))`                                                      |
| `updated_at`       | `timestamptz not null default now()` | set by a `before update` trigger                                                                    |

- Number formats are **styles**, not locales. The app maps each one to a locale for `Intl`: `1,234.56` → en-US, `1.234,56` → de-DE, `1 234,56` → fr-FR, `1'234.56` → de-CH.
- `auto` follows the request's `Accept-Language` on pages that are already dynamic (group pages, settings). Static pages (landing, privacy) stay en-US.
- **RLS on, reads only.** One `select` policy where `user_id = auth.uid()`, for `authenticated`. API roles get no `insert`, `update` or `delete` grant, per the project rule that no API role writes any table (the post-migrate check enforces it). Every write goes through `set_preferences`. The row goes with its user (cascade).
- **The guest → account upgrade (#18)** keeps the same `auth.users` id (Supabase links the identity to the anonymous user). So the row, and the guest's preferences, carry over as they are. Deleting an account, or cleaning up an expired guest, deletes the row with the user.

## RPC: `set_preferences(p_default_currency text, p_number_format text, p_theme text) returns jsonb`

- `security definer`, `set search_path = ''`, like every other write. It takes no user id: it upserts the row of `auth.uid()` only, so it can never touch anyone else's. It must be a definer because the validation helpers (`public.clean_currency`, the `money` schema) are revoked from `authenticated`, and API roles have no write grants on the table.
- **A null argument means "leave unchanged"**, never a reset. This lets one field be saved at a time. On the first save (no row yet), a null field takes the column default.
- **`p_default_currency = ''` clears** the default currency back to `null` ("no preference"). This sentinel applies to that argument only; `''` for the other two is invalid (`NUMBER_FORMAT_INVALID`, `THEME_INVALID`).
- Validation, raised as the message like the ledger RPCs:
  - `NOT_AUTHENTICATED` (`42501`): no `auth.uid()`.
  - `UNSUPPORTED_CURRENCY` (`22023`): not a supported code.
  - `NUMBER_FORMAT_INVALID` (`22023`): not one of the five styles.
  - `THEME_INVALID` (`22023`): not system, light or dark.
- Returns the row as stored: `{ "default_currency": "EUR" | null, "number_format": "1.234,56", "theme": "dark", "updated_at": "…" }`.
- **No receipt or request id.** It is idempotent and last-write-wins: preferences have no ledger effect, so a retried save simply sets the same values again.
- `revoke all … from public, anon`; `grant execute on function public.set_preferences(text, text, text) to authenticated` (anonymous guests sign in as `authenticated`).

## Reading

A plain `select default_currency, number_format, theme from profiles where user_id = auth.uid()` through RLS. No row, an unknown value or a missing column all mean the defaults: the app merges what it reads with `DEFAULT_PREFERENCES` (`mergePreferences`), so an old row or a newer column never breaks a page.

## Tests for the migration

- RLS: a user can't read another user's row, and anon gets nothing. `authenticated` can't insert, update or delete `profiles` directly.
- `set_preferences`:
  - Each null argument leaves that field unchanged.
  - `p_default_currency = ''` clears it to null; `''` for the format or theme is refused.
  - The first save creates the row with the defaults for any null fields.
  - Each invalid value raises its code.
  - `updated_at` advances on update.
- Cascade: deleting the user deletes the row.
- An anonymous (guest) user can save and read their own row.
