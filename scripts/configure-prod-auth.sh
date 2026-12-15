#!/usr/bin/env bash
# Apply one batch of production Supabase Auth settings (#4) through the
# Management API, for the maintainer to run. Secrets come from the private
# env file and are never printed: the PATCH response (which can echo them) is
# discarded, and the follow-up GET compares secrets without showing them.
#
# Usage: scripts/configure-prod-auth.sh <batch>[-verify] [env-file]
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
#      confirmation, double email-change confirmation, CAPTCHA), then saves
#      the current values of the nine fields it changes, all required and
#      type-checked, to a new chmod-600 file in ~/.config/expense-splitter/
#      (never overwriting an earlier one: the first is the pre-D state).
#   D-rollback-templates  For email problems: restores only the six subject
#      and template fields from BACKUP=<file>. Password policy stays.
#   D-rollback  Restores all nine fields from BACKUP=<file>, which lowers
#      password security again: needs ALLOW_SECURITY_DOWNGRADE=1 as well.
#   Neither rollback checks D's preconditions.
# D-inspect: read-only. One GET; for each field batch D changes prints only
# whether production holds a value, null, or nothing (no values), and exits
# 1 if any is unset. Run it before D.
# Unset fields: D and the rollbacks refuse a null (a backup would restore
# it by writing null, which hosted Auth isn't proven to accept as "back to
# default"). ALLOW_NULL_BACKUP=1 overrides that, only once the staging
# null-probe (#17, step 1) has shown that writing null restores the default.
# <batch>-verify (e.g. D-verify): read-only. One GET, compared with what
# the batch would set; no confirmation, no write.
# Default env file: ~/.config/expense-splitter/.env (chmod 600).
# Needs the Supabase CLI login (~/.supabase/access-token).
# Run without CONFIRM for a preflight that changes nothing. Confirm by typing
# the project ref at the prompt, or (no terminal, e.g. Claude Code's `!`)
# pass CONFIRM=<project ref>.
set -euo pipefail
set +x # never trace: the commands below handle secret values
# Internal names come from nowhere but this script. Assigning "" to a
# variable inherited from the caller keeps its export attribute, so later
# values (the backup, the templates) would reach every child process, and
# an oversized one breaks exec (even the EXIT trap's rm). unset drops the
# variable and its export attribute; the reset below then starts each one
# empty and unexported.
unset -v answer api backup backup_file batch body build count d_keys \
  env_file expect expect_file file keys line link method nulls pair \
  payload_file plan pre ref require saved secrets site status \
  template_keys tmp_files token_file type verify_only

batch="${1:?usage: configure-prod-auth.sh <A|B|C|D|D-rollback-templates|D-rollback>[-verify] [env-file]}"
env_file="${2:-$HOME/.config/expense-splitter/.env}"
token_file="$HOME/.supabase/access-token"
site="https://split.avi-koenig.dev"
fail() { echo "configure-prod-auth: $*" >&2; exit 1; }
# Private temp files (mktemp: mode 600), removed on any exit. Large or
# sensitive values travel through these, never the environment (every
# child process inherits it, and one entry over ~128 KiB breaks exec).
tmp_files=()
trap 'rm -f "${tmp_files[@]}"' EXIT
# Every internal variable starts empty: one of the same name in the
# caller's environment (expect_file, require, backup, …) must never stand
# in for what this script computes. Inputs come only from the documented
# variables (CONFIRM, BACKUP, ALLOW_*), read explicitly.
plan="" build="" expect="" secrets="" require="" keys="" nulls=""
expect_file="" payload_file="" backup_file="" backup="" pre="" body=""
saved="" status="" answer="" verify_only="" link="" line="" file="" count=""

[[ "$batch" =~ ^([ABCD]|D-rollback|D-rollback-templates)(-verify)?$|^D-inspect$ ]] ||
  fail "unknown batch: $batch (A, B, C, D, D-rollback-templates or D-rollback; any of them with -verify; or D-inspect)"
verify_only=""
if [[ "$batch" == *-verify ]]; then
  verify_only=1
  batch="${batch%-verify}"
fi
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

