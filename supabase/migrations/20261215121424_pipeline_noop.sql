-- No-op migration: proves the release pipeline applies migrations to
-- staging, then production, before the deploy (#3). Changes nothing;
-- kept so the migration history matches every environment.
select 1;
