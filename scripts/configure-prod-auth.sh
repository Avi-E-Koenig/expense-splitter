#!/usr/bin/env bash
# Apply one batch of production Supabase Auth settings (#4) through the
# Management API, for the maintainer to run. Secrets come from the private
# env file and are never printed: the PATCH response (which can echo them) is
# discarded, and the follow-up GET compares secrets without showing them.
#
# Usage: scripts/configure-prod-auth.sh <A|B|C|D|D-rollback> [env-file]
#   A  Site URL https://split.avi-koenig.dev, redirect allow-list
#      (/auth/callback only), Forward Email SMTP sending as
#      noreply@avi-koenig.dev ("Expense Splitter")
#   B  Google provider on (GOOGLE_OAUTH_CLIENT_ID, GOOGLE_OAUTH_CLIENT_SECRET)
#   C  CAPTCHA on with Turnstile (TURNSTILE_SECRET_KEY), anonymous sign-in on,
#      manual identity linking on (guest conversion with linkIdentity)
#   D  Email templates from supabase/templates/ (sign-up confirmation,
#      password reset, email change: token_hash links to /auth/callback, #17),
#      the email rate limit raised to 30 an hour, password minimum 8, and
#      reauthentication for a password change from an old session. No
#      secrets. First checks the settings A and C made (site URL, email
#      confirmation, double email-change confirmation, CAPTCHA) and saves
#      the current values of every field it changes to a chmod-600 backup
#      file in ~/.config/expense-splitter/.
#   D-rollback  Restores a D backup: BACKUP=<file> (the path D printed).
# Default env file: ~/.config/expense-splitter/.env (chmod 600).
# Needs the Supabase CLI login (~/.supabase/access-token).
# Run without CONFIRM for a preflight that changes nothing. Confirm by typing
# the project ref at the prompt, or (no terminal, e.g. Claude Code's `!`)
# pass CONFIRM=<project ref>.
set -euo pipefail
set +x # never trace: the commands below handle secret values

batch="${1:?usage: configure-prod-auth.sh <A|B|C|D|D-rollback> [env-file]}"
env_file="${2:-$HOME/.config/expense-splitter/.env}"
token_file="$HOME/.supabase/access-token"
site="https://split.avi-koenig.dev"
fail() { echo "configure-prod-auth: $*" >&2; exit 1; }

[[ "$batch" =~ ^([ABCD]|D-rollback)$ ]] || fail "unknown batch: $batch (A, B, C, D or D-rollback)"
[[ -f "$env_file" ]] || fail "no such file: $env_file"
[[ "$(stat -c %a "$env_file")" == 600 ]] || fail "$env_file must be chmod 600"
[[ -s "$token_file" ]] || fail "no Supabase CLI login ($token_file)"
ref="$(node -p "require('./supabase/targets.json').production")"
api="https://api.supabase.com/v1/projects/$ref/config/auth"

# Read one entry without printing it; fail if missing, repeated or empty.
value() {
  local count line
  count="$(grep -cE "^$1=" "$env_file" || true)"
  ((count == 1)) || fail "$1 appears $count times in $env_file, expected once"
  line="$(grep -E "^$1=" "$env_file")"
  [[ -n "${line#*=}" ]] || fail "$1 is empty in $env_file"
  printf '%s' "${line#*=}"
}

