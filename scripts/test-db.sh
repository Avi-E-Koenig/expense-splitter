#!/usr/bin/env bash
# Run the database tests (test/db/**) against a running local Supabase stack.
# DB_URL defaults to this repo's stack (`supabase status`); set
# SUPABASE_WORKDIR to read another stack's status instead, or DB_URL to
# skip the lookup. Extra arguments go to vitest. test/db/pool.ts refuses
# any DB_URL that isn't a local stack (test/db/local-url.ts).
set -euo pipefail

if [[ -z "${DB_URL:-}" ]]; then
  status="$(npx supabase status -o env --workdir "${SUPABASE_WORKDIR:-.}")"
  DB_URL="$(sed -n 's/^DB_URL="\(.*\)"$/\1/p' <<<"$status")"
  [[ -n "$DB_URL" ]] || { echo "test-db: no DB_URL from supabase status; is the stack running?" >&2; exit 1; }
  export DB_URL
fi

exec npx vitest run --config vitest.db.config.mts "$@"
