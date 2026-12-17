#!/usr/bin/env bash
# environments.sh — step 2: GET /api/llm-proxies/environments?organizationId. Output: environments[].
STEP=environments
source "$(dirname "${BASH_SOURCE[0]}")/lib/common.sh"
USAGE="Usage: environments.sh --org-id <org>"
parse_flags "$@"
allow_modes check
require MS_ORG_ID
omni_session

log_step "Listing environments"
omni_get /api/llm-proxies/environments organizationId="$MS_ORG_ID"
envs=$(jq -c '[.environments[]? | {id, name, type, is_production: .isProduction}]' "$HTTP_BODY")
log_ok "$(jq length <<<"$envs") environment(s)"
emit ok --argjson e "$envs" '{environments: $e}'
