#!/usr/bin/env bash
# Run the database tests (test/db/**) against a running local Supabase stack.
# DB_URL, API_URL, PUBLISHABLE_KEY and SERVICE_ROLE_KEY default to this
# repo's stack (`supabase status`); set SUPABASE_WORKDIR to read another
# stack's status instead, or all four to skip the lookup. Extra arguments
# go to vitest. test/db refuses any DB_URL or API_URL that isn't a local
# stack (test/db/local-url.ts). The keys are the local stack's demo keys.
set -euo pipefail

vars=(DB_URL API_URL PUBLISHABLE_KEY SERVICE_ROLE_KEY)
missing=0
for v in "${vars[@]}"; do [[ -n "${!v:-}" ]] || missing=1; done
if (( missing )); then
  status="$(npx supabase status -o env --workdir "${SUPABASE_WORKDIR:-.}")"
  for v in "${vars[@]}"; do
    [[ -n "${!v:-}" ]] && continue
    value="$(sed -n "s/^$v=\"\(.*\)\"$/\1/p" <<<"$status")"
    [[ -n "$value" ]] || { echo "test-db: no $v from supabase status; is the stack running?" >&2; exit 1; }
    export "$v=$value"
  done
fi

exec npx vitest run --config vitest.db.config.mts "$@"
