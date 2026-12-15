#!/usr/bin/env bash
# Fail unless the commit being released (GITHUB_SHA) is still the head of
# main, so a re-run or a late run can't migrate or deploy an older commit
# over a newer release. The newer commit's own release does the work.
# Env: GH_TOKEN, GITHUB_REPOSITORY, GITHUB_SHA.
set -euo pipefail

head="$(gh api "repos/${GITHUB_REPOSITORY:?}/commits/main" --jq .sha)"
if [[ "$head" != "${GITHUB_SHA:?}" ]]; then
  echo "check-fresh: $GITHUB_SHA is not main's head ($head): refusing" >&2
  exit 1
fi
echo "check-fresh: $GITHUB_SHA is main's head"
