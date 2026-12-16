-- #12, step 3: validate the stale-at-save checks that
-- 20261216120000_fx_write_rpcs.sql added NOT VALID (GPT review of #137).
-- A separate migration, so a separate transaction: VALIDATE takes only
-- SHARE UPDATE EXCLUSIVE while it scans, and the previous file's ACCESS
-- EXCLUSIVE lock is already released. Every existing row has the column's
-- default (false), so both pass.
alter table public.expenses
  validate constraint expenses_fx_stale_at_save_market;
alter table public.settlements
  validate constraint settlements_fx_stale_at_save_market;
