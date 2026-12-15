#!/usr/bin/env bash
# Apply pending migrations to one hosted Supabase project.
# Usage: scripts/db-push.sh <staging|production>
# Env (from the GitHub environment of the same name):
#   SUPABASE_PROJECT_REF     variable, must match supabase/targets.json
#   SUPABASE_DB_POOLER_HOST  variable, e.g. aws-0-eu-west-1.pooler.supabase.com
#   SUPABASE_DB_PASSWORD     secret
# Refuses to run unless every check passes, so swapped environment
# settings can't send staging's migrations to production or vice versa.
set -euo pipefail
set +x # never trace: the commands below hold the password

target="${1:-}"
fail() { echo "db-push: $*" >&2; exit 1; }

[[ "$target" == staging || "$target" == production ]] ||
  fail "usage: db-push.sh <staging|production>"
: "${SUPABASE_PROJECT_REF:?not set}" "${SUPABASE_DB_POOLER_HOST:?not set}" "${SUPABASE_DB_PASSWORD:?not set}"

root="$(cd "$(dirname "$0")/.." && pwd)"
# The post-migrate check needs psql: refuse before migrating, not after.
command -v psql >/dev/null || fail "psql not found (needed for the post-migrate checks)"
read_ref() { node -p "require('$root/supabase/targets.json')['$1'] || ''"; }
expected="$(read_ref "$target")"
other="$(read_ref "$([[ $target == staging ]] && echo production || echo staging)")"

[[ "$expected" =~ ^[a-z0-9]{20}$ ]] || fail "no valid $target ref in supabase/targets.json"
[[ "$expected" != "$other" ]] || fail "staging and production refs are identical"
[[ "$SUPABASE_PROJECT_REF" == "$expected" ]] ||
  fail "SUPABASE_PROJECT_REF ($SUPABASE_PROJECT_REF) is not the $target project ($expected)"
[[ "$SUPABASE_DB_POOLER_HOST" =~ ^aws-[0-9]+-[a-z0-9-]+\.pooler\.supabase\.com$ ]] ||
  fail "SUPABASE_DB_POOLER_HOST is not a Supabase pooler host"

# The pooler routes on the user name, postgres.<ref>: the ref checked above
# is the project we connect to. Session mode (5432) for DDL. TLS is verified
# against Supabase's root CA (supabase/prod-ca-2021.crt, from Supabase's
# download link; same fingerprint the pooler serves). The password goes in
# PGPASSWORD, never in the URL, so no derived form of it can reach a log.
export PGPASSWORD="$SUPABASE_DB_PASSWORD"
tls="sslmode=verify-full&sslrootcert=$root/supabase/prod-ca-2021.crt"
db_url="postgresql://postgres.${expected}@${SUPABASE_DB_POOLER_HOST}:5432/postgres?${tls}"

echo "db-push: migrating $target ($expected)"
npx supabase db push --db-url "$db_url" --dry-run
# Supabase CLI 3.x asks before any hosted change and, with no terminal to
# ask on (CI), refuses and changes nothing. --yes answers for this push
# only; the dry run above has already listed what it will apply.
npx supabase db push --db-url "$db_url" --yes
# Read-only checks through the same connection: what the migrations must
# have left in place (supabase/checks/post-migrate.sql). A miss fails the
# job, so a staging miss never reaches production.
echo "db-push: post-migrate checks on $target"
"$root/scripts/post-migrate-check.sh" "$db_url"
echo "db-push: $target is up to date"
