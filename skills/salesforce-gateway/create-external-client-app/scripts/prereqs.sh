#!/usr/bin/env bash
# prereqs.sh — check local tools (bash, sf >= 2, jq, curl) and, with -o, org auth + API version (read-only).
STEP=prereqs
if ! command -v jq >/dev/null 2>&1; then
  printf '[ERROR] jq not found (brew install jq)\n' >&2
  printf '{"step":"prereqs","mode":"check","status":"failed","failures":["jq not found (brew install jq)"]}\n'
  exit 3
fi
source "$(dirname "${BASH_SOURCE[0]}")/lib/common.sh"
USAGE="Usage: prereqs.sh [-o <org>] [--api-version 65.0]
Without -o: local tools only. With -o: also org authenticated/reachable and API version supported."
parse_flags "$@"
allow_modes check

failures=()
version_ge() { [[ $(printf '%s\n%s\n' "$2" "$1" | sort -V | head -n1) == "$2" ]]; }
log_step "Checking prerequisites"
((BASH_VERSINFO[0] > 3 || (BASH_VERSINFO[0] == 3 && BASH_VERSINFO[1] >= 2))) || failures+=("bash >= 3.2 required (found $BASH_VERSION)")
for tool in sf curl; do
  if command -v "$tool" >/dev/null 2>&1; then log_ok "$tool found"; else
    case $tool in
      sf) failures+=("Salesforce CLI (sf) not found — npm install --global @salesforce/cli") ;;
      curl) failures+=("curl not found") ;;
    esac
  fi
done
log_ok "jq found"
sf_version=""
if command -v sf >/dev/null 2>&1; then
  sf_version=$(sf_run --version 2>/dev/null | sed -n 's#.*cli/\([0-9][0-9.]*\).*#\1#p' | head -n1 || true)
  if [[ -z $sf_version ]]; then log_warn "could not determine sf CLI version"
  elif version_ge "$sf_version" "$MIN_SF_VERSION"; then log_ok "sf CLI $sf_version"
  else failures+=("sf CLI $sf_version older than $MIN_SF_VERSION — run: sf update"); fi
fi

org_json='null'
if [[ -n $TF_ORG ]] && command -v sf >/dev/null 2>&1; then
  require TF_API_VERSION
  out=$(sf_run org display -o "$TF_ORG" --json 2>>"$SF_STDERR_LOG") || out='{}'
  url=$(jq -r '.result.instanceUrl // empty' <<<"$out")
  if [[ -z $url ]]; then
    failures+=("org '$TF_ORG' not authenticated or unreachable — run login.sh")
  else
    api=$(jq -r '.result.apiVersion // empty' <<<"$out")
    log_ok "org '$TF_ORG' reachable as $(jq -r .result.username <<<"$out") ($url)"
    if [[ -n $api ]] && ! version_ge "$api" "$TF_API_VERSION"; then
      failures+=("org supports API $api but --api-version is $TF_API_VERSION — use <= $api")
    fi
    org_json=$(jq -c '.result | {alias: (.alias // null), username, instanceUrl, apiVersion}' <<<"$out")
  fi
fi

for f in "${failures[@]+"${failures[@]}"}"; do log_error "$f"; done
status=ok code=$EX_OK
((${#failures[@]})) && status=failed code=$EX_PREREQ
emit "$status" --arg sf "$sf_version" --argjson org "$org_json" \
  --argjson f "$(jq -nc '$ARGS.positional' --args "${failures[@]+"${failures[@]}"}")" '{sf_version: $sf, org: $org, failures: $f}'
exit "$code"