# The fields batch D changes, and their types in the Management API (each
# nullable). A backup must hold every one, with exactly the value read.
template_keys="mailer_subjects_confirmation mailer_templates_confirmation_content mailer_subjects_recovery mailer_templates_recovery_content mailer_subjects_email_change mailer_templates_email_change_content"
d_keys="$template_keys rate_limit_email_sent password_min_length security_update_password_require_reauthentication"
export D_KEYS="$d_keys"
# Reads the JSON object in the file named by argv[1] (never an environment
# variable, which a caller could have set), once, and exits 1 unless it
# holds every D field with a valid type. argv[2]: "strict" (a backup: no
# other field) or "response". argv[3]: "allow-null" accepts null values.
# With argv[4] (space-separated keys) it prints those fields as JSON: the
# payload, from the same read that was validated. Errors name fields only;
# a file that doesn't parse is reported without its content.
check_backup='
  const types = { rate_limit_email_sent: "integer", password_min_length: "integer",
    security_update_password_require_reauthentication: "boolean" }
  const keys = process.env.D_KEYS.split(" ")
  const [file, mode, nulls, pick] = process.argv.slice(1)
  let d
  try { d = JSON.parse(require("node:fs").readFileSync(file, "utf8")) } catch {}
  if (!d || typeof d !== "object" || Array.isArray(d)) {
    console.error("  not a JSON object (content hidden)")
    process.exit(1)
  }
  const valid = (k) => {
    if (!Object.hasOwn(d, k)) return false
    const v = d[k], t = types[k] ?? "string"
    if (v === null) return nulls === "allow-null"
    return t === "integer" ? Number.isInteger(v) : typeof v === t
  }
  const bad = keys.filter((k) => !valid(k))
  for (const k of bad) {
    const why = Object.hasOwn(d, k) && d[k] === null ? "NULL (unset; see ALLOW_NULL_BACKUP)" : "MISSING OR INVALID"
    console.error(`  ${why} ${k}`)
  }
  const extra = Object.keys(d).filter((k) => !keys.includes(k))
  // A count only: key names from the file are never printed.
  if (mode === "strict" && extra.length) console.error(`  ${extra.length} unexpected field(s)`)
  if (bad.length || (mode === "strict" && extra.length)) process.exit(1)
  if (pick) process.stdout.write(JSON.stringify(Object.fromEntries(pick.split(" ").map((k) => [k, d[k]]))))
'
nulls=""
[[ "${ALLOW_NULL_BACKUP:-}" == 1 ]] && nulls=allow-null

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
    ;;
  D-rollback | D-rollback-templates)
    backup="${BACKUP:-}"
    [[ -n "$backup" && -f "$backup" ]] || fail "$batch needs BACKUP=<file>, the backup batch D saved"
    [[ "$(stat -c %a "$backup")" == 600 ]] || fail "$backup must be chmod 600"
    if [[ "$batch" == D-rollback && -z "$verify_only" ]]; then
      [[ "${ALLOW_SECURITY_DOWNGRADE:-}" == 1 ]] ||
        fail "D-rollback also lowers the password minimum and turns off reauthentication; set ALLOW_SECURITY_DOWNGRADE=1 to mean it, or use D-rollback-templates for email problems"
    fi
    if [[ "$batch" == D-rollback-templates ]]; then
      plan="restore the six email subject and template fields from $backup (password policy unchanged)"
      keys="$template_keys"
    else
      plan="restore all nine batch D fields from $backup, password policy included"
      keys="$d_keys"
    fi
    # One read: validated, then written to a private temp file. The PATCH
    # and the verifying GET both use that file, so a backup changed later
    # never counts.
    payload_file="$(mktemp)"
    tmp_files+=("$payload_file")
    node -e "$check_backup" "$backup" strict "$nulls" "$keys" >"$payload_file" ||
      fail "$backup is not a batch D backup"
    build=""
    expect_file="$payload_file"
    secrets=""
    ;;
esac

# Sends the token from a file descriptor, never argv.
mgmt() { # <method> [curl args...]
  local method="$1"
  shift
  # -q first: never read ~/.curlrc, where a --verbose or --trace would
  # print the Authorization header.
  curl -q -sS --max-time 30 -X "$method" \
    -H @<(printf 'Authorization: Bearer %s\n' "$(cat "$token_file")") \
    -H 'Content-Type: application/json' "$@" "$api"
}

