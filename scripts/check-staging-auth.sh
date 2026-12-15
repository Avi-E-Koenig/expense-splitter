#!/usr/bin/env bash
# One harmless call to the staging API with the publishable key: proves the
# candidate can reach staging, and that staging's auth stays locked down
# (#3): sign-up, anonymous sign-in and Google OAuth all off.
# Env: NEXT_PUBLIC_SUPABASE_URL, NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY.
set -euo pipefail

settings="$(curl -sf --max-redirs 0 --max-time 30 \
  -H "apikey: ${NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY:?}" \
  "${NEXT_PUBLIC_SUPABASE_URL:?}/auth/v1/settings")" ||
  { echo "staging auth: FAIL: settings endpoint unreachable" >&2; exit 1; }

SETTINGS="$settings" node -e '
  const s = JSON.parse(process.env.SETTINGS)
  const errors = []
  if (s.disable_signup !== true) errors.push("public sign-up is on")
  if (s.external?.anonymous_users !== false) errors.push("anonymous sign-in is on")
  if (s.external?.google !== false) errors.push("Google OAuth is on")
  if (errors.length) { console.error("staging auth: FAIL: " + errors.join("; ")); process.exit(1) }
  console.log("staging auth: OK (sign-up, anonymous, Google off)")
'
