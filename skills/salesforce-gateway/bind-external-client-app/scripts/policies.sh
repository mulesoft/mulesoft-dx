#!/usr/bin/env bash
# policies.sh — step 6: GET /api/policies/list (outbound) — is Credential Injection - OAuth2 already bound?
# status present (exit 0) if bound to every --upstream-id (or to any upstream when none given); missing (exit 1) otherwise.
STEP=policies
source "$(dirname "${BASH_SOURCE[0]}")/lib/common.sh"
USAGE="Usage: policies.sh --org-id <org> --env-id <env> --instance-id <id> [--upstream-id <id>]..."
parse_flags "$@"
allow_modes check
require MS_ORG_ID MS_ENV_ID MS_INSTANCE_ID
omni_session

log_step "Listing outbound policies of LLM proxy $MS_INSTANCE_ID"
omni_get /api/policies/list orgId="$MS_ORG_ID" envId="$MS_ENV_ID" apiInstanceId="$MS_INSTANCE_ID" \
  fullInfo=false injectionPoint=outbound
wanted=$(json_array "${MS_UPSTREAM_IDS[@]+"${MS_UPSTREAM_IDS[@]}"}")
res=$(jq -c --arg a "$POLICY_ASSET_ID" --argjson w "$wanted" '
  [.[]? | {id, asset_id: .assetId, asset_version: .assetVersion, upstream_id: .upstreamId, order, disabled}] as $all
  | ($all | map(select(.asset_id == $a))) as $ex
  | {policies: $all, existing: $ex,
     missing_upstreams: (if ($w | length) == 0 then [] else $w - ($ex | map(.upstream_id)) end),
     present: (if ($w | length) == 0 then ($ex | length) > 0 else ($w - ($ex | map(.upstream_id))) == [] end)}' "$HTTP_BODY")
if jq -e .present <<<"$res" >/dev/null; then
  log_ok "$POLICY_NAME already applied: $(jq -r '[.existing[] | "\(.id) on \(.upstream_id // "api")"] | join(", ")' <<<"$res")"
  emit present --argjson r "$res" '$r | del(.present)'
  exit "$EX_OK"
fi
log_info "    $POLICY_NAME not applied$( ((${#MS_UPSTREAM_IDS[@]})) && echo " to $(jq -r '.missing_upstreams | join(", ")' <<<"$res")")"
emit missing --argjson r "$res" '$r | del(.present)'
exit "$EX_NOT_READY"
