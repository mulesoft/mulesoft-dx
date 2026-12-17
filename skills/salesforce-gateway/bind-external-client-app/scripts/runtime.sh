#!/usr/bin/env bash
# runtime.sh — step 5: GET /api/policies/instance-runtime — gateway must be flexGateway >= MIN_GATEWAY_VERSION.
STEP=runtime
source "$(dirname "${BASH_SOURCE[0]}")/lib/common.sh"
USAGE="Usage: runtime.sh --org-id <org> --env-id <env> --instance-id <id>"
parse_flags "$@"
allow_modes check
require MS_ORG_ID MS_ENV_ID MS_INSTANCE_ID
omni_session

log_step "Checking gateway runtime of LLM proxy $MS_INSTANCE_ID"
omni_get /api/policies/instance-runtime orgId="$MS_ORG_ID" envId="$MS_ENV_ID" apiInstanceId="$MS_INSTANCE_ID"
tech=$(jq -r '.technology // empty' "$HTTP_BODY")
ver=$(jq -r '.apiGatewayVersion // empty' "$HTTP_BODY")
status=ok code=$EX_OK reason=""
if [[ $tech != flexGateway ]]; then
  status=unsupported code=$EX_PREREQ reason="technology is '$tech', policy needs flexGateway"
elif [[ -z $ver ]]; then
  log_warn "gateway version unknown (no gateway registered yet?)"
elif ! version_ge "$ver" "$MIN_GATEWAY_VERSION"; then
  status=unsupported code=$EX_PREREQ reason="gateway $ver < $MIN_GATEWAY_VERSION required by $POLICY_ASSET_ID $POLICY_ASSET_VERSION"
fi
if [[ -n $reason ]]; then log_error "$reason"; else log_ok "$tech ${ver:-(version unknown)}"; fi
emit "$status" --arg t "$tech" --arg v "$ver" --arg m "$MIN_GATEWAY_VERSION" --arg r "$reason" \
  --arg e "$(jq -r '.endpointType // empty' "$HTTP_BODY")" \
  '{technology: $t, gateway_version: $v, min_gateway_version: $m, endpoint_type: $e}
   + (if $r == "" then {} else {error: $r} end)'
exit "$code"