# Preflight: every entry the batch needs, checked before any write.
# Each batch's JSON is built by node from environment variables, so no value
# is ever on a command line (visible in ps).
case "$batch" in
  A)
    plan="site_url=$site; uri_allow_list=$site/auth/callback; SMTP smtp.forwardemail.net:465 as noreply@avi-koenig.dev (\"Expense Splitter\")"
    [[ "$(value SMTP_HOST)" == smtp.forwardemail.net ]] || fail "SMTP_HOST is not smtp.forwardemail.net"
    [[ "$(value SMTP_PORT)" == 465 ]] || fail "SMTP_PORT is not 465"
    [[ "$(value SMTP_USER)" == noreply@avi-koenig.dev ]] || fail "SMTP_USER is not noreply@avi-koenig.dev"
    value SMTP_PASSWORD >/dev/null
    export SITE="$site" SMTP_USER SMTP_PASSWORD
    SMTP_USER="$(value SMTP_USER)" SMTP_PASSWORD="$(value SMTP_PASSWORD)"
    build='({
      site_url: process.env.SITE,
      uri_allow_list: process.env.SITE + "/auth/callback",
      smtp_host: "smtp.forwardemail.net",
      smtp_port: "465",
      smtp_user: process.env.SMTP_USER,
      smtp_pass: process.env.SMTP_PASSWORD,
      smtp_admin_email: "noreply@avi-koenig.dev",
      smtp_sender_name: "Expense Splitter",
    })'
    expect='{"site_url":"'"$site"'","uri_allow_list":"'"$site"'/auth/callback","smtp_host":"smtp.forwardemail.net","smtp_port":"465","smtp_admin_email":"noreply@avi-koenig.dev","smtp_sender_name":"Expense Splitter"}'
    secrets="smtp_user:SMTP_USER smtp_pass:SMTP_PASSWORD"
    ;;
  B)
    plan="Google provider on (client id + secret from the env file)"
    [[ "$(value GOOGLE_OAUTH_CLIENT_ID)" =~ \.apps\.googleusercontent\.com$ ]] ||
      fail "GOOGLE_OAUTH_CLIENT_ID is not a Google OAuth client id"
    value GOOGLE_OAUTH_CLIENT_SECRET >/dev/null
    export GOOGLE_ID GOOGLE_SECRET
    GOOGLE_ID="$(value GOOGLE_OAUTH_CLIENT_ID)" GOOGLE_SECRET="$(value GOOGLE_OAUTH_CLIENT_SECRET)"
    build='({
      external_google_enabled: true,
      external_google_client_id: process.env.GOOGLE_ID,
      external_google_secret: process.env.GOOGLE_SECRET,
    })'
    expect='{"external_google_enabled":true}'
    secrets="external_google_client_id:GOOGLE_ID external_google_secret:GOOGLE_SECRET"
    ;;
  C)
    plan="CAPTCHA on (turnstile, secret from the env file); anonymous sign-in on; manual identity linking on"
    [[ "$(value TURNSTILE_SECRET_KEY)" =~ ^0x4[A-Za-z0-9_-]+$ ]] ||
      fail "TURNSTILE_SECRET_KEY is not a live Turnstile secret"
    export TURNSTILE_SECRET
    TURNSTILE_SECRET="$(value TURNSTILE_SECRET_KEY)"
    build='({
      security_captcha_enabled: true,
      security_captcha_provider: "turnstile",
      security_captcha_secret: process.env.TURNSTILE_SECRET,
      external_anonymous_users_enabled: true,
      security_manual_linking_enabled: true,
    })'
    expect='{"security_captcha_enabled":true,"security_captcha_provider":"turnstile","external_anonymous_users_enabled":true,"security_manual_linking_enabled":true}'
    secrets="security_captcha_secret:TURNSTILE_SECRET"
    ;;
  D)
    plan="email templates confirmation, recovery, email_change from supabase/templates/ (token_hash links); rate_limit_email_sent=30"
    # Each template must link to the callback with its own type, and
    # nothing else (no {{ .ConfirmationURL }}, which skips /auth/confirm).
    for pair in confirmation:signup recovery:recovery email_change:email_change; do
      file="supabase/templates/${pair%%:*}.html"
      [[ -s "$file" ]] || fail "missing template: $file"
      link='href="{{ .SiteURL }}/auth/callback?token_hash={{ .TokenHash }}&amp;type='"${pair#*:}"'"'
      [[ "$(grep -o 'href="[^"]*"' "$file")" == "$link" ]] ||
        fail "$file must have exactly one link, $link"
    done
    plan="$plan; password_min_length=8; security_update_password_require_reauthentication=true"
    build='(() => {
      const read = (n) => require("node:fs").readFileSync(`supabase/templates/${n}.html`, "utf8")
      return {
        mailer_subjects_confirmation: "Confirm your email address",
        mailer_templates_confirmation_content: read("confirmation"),
        mailer_subjects_recovery: "Reset your password",
        mailer_templates_recovery_content: read("recovery"),
        mailer_subjects_email_change: "Confirm your new email address",
        mailer_templates_email_change_content: read("email_change"),
        rate_limit_email_sent: 30,
        password_min_length: 8,
        security_update_password_require_reauthentication: true,
      }
    })()'
    expect="$(node -e "process.stdout.write(JSON.stringify($build))")"
    secrets=""
    # Checked with a GET before anything changes: D builds on A and C.
    require='{"site_url":"'"$site"'","mailer_autoconfirm":false,"mailer_secure_email_change_enabled":true,"security_captcha_enabled":true,"security_captcha_provider":"turnstile"}'
    backup_fields="$(node -e "process.stdout.write(Object.keys($build).join(' '))")"
    ;;
  D-rollback)
    backup="${BACKUP:-}"
    [[ -n "$backup" && -f "$backup" ]] || fail "D-rollback needs BACKUP=<file>, the backup batch D saved"
    [[ "$(stat -c %a "$backup")" == 600 ]] || fail "$backup must be chmod 600"
    # Only fields batch D changes, and every one of them: a backup of
    # anything else is refused.
    BACKUP_FILE="$backup" node -e '
      const keys = ["mailer_subjects_confirmation", "mailer_templates_confirmation_content",
        "mailer_subjects_recovery", "mailer_templates_recovery_content",
        "mailer_subjects_email_change", "mailer_templates_email_change_content",
        "rate_limit_email_sent", "password_min_length",
        "security_update_password_require_reauthentication"]
      let d
      try { d = JSON.parse(require("node:fs").readFileSync(process.env.BACKUP_FILE, "utf8")) } catch {}
      const ok = d && typeof d === "object" && !Array.isArray(d) &&
        Object.keys(d).sort().join() === [...keys].sort().join()
      process.exit(ok ? 0 : 1)
    ' || fail "$backup is not a batch D backup"
    plan="restore the fields batch D changed from $backup"
    export BACKUP_FILE="$backup"
    build='JSON.parse(require("node:fs").readFileSync(process.env.BACKUP_FILE, "utf8"))'
    expect="$(node -e "process.stdout.write(JSON.stringify($build))")"
    secrets=""
    ;;
