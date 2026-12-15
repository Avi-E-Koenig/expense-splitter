#!/usr/bin/env bash
# After `vercel deploy --prod`: prove the canonical domain now serves the
# deployment this run just made, built from this run's commit (#3).
# Usage: scripts/verify-prod-deploy.sh <deployment-url>
# Env: VERCEL_TOKEN, VERCEL_ORG_ID, VERCEL_PROJECT_ID, GITHUB_SHA, CANONICAL_URL.
# Needs the `vercel` CLI on PATH. Prints ids and the sha, never the token.
set -euo pipefail

deployment="${1:?deployment url}"
deployment="${deployment#https://}"
canonical="${CANONICAL_URL:?}"
canonical="${canonical#https://}"
fail() { echo "verify-prod-deploy: FAIL: $*" >&2; exit 1; }

api() {
  vercel api "$1" -q "teamId=${VERCEL_ORG_ID:?}" --raw --token "${VERCEL_TOKEN:?}"
}

DEPLOYMENT="$(api "/v13/deployments/$deployment")" ||
  fail "could not read deployment $deployment"
ALIAS="$(api "/v4/aliases/$canonical")" ||
  fail "could not read alias $canonical"

DEPLOYMENT="$DEPLOYMENT" ALIAS="$ALIAS" node -e '
  const d = JSON.parse(process.env.DEPLOYMENT)
  const a = JSON.parse(process.env.ALIAS)
  const { GITHUB_SHA, VERCEL_PROJECT_ID } = process.env
  const errors = []
  if (d.projectId !== VERCEL_PROJECT_ID) errors.push(`deployment is in project ${d.projectId}`)
  if (d.target !== "production") errors.push(`deployment target is ${d.target}`)
  if (d.readyState !== "READY") errors.push(`deployment is ${d.readyState}`)
  if (d.meta?.githubCommitSha !== GITHUB_SHA) {
    errors.push(`deployment commit ${d.meta?.githubCommitSha}, expected ${GITHUB_SHA}`)
  }
  if (d.meta?.gitDirty === "1") errors.push("deployment was built from a dirty tree")
  if (a.projectId !== VERCEL_PROJECT_ID) errors.push(`alias is in project ${a.projectId}`)
  if (a.deploymentId !== d.id) {
    errors.push(`${a.alias} serves ${a.deploymentId}, not ${d.id}`)
  }
  if (errors.length) {
    console.error("verify-prod-deploy: FAIL: " + errors.join("; "))
    process.exit(1)
  }
  console.log(`verify-prod-deploy: OK ${a.alias} serves ${d.id} (${GITHUB_SHA})`)
'
