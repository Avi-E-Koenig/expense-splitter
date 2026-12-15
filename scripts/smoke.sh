#!/usr/bin/env bash
# Smoke-test a running deployment: the home page loads and /api/health
# answers. Redirects are never followed.
# Usage:
#   scripts/smoke.sh <base-url> production
#       production reports availability only
#   scripts/smoke.sh <base-url> <expected-supabase-ref> <expected-vercel-env>
#       non-production must report that ref and env, and no credential
set -euo pipefail

base="${1:?base url}"
mode="${2:?production or expected ref}"
vercel_env="${3:-}"
fail() { echo "smoke: FAIL: $*" >&2; exit 1; }

opts=(-s --max-redirs 0 --max-time 30)

status="$(curl "${opts[@]}" -o /dev/null -w '%{http_code}' "$base/")"
[[ "$status" == 200 ]] || fail "GET / returned $status"

body="$(curl "${opts[@]}" -w '\n%{http_code}' "$base/api/health")"
[[ "${body##*$'\n'}" == 200 ]] || fail "GET /api/health returned ${body##*$'\n'}"

HEALTH="${body%$'\n'*}" MODE="$mode" VENV="$vercel_env" node -e '
  const h = JSON.parse(process.env.HEALTH)
  const { MODE, VENV } = process.env
  const errors = []
  if (h.ok !== true) errors.push("ok is not true")
  if (MODE === "production") {
    if (Object.keys(h).length !== 1) errors.push("production health exposes diagnostics")
  } else {
    if (h.supabaseRef !== MODE) errors.push(`supabaseRef ${h.supabaseRef}, expected ${MODE}`)
    if (h.vercelEnv !== VENV) errors.push(`vercelEnv ${h.vercelEnv}, expected ${VENV}`)
    if (h.privileged !== false) errors.push("a credential is present")
  }
  if (errors.length) { console.error("smoke: FAIL: " + errors.join("; ")); process.exit(1) }
  console.log("smoke: OK " + JSON.stringify(h))
'
