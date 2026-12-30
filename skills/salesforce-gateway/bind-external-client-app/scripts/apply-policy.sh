#!/usr/bin/env bash
# apply-policy.sh — step 7: POST /api/policies/apply-outbound — bind Credential Injection - OAuth2 to the upstream(s)
# with the External Client App credentials from --env-file (SALESFORCE_GATEWAY_CLIENT_ID / _CLIENT_SECRET / _TOKEN_ENDPOINT).
# --validate (default): read-only — checks inputs + env file, refuses if already applied, prints the config (secret redacted).
# --apply: same checks, then creates the policy. The client secret never goes to stdout/logs/argv.
STEP=apply-policy
source "$(dirname "${BASH_SOURCE[0]}")/lib/common.sh"
USAGE="Usage: apply-policy.sh [--validate|--apply] --org-id <org> --env-id <env> --instance-id <id> --api-asset-id <asset>
  --upstream-id <id> [--upstream-id <id>]... [--env-file ./salesforce-gateway.env]
  [--credential-location body|header] [--request-format urlEncoded|json] [--scope a,b]
  [--caching-ttl 300] [--token-fetch-timeout 15]"
MODE=validate
parse_flags "$@"
allow_modes validate apply
require MS_ORG_ID MS_ENV_ID MS_INSTANCE_ID MS_API_ASSET_ID MS_UPSTREAM_IDS \
  CFG_CREDENTIAL_LOCATION CFG_REQUEST_FORMAT CFG_CACHING_TTL CFG_FETCH_TIMEOUT
omni_session

log_step "$POLICY_NAME for LLM proxy $MS_INSTANCE_ID"
missing=()
for k in "$ENV_CLIENT_ID" "$ENV_CLIENT_SECRET" "$ENV_TOKEN_ENDPOINT"; do env_has "$TF_ENV_FILE" "$k" || missing+=("$k"); done
((${#missing[@]} == 0)) || fail "$EX_PREREQ" missing_credentials \
  "$TF_ENV_FILE lacks ${missing[*]} (run create-external-client-app; the secret needs -x or a manual copy)"
client_id=$(env_get "$TF_ENV_FILE" "$ENV_CLIENT_ID")
token_endpoint=$(env_get "$TF_ENV_FILE" "$ENV_TOKEN_ENDPOINT")
log_ok "credentials found in $TF_ENV_FILE"

# Refuse duplicates (update-policy.sh handles existing policies).
omni_get /api/policies/list orgId="$MS_ORG_ID" envId="$MS_ENV_ID" apiInstanceId="$MS_INSTANCE_ID" \
  fullInfo=false injectionPoint=outbound
ups=$(json_array "${MS_UPSTREAM_IDS[@]}")
dupes=$(jq -c --arg a "$POLICY_ASSET_ID" --argjson u "$ups" \
  '[.[]? | select(.assetId == $a and (.upstreamId as $x | $u | index($x))) | {id, upstream_id: .upstreamId}]' "$HTTP_BODY")
if [[ $dupes != '[]' ]]; then
  log_error "already applied: $(jq -r 'map("\(.id) on \(.upstream_id)") | join(", ")' <<<"$dupes")"
  emit exists --argjson d "$dupes" '{existing: $d, error: "policy already applied to these upstream(s); use update-policy.sh"}'
  exit "$EX_NOT_READY"
fi

# Config without the secret (for display); the real body adds it from the env file inside jq.
scope=$(jq -nc --arg s "$CFG_SCOPE" '$s | split(",") | map(gsub("^\\s+|\\s+$"; "")) | map(select(. != ""))')
config=$(jq -nc --arg ts "$token_endpoint" --arg cid "$client_id" --arg loc "$CFG_CREDENTIAL_LOCATION" \
  --arg fmt "$CFG_REQUEST_FORMAT" --argjson ttl "$CFG_CACHING_TTL" --argjson to "$CFG_FETCH_TIMEOUT" --argjson sc "$scope" '
  {oauthService: $ts, grantType: "clientCredentials", clientId: $cid, clientSecret: "***",
   credentialLocation: $loc, tokenRequestBodyFormat: $fmt, overwrite: true, tokenFetchTimeout: $to,
   allowRequestWithoutCredential: false, cachingTtl: $ttl} + (if ($sc | length) > 0 then {scope: $sc} else {} end)')
summary=$(jq -nc --arg i "$MS_INSTANCE_ID" --argjson u "$ups" --argjson c "$config" \
  --arg n "$POLICY_NAME" --arg a "$POLICY_ASSET_ID" --arg v "$POLICY_ASSET_VERSION" \
  '{instance_id: $i, upstream_ids: $u, policy: {name: $n, asset_id: $a, asset_version: $v}, configuration: $c}')

if [[ $MODE == validate ]]; then
  log_ok "ready to apply to upstream(s) $(jq -r 'join(", ")' <<<"$ups")"
  emit ready --argjson s "$summary" '$s'
  exit "$EX_OK"
fi

body="$WORK_DIR/apply.json"
secret=$(env_get "$TF_ENV_FILE" "$ENV_CLIENT_SECRET")
redact_add "$secret"
TF_SECRET=$secret jq -n \
  --arg org "$MS_ORG_ID" --arg env "$MS_ENV_ID" --arg inst "$MS_INSTANCE_ID" --arg asset "$MS_API_ASSET_ID" \
  --arg name "$POLICY_NAME" --arg g "$POLICY_GROUP_ID" --arg a "$POLICY_ASSET_ID" --arg v "$POLICY_ASSET_VERSION" \
  --argjson u "$ups" --argjson c "$config" '
  {orgId: $org, envId: $env, apiInstanceId: $inst, apiAssetId: $asset, policyName: $name,
   groupId: $g, assetId: $a, assetVersion: $v, upstreamIds: $u, disabled: false,
   governanceOverrideWarnings: false, pointcutData: null,
   configurationData: ($c + {clientSecret: env.TF_SECRET})}' >"$body"
http POST "$OMNI_URL/api/policies/apply-outbound" "$body"
rm -f "$body"
http_ok "apply-outbound"
created=$(jq -c '[(if type == "array" then .[] else . end) | {id, order, upstream_id: .upstreamId}]' "$HTTP_BODY")
log_ok "$POLICY_NAME created: $(jq -r 'map("\(.id) on \(.upstream_id)") | join(", ")' <<<"$created")"
emit created --argjson s "$summary" --argjson p "$created" '$s + {created: $p}'
