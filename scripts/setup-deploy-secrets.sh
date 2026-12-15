#!/usr/bin/env bash
# Copy deploy credentials from the private env file into GitHub and Vercel
# (#3), for the maintainer to run. Prints variable NAMES only, never values.
# Safe to re-run: every write overwrites the same name.
#
# Usage: scripts/setup-deploy-secrets.sh <env-file> <staging|production>
#   staging     GitHub env "staging": secret SUPABASE_DB_PASSWORD,
#               vars NEXT_PUBLIC_SUPABASE_URL + _PUBLISHABLE_KEY (public)
#               Vercel Preview: NEXT_PUBLIC_SUPABASE_URL + _PUBLISHABLE_KEY
#               (from the STAGING_* entries of the env file)
#   production  GitHub env "production": secrets SUPABASE_DB_PASSWORD,
#               VERCEL_TOKEN
#               Vercel Production: NEXT_PUBLIC_SUPABASE_URL,
#               NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
#               NEXT_PUBLIC_TURNSTILE_SITE_KEY
# Run from the repo root of a checkout linked to the Vercel project.
# Confirmation: type the target at the prompt, or (when there is no
# terminal, e.g. Claude Code's `!`) pass CONFIRM=<target>.
set -euo pipefail
set +x # never trace: the commands below handle secret values

env_file="${1:?usage: setup-deploy-secrets.sh <env-file> <staging|production>}"
target="${2:?usage: setup-deploy-secrets.sh <env-file> <staging|production>}"
repo="Avi-E-Koenig/expense-splitter"
vercel=(npx --yes vercel@69.2.0)
fail() { echo "setup: $*" >&2; exit 1; }

[[ "$target" =~ ^(staging|production)$ ]] || fail "unknown target: $target"
[[ -f "$env_file" ]] || fail "no such file: $env_file"
[[ "$(stat -c %a "$env_file")" == 600 ]] || fail "$env_file must be chmod 600"
[[ -f .vercel/project.json ]] || fail "run from a checkout linked to the Vercel project (.vercel/project.json)"
gh auth status >/dev/null 2>&1 || fail "gh is not logged in"
project_id="$(node -p "require('./.vercel/project.json').projectId")"

# Read one entry without printing it; fail if missing or empty.
value() {
  local line
  line="$(grep -E "^$1=" "$env_file" | tail -n 1)" || fail "$1 missing from $env_file"
  [[ -n "${line#*=}" ]] || fail "$1 is empty in $env_file"
  printf '%s' "${line#*=}"
}

gh_secret() { # <name> <env-file entry> [github environment]
  local args=(--repo "$repo")
  [[ -n "${3:-}" ]] && args+=(--env "$3")
  value "$2" | gh secret set "$1" "${args[@]}" >/dev/null
  echo "  GitHub secret ${3:+[$3] }$1  <- $2"
}
gh_var() { # <name> <env-file entry> <github environment>; public values only
  local v
  v="$(value "$2")"
  gh variable set "$1" --repo "$repo" --env "$3" --body "$v" >/dev/null
  echo "  GitHub var [$3] $1  <- $2"
}
vercel_env() { # <name> <env-file entry> <vercel environment>
  local rc=0 type=secret
  # NEXT_PUBLIC_* values ship in the browser bundle anyway; the CLI wants
  # that stated explicitly when the name looks like a credential (…_KEY).
  [[ "$1" == NEXT_PUBLIC_* ]] && type=config
  value "$2" | "${vercel[@]}" env add "$1" --environment "$3" --type "$type" --force --yes >/dev/null 2>&1 || rc=$?
  # Its output may echo the value, so it stays hidden; give a hint instead.
  ((rc == 0)) || fail "vercel env add $1 ($3) failed (exit $rc); run \`npx vercel env ls\` to inspect"
  echo "  Vercel [$3] $1  <- $2"
}

case "$target" in
  staging)
    plan=("GitHub env staging: SUPABASE_DB_PASSWORD (secret), NEXT_PUBLIC_SUPABASE_URL, NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY (vars)"
      "Vercel Preview: NEXT_PUBLIC_SUPABASE_URL, NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY")
    ;;
  production)
    plan=("GitHub env production: SUPABASE_DB_PASSWORD, VERCEL_TOKEN (secrets)"
      "Vercel Production: NEXT_PUBLIC_SUPABASE_URL, NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY, NEXT_PUBLIC_TURNSTILE_SITE_KEY")
    ;;
esac

echo "Target: $target  (repo $repo, Vercel project $project_id)"
printf '  - %s\n' "${plan[@]}"
answer="${CONFIRM:-}"
if [[ -z "$answer" && -t 0 ]]; then read -r -p "Type '$target' to continue: " answer; fi
[[ "$answer" == "$target" ]] || fail "not confirmed; nothing changed"

case "$target" in
  staging)
    gh_secret SUPABASE_DB_PASSWORD STAGING_SUPABASE_DB_PASSWORD staging
    gh_var NEXT_PUBLIC_SUPABASE_URL STAGING_NEXT_PUBLIC_SUPABASE_URL staging
    gh_var NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY STAGING_NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY staging
    vercel_env NEXT_PUBLIC_SUPABASE_URL STAGING_NEXT_PUBLIC_SUPABASE_URL preview
    vercel_env NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY STAGING_NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY preview
    ;;
  production)
    gh_secret SUPABASE_DB_PASSWORD SUPABASE_DB_PASSWORD production
    gh_secret VERCEL_TOKEN VERCEL_TOKEN production
    vercel_env NEXT_PUBLIC_SUPABASE_URL NEXT_PUBLIC_SUPABASE_URL production
    vercel_env NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY production
    vercel_env NEXT_PUBLIC_TURNSTILE_SITE_KEY NEXT_PUBLIC_TURNSTILE_SITE_KEY production
    ;;
esac
echo "Done. Verify names with: gh secret list --env $target; npx vercel env ls"