if [[ "$batch" == D-inspect ]]; then
  echo "Read-only: which batch D fields production holds (no values shown)"
  pre="$(mktemp)"
  tmp_files+=("$pre")
  status="$(mgmt GET -o "$pre" -w '%{http_code}')"
  [[ "$status" == 200 ]] || fail "GET failed (HTTP $status); nothing changed"
  node -e '
    let d
    try { d = JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8")) } catch {}
    if (!d || typeof d !== "object" || Array.isArray(d)) {
      console.error("configure-prod-auth: GET returned a malformed response (hidden)")
      process.exit(1)
    }
    const keys = process.env.D_KEYS.split(" ")
    const state = (k) => (!Object.hasOwn(d, k) ? "MISSING" : d[k] === null ? "null" : "set")
    for (const k of keys) console.log(`  ${state(k).padEnd(7)} ${k}`)
    const nulls = keys.filter((k) => state(k) !== "set").length
    if (nulls) {
      console.error(`configure-prod-auth: ${nulls} field(s) not set: restoring them by writing null is unproven; stop before batch D (#17 staging null-probe)`)
      process.exit(1)
    }
    console.log("Every batch D field holds a value: a backup restores exactly")
  ' "$pre" || exit 1
  exit 0
fi

echo "Preflight OK: every entry for batch $batch is present and valid."
# What the verifying GET must show: the rollback payload's own file, or
# each batch's expected fields, written to one.
if [[ -z "$expect_file" ]]; then
  expect_file="$(mktemp)"
  tmp_files+=("$expect_file")
  printf '%s' "$expect" >"$expect_file"
fi
if [[ -n "$verify_only" ]]; then
  echo "Read-only check of Supabase production $ref against batch $batch (no write)"
else
  echo "Target: Supabase production $ref, batch $batch"
  echo "  - $plan"
  answer="${CONFIRM:-}"
  if [[ -z "$answer" && -t 0 ]]; then read -r -p "Type '$ref' to continue: " answer; fi
  [[ "$answer" == "$ref" ]] || fail "not confirmed; nothing changed"

  # Batch D: check what it builds on and back up what it changes, before
  # any write. Only field names are printed; the backup holds the values of
  # non-secret fields only (templates, subjects, limits).
  if [[ -n "$require" ]]; then
    pre="$(mktemp)"
    tmp_files+=("$pre")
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
    # Every field present, set (unless ALLOW_NULL_BACKUP=1) and with a valid
    # type, or stop. The backup is written from that same validated read.
    saved="$(node -e "$check_backup" "$pre" response "$nulls" "$d_keys")" ||
      fail "production did not return every batch D field set, with a valid type; nothing changed"
    # mktemp: a new file (mode 600) every run, so an earlier backup is never
    # overwritten.
    backup_file="$(mktemp --suffix=.json "$(dirname "$env_file")/auth-backup-D-$(date -u +%Y%m%dT%H%M%SZ)-XXXXXX")"
    printf '%s\n' "$saved" > "$backup_file"
    echo "Previous values saved to $backup_file (earlier backups are kept)"
    echo "  Email problem: BACKUP=$backup_file CONFIRM=$ref scripts/configure-prod-auth.sh D-rollback-templates"
    echo "  Full undo, password policy too: BACKUP=$backup_file ALLOW_SECURITY_DOWNGRADE=1 CONFIRM=$ref scripts/configure-prod-auth.sh D-rollback"
  fi

  if [[ -n "$build" ]]; then
    status="$(node -e "process.stdout.write(JSON.stringify($build))" |
      mgmt PATCH --data-binary @- -o /dev/null -w '%{http_code}')"
  else
    status="$(mgmt PATCH --data-binary @"$expect_file" -o /dev/null -w '%{http_code}')"
  fi
  [[ "$status" == 200 ]] || fail "PATCH failed (HTTP $status); the response is hidden because it may echo secrets"
fi

# GET-verify: the expected plain fields, then each secret field compared
# with the local value (as given, or as a SHA-256 hex digest) without
# printing either. A secret the API does not return (null or empty), or
# returns as an opaque 64-hex digest, cannot be checked here: it is reported
# as HIDDEN or HASHED, not as a failure, and the
# functional tests (email delivery, OAuth round-trip, CAPTCHA rejection)
# prove it instead.
body="$(mktemp)"
tmp_files+=("$body")
status="$(mgmt GET -o "$body" -w '%{http_code}')"
if [[ -z "$verify_only" ]]; then
  [[ "$status" == 200 ]] || fail "GET failed (HTTP $status); the batch may still have applied. Check read-only (no write): $( [[ -n "$backup" ]] && printf 'BACKUP=%s ' "$backup")scripts/configure-prod-auth.sh $batch-verify"
fi
[[ "$status" == 200 ]] || fail "GET failed (HTTP $status); nothing changed"
VERIFY_ONLY="$verify_only" SECRETS="$secrets" node -e '
  const { createHash } = require("node:crypto")
  // Output is field names and match/mismatch only: no value is ever printed.
  let d
  try { d = JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8")) } catch {}
  if (!d || typeof d !== "object") {
    console.error("configure-prod-auth: GET returned a malformed response (hidden)")
    process.exit(1)
  }
  let bad = 0
  let expected
  try { expected = JSON.parse(require("node:fs").readFileSync(process.argv[2], "utf8")) } catch {}
  if (!expected || typeof expected !== "object" || Array.isArray(expected) || !Object.keys(expected).length) {
    console.error("configure-prod-auth: no expected values to check (content hidden)")
    process.exit(1)
  }
  for (const [k, v] of Object.entries(expected)) {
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
  console.log(process.env.VERIFY_ONLY ? "Production matches the batch." : "Batch applied and verified.")
' "$body" "$expect_file"
