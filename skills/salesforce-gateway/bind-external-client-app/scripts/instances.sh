#!/usr/bin/env bash
# instances.sh — step 3: GET /api/llm-proxies/instances?organizationId. Output: instances[] (optionally filtered by --env-id).
STEP=instances
source "$(dirname "${BASH_SOURCE[0]}")/lib/common.sh"
USAGE="Usage: instances.sh --org-id <org> [--env-id <env>]"
parse_flags "$@"
allow_modes check
require MS_ORG_ID
omni_session

log_step "Listing LLM proxies"
omni_get /api/llm-proxies/instances organizationId="$MS_ORG_ID"
inst=$(jq -c --arg env "$MS_ENV_ID" '[.instances[]?
  | select($env == "" or .environmentId == $env)
  | {id, api_asset_id: .assetId, label: .instanceLabel, environment_id: .environmentId, status,
     technology, upstream_ids: [.routing[]?.upstreams[]?.id]}]' "$HTTP_BODY")
log_ok "$(jq length <<<"$inst") LLM proxy instance(s)"
emit ok --argjson i "$inst" '{instances: $i}'