esac

# Sends the token from a file descriptor, never argv.
mgmt() { # <method> [curl args...]
  local method="$1"
  shift
  curl -sS --max-time 30 -X "$method" \
    -H @<(printf 'Authorization: Bearer %s\n' "$(cat "$token_file")") \
    -H 'Content-Type: application/json' "$@" "$api"
}

echo "Preflight OK: every entry for batch $batch is present and valid."
echo "Target: Supabase production $ref, batch $batch"
echo "  - $plan"
answer="${CONFIRM:-}"
if [[ -z "$answer" && -t 0 ]]; then read -r -p "Type '$ref' to continue: " answer; fi
[[ "$answer" == "$ref" ]] || fail "not confirmed; nothing changed"

# Batch D: check what it builds on and back up what it changes, before
# any write. Only field names are printed; the backup holds the values of
# non-secret fields only (templates, subjects, limits).
pre=""
body=""
trap 'rm -f "$pre" "$body"' EXIT
if [[ -n "${require:-}" ]]; then
  pre="$(mktemp)"
  status="$(mgmt GET -o "$pre" -w '%{http_code}')"
  [[ "$status" == 200 ]] || fail "GET failed (HTTP $status); nothing changed"
  REQUIRE="$require" node -e '
    let d
    try { d = JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8")) } catch {}
    if (!d || typeof d !== "object") {
      console.error("configure-prod-auth: GET returned a malformed response (hidden)")
      process.exit(1)
    }
    let bad = 0
    for (const [k, v] of Object.entries(JSON.parse(process.env.REQUIRE))) {
      const ok = d[k] === v
      if (!ok) bad++
      console.log(`  ${ok ? "OK  " : "DIFF"} ${k} (precondition)`)
    }
    process.exit(bad ? 1 : 0)
  ' "$pre" || fail "production is not as batch D expects; nothing changed"
  backup_file="$(dirname "$env_file")/auth-backup-$batch-$(date -u +%Y%m%dT%H%M%SZ).json"
  (
    umask 077
    FIELDS="$backup_fields" node -e '
      const d = JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8"))
      const out = {}
      for (const k of process.env.FIELDS.split(" ")) out[k] = d[k] ?? null
      process.stdout.write(JSON.stringify(out, null, 2) + "\n")
    ' "$pre" > "$backup_file"
  )
  echo "Previous values saved to $backup_file"
  echo "  Undo: BACKUP=$backup_file CONFIRM=$ref scripts/configure-prod-auth.sh D-rollback"
fi

status="$(node -e "process.stdout.write(JSON.stringify($build))" |
  mgmt PATCH --data-binary @- -o /dev/null -w '%{http_code}')"
