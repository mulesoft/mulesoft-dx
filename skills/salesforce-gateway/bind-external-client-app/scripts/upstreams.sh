#!/usr/bin/env bash
# upstreams.sh — step 4: GET /api/policies/upstreams — upstreams the policy can be bound to. Output: upstreams[].
STEP=upstreams
source "$(dirname "${BASH_SOURCE[0]}")/lib/common.sh"
USAGE="Usage: upstreams.sh --org-id <org> --env-id <env> --instance-id <id> --api-asset-id <asset>"
parse_flags "$@"
allow_modes check
require MS_ORG_ID MS_ENV_ID MS_INSTANCE_ID MS_API_ASSET_ID
omni_session

log_step "Listing upstreams of LLM proxy $MS_INSTANCE_ID"
omni_get /api/policies/upstreams orgId="$MS_ORG_ID" envId="$MS_ENV_ID" apiInstanceId="$MS_INSTANCE_ID" \
  templateId="$POLICY_TEMPLATE_ID" groupId="$POLICY_GROUP_ID" assetId="$POLICY_ASSET_ID" \
  assetVersion="$POLICY_ASSET_VERSION" apiAssetId="$MS_API_ASSET_ID"
ups=$(jq -c '[.[]? | {id, name, target}]' "$HTTP_BODY")
log_ok "$(jq length <<<"$ups") upstream(s)"
emit ok --argjson u "$ups" '{upstreams: $u}'
