#!/usr/bin/env bash
# Release dry run only: apply the migrations to a fresh local Supabase
# database, adding a migration that really fails when FAIL_AT names this job.
# Usage: scripts/dry-run-migrate.sh <job-id>
set -euo pipefail

job="${1:?job id}"
if [[ "${FAIL_AT:-none}" == "$job" ]]; then
  echo "dry run: injecting a failing migration into $job"
  echo 'select 1/0; -- injected by the release dry run' \
    > supabase/migrations/99999999999999_dry_run_failure.sql
fi
# Only the database: the dry run needs no API, Studio or mail.
npx supabase start -x gotrue,realtime,storage-api,imgproxy,kong,mailpit,postgrest,postgres-meta,studio,edge-runtime,logflare,vector,supavisor
npx supabase db reset
# The same post-migrate checks a hosted push runs (scripts/db-push.sh).
db_url="$(npx supabase status -o env | sed -n 's/^DB_URL="\(.*\)"$/\1/p')"
"$(dirname "$0")/post-migrate-check.sh" "$db_url"