[[ "$status" == 200 ]] || fail "PATCH failed (HTTP $status); the response is hidden because it may echo secrets"

# GET-verify: the expected plain fields, then each secret field compared
# with the local value (as given, or as a SHA-256 hex digest) without
# printing either. A secret the API does not return (null or empty), or
# returns as an opaque 64-hex digest, cannot be checked here: it is reported
# as HIDDEN or HASHED, not as a failure, and the
# functional tests (email delivery, OAuth round-trip, CAPTCHA rejection)
# prove it instead.
body="$(mktemp)"
status="$(mgmt GET -o "$body" -w '%{http_code}')"
[[ "$status" == 200 ]] || fail "GET failed (HTTP $status); the batch may still have applied: re-run to verify"
EXPECT="$expect" SECRETS="$secrets" node -e '
  const { createHash } = require("node:crypto")
  // Output is field names and match/mismatch only: no value is ever printed.
  let d
  try { d = JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8")) } catch {}
  if (!d || typeof d !== "object") {
    console.error("configure-prod-auth: GET returned a malformed response (hidden)")
    process.exit(1)
  }
  let bad = 0
  for (const [k, v] of Object.entries(JSON.parse(process.env.EXPECT))) {
    const ok = String(d[k]) === String(v) // smtp_port may come back as a number
    if (!ok) bad++
    console.log(`  ${ok ? "OK  " : "DIFF"} ${k}${ok ? "" : " (differs from the expected value)"}`)
  }
  for (const pair of process.env.SECRETS.split(" ").filter(Boolean)) {
    const [k, local] = pair.split(":")
    const got = d[k]
    const mine = process.env[local]
    let state
    if (got == null || got === "") state = "HIDDEN  (not returned by the API; checked by the functional test)"
    else if (got === mine) state = "OK      (matches the env file)"
    else if (got === createHash("sha256").update(mine).digest("hex")) state = "OK      (SHA-256 digest matches the env file)"
    // Production returns a 64-hex digest that is not a plain SHA-256 of the
    // value (likely salted): it proves something is stored, not what.
    else if (/^[0-9a-f]{64}$/.test(got)) state = "HASHED  (stored as an opaque digest; checked by the functional test)"
    else { bad++; state = "DIFF    (returned, but neither the value nor its digest matches)" }
    console.log(`  ${k} ${state}`)
  }
  if (bad) { console.error(`configure-prod-auth: ${bad} setting(s) did not persist`); process.exit(1) }
  console.log("Batch applied and verified.")
' "$body"
