#!/usr/bin/env bash
# Run supabase/checks/post-migrate.sql against a database that was just
# migrated. Read-only; a miss exits non-zero. Prints the owner NOTICE and
# one "post-migrate checks: OK" line.
# Usage: scripts/post-migrate-check.sh <db-url>
#   The password, if any, comes from PGPASSWORD (never in the URL).
set -euo pipefail
set +x # never trace: the caller's environment holds the password

url="${1:?db url}"
root="$(cd "$(dirname "$0")/.." && pwd)"
command -v psql >/dev/null || { echo "post-migrate: psql not found" >&2; exit 1; }
# Give up on an unreachable database after 10 s; the SQL file sets its own
# statement_timeout (SET LOCAL, which also works through the pooler).
export PGCONNECT_TIMEOUT="${PGCONNECT_TIMEOUT:-10}"
psql "$url" -X -q -At -v ON_ERROR_STOP=1 -f "$root/supabase/checks/post-migrate.sql"
