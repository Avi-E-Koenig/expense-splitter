#!/usr/bin/env bash
# #17's hosted auth acceptance against staging (#75): the release workflow
# runs it in smoke-staging, against the candidate it started.
#   1. staging's email-link redirects (read-only)
#   2. e2e-hosted/: confirmation and reset links, password policy, with one
#      throwaway user e2e+rel-<tag>@example.com, marked
#      app_metadata.acceptance by the admin API
#   3. always, pass or fail: delete that user and any marked e2e+rel- user
#      over an hour old (a run that died before its cleanup)
# Usage: scripts/hosted-acceptance.sh <tag>   (tag: [a-z0-9-], e.g. r123-1)
# Env: NEXT_PUBLIC_SUPABASE_URL, NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
# SUPABASE_SECRET_KEY (staging's; never printed), BASE_URL (the candidate,
# default http://localhost:3100).
#
# The cleanup is an EXIT trap, not a workflow step with `if: always()`:
# check-release-order.mjs rejects always() anywhere in a release job (it
# keeps a migration from running after a failed freshness check). A run
# cancelled mid-step can skip the trap; the next run's sweep catches that
# after an hour, or `node scripts/hosted-admin.mjs cleanup --all-marked` now.
set -euo pipefail
set +x

tag="${1:?usage: hosted-acceptance.sh <tag>}"
[[ "$tag" =~ ^[a-z0-9-]{1,50}$ ]] || { echo "hosted acceptance: bad tag" >&2; exit 1; }
export HOSTED_E2E_EMAIL="e2e+rel-${tag}@example.com"

cleanup() {
  local status=$?
  node scripts/hosted-admin.mjs cleanup "$HOSTED_E2E_EMAIL" || status=1
  exit "$status"
}
trap cleanup EXIT

# Staging's site URL is the CI candidate's origin, wherever this run's
# candidate is: the check is of Auth's config, not of the server.
node scripts/check-auth-links.mjs staging http://localhost:3100
npx playwright test -c playwright.hosted.config.ts
