#!/usr/bin/env bash
# Harmless calls to the production API with the publishable key (#4): proves
# production auth is configured as decided, and that CAPTCHA guards the
# public entry points.
#   settings: email + Google + anonymous sign-in on, public sign-up on,
#             email confirmation required (no autoconfirm)
#   anonymous sign-in without a CAPTCHA token  -> rejected (no user created)
#   email sign-up without a CAPTCHA token      -> rejected (no user created)
# Env: NEXT_PUBLIC_SUPABASE_URL, NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY
# (e.g. `set -a; . ~/.config/expense-splitter/.env; set +a` in a subshell).
#
# --settings-only: the settings assertions alone, one public GET and nothing
# that can create a user or send mail. release.yml runs that after "Smoke
# production" (#45).
#
# Without it, run it by hand only, never from CI or a schedule. The two probes are real
# requests: if CAPTCHA were ever off,
#   - the anonymous probe would CREATE a real anonymous user, and
#   - the email probe would try to send a confirmation email to
#     captcha-probe@invalid.example (an RFC 2606 domain: it bounces) and
#     leave an unconfirmed user.
# The script then fails. Cleanup: list the users (Dashboard -> Auth -> Users,
# or node scripts/smoke-auth-user.mjs find captcha-probe@invalid.example),
# delete the probe users in the dashboard, and turn CAPTCHA back on with
# scripts/configure-prod-auth.sh C.
set -euo pipefail

# Exactly no argument, or exactly one --settings-only: anything else could
# fall through to the probes.
settings_only=false
if (($# == 1)) && [[ "$1" == --settings-only ]]; then
  settings_only=true
elif (($# != 0)); then
  echo "usage: scripts/check-prod-auth.sh [--settings-only]" >&2; exit 1
fi
for name in NEXT_PUBLIC_SUPABASE_URL NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY; do
  [[ -n "${!name-}" ]] || { echo "prod auth: FAIL: $name is not set" >&2; exit 1; }
done

prod_ref="$(node -p 'require("./supabase/targets.json").production')"
[[ "${NEXT_PUBLIC_SUPABASE_URL:?}" == "https://${prod_ref}.supabase.co" ]] ||
  { echo "prod auth: FAIL: NEXT_PUBLIC_SUPABASE_URL is not production's API URL" >&2; exit 1; }
[[ "${NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY:?}" =~ ^sb_publishable_[A-Za-z0-9_-]+$ ]] ||
  { echo "prod auth: FAIL: NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY is not a publishable key" >&2; exit 1; }

tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
# Every curl starts with -q, so no ~/.curlrc can add a request or change
# the method.
api() { # <method> <path> [json body]: prints "<http status> <error_code>"
  local status
  status="$(curl -q -s --max-redirs 0 --max-time 30 -X "$1" \
    -H "apikey: ${NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY}" -H 'Content-Type: application/json' \
    ${3:+--data "$3"} -o "$tmp/body" -w '%{http_code}' "${NEXT_PUBLIC_SUPABASE_URL}$2")"
  # Only the error code leaves the body: a success would hold a session.
  printf '%s %s\n' "$status" "$(node -e '
    try { const b = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"))
      const code = b.error_code ?? b.code
      // Only codes this script expects are printed; anything else is "other".
      const known = ["captcha_failed", "anonymous_provider_disabled", "signup_disabled",
        "over_request_rate_limit", "validation_failed", "email_address_invalid", "weak_password"]
      process.stdout.write(known.includes(code) ? code : "other") } catch { process.stdout.write("malformed") }' "$tmp/body")"
}

errors=()
settings="$(curl -q -sf --max-redirs 0 --max-time 30 \
  -H "apikey: ${NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY}" \
  "${NEXT_PUBLIC_SUPABASE_URL}/auth/v1/settings")" ||
  { echo "prod auth: FAIL: settings endpoint unreachable" >&2; exit 1; }
# The parser's exit status is checked (a process substitution would hide it).
setting_errors="$(SETTINGS="$settings" node -e '
  let s
  try { s = JSON.parse(process.env.SETTINGS) } catch { console.error("malformed"); process.exit(2) }
  if (s.disable_signup !== false) console.log("public sign-up is off")
  if (s.mailer_autoconfirm !== false) console.log("email confirmation is not required")
  if (s.external?.email !== true) console.log("email sign-in is off")
  if (s.external?.google !== true) console.log("Google OAuth is off")
  if (s.external?.anonymous_users !== true) console.log("anonymous sign-in is off")
' 2>/dev/null)" || { echo "prod auth: FAIL: settings response is malformed" >&2; exit 1; }
while IFS= read -r line; do [[ -n "$line" ]] && errors+=("$line"); done <<<"$setting_errors"

if [[ "$settings_only" == true ]]; then
  if ((${#errors[@]})); then
    printf 'prod auth: FAIL: %s\n' "${errors[@]}" >&2
    exit 1
  fi
  echo "prod auth: OK (settings only: email, Google, anonymous on; confirmation required)"
  exit 0
fi

# A request without a captcha_token must fail with captcha_failed: anything
# else (a 200 especially) means CAPTCHA is not guarding that entry point.
read -r status code < <(api POST /auth/v1/signup '{}')
[[ "$status" == 400 && "$code" == captcha_failed ]] ||
  errors+=("anonymous sign-in without a token gave HTTP $status $code, expected 400 captcha_failed")
read -r status code < <(api POST /auth/v1/signup '{"email":"captcha-probe@invalid.example","password":"not-used-0-Aa"}')
[[ "$status" == 400 && "$code" == captcha_failed ]] ||
  errors+=("email sign-up without a token gave HTTP $status $code, expected 400 captcha_failed")

if ((${#errors[@]})); then
  printf 'prod auth: FAIL: %s\n' "${errors[@]}" >&2
  exit 1
fi
echo "prod auth: OK (email, Google, anonymous on; confirmation required; CAPTCHA rejects token-less anonymous sign-in and sign-up)"
