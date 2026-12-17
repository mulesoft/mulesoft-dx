#!/usr/bin/env bash
# update-policy.sh — step 7b: POST /api/policies/update — re-bind an existing Credential Injection - OAuth2 policy
# to the External Client App credentials from --env-file (SALESFORCE_GATEWAY_CLIENT_ID / _CLIENT_SECRET / _TOKEN_ENDPOINT).
# Keeps the policy's other settings; only overrides config flags passed explicitly (--scope, --caching-ttl, ...).
# --validate (default): read-only — prints current vs new config (secret redacted) and the changed keys.
# --apply: same checks, then updates the policy(ies). The client secret never goes to stdout/logs/argv.
STEP=update-policy
source "$(dirname "${BASH_SOURCE[0]}")/lib/common.sh"
USAGE="Usage: update-policy.sh [--validate|--apply] --org-id <org> --env-id <env> --instance-id <id> --api-asset-id <asset>
  --upstream-id <id> [--upstream-id <id>]... [--policy-id <id>] [--env-file ./salesforce-gateway.env]
  [--credential-location body|header] [--request-format urlEncoded|json] [--scope a,b]
  [--caching-ttl N] [--token-fetch-timeout N]"
MODE=validate
parse_flags "$@"
allow_modes validate apply
require MS_ORG_ID MS_ENV_ID MS_INSTANCE_ID MS_API_ASSET_ID MS_UPSTREAM_IDS MS_POLICY_ID \
  CFG_CREDENTIAL_LOCATION CFG_REQUEST_FORMAT CFG_CACHING_TTL CFG_FETCH_TIMEOUT
omni_session

log_step "Update $POLICY_NAME on LLM proxy $MS_INSTANCE_ID"
missing=()
for k in "$ENV_CLIENT_ID" "$ENV_CLIENT_SECRET" "$ENV_TOKEN_ENDPOINT"; do env_has "$TF_ENV_FILE" "$k" || missing+=("$k"); done
((${#missing[@]} == 0)) || fail "$EX_PREREQ" missing_credentials \
  "$TF_ENV_FILE lacks ${missing[*]} (run create-external-client-app; the secret needs -x or a manual copy)"
client_id=$(env_get "$TF_ENV_FILE" "$ENV_CLIENT_ID")
token_endpoint=$(env_get "$TF_ENV_FILE" "$ENV_TOKEN_ENDPOINT")
log_ok "credentials found in $TF_ENV_FILE"

# Existing policies (same query as the UI; includes configurationData without the secret).
omni_get /api/policies/list orgId="$MS_ORG_ID" envId="$MS_ENV_ID" apiInstanceId="$MS_INSTANCE_ID" assetId="$MS_API_ASSET_ID"
ups=$(json_array "${MS_UPSTREAM_IDS[@]}")
targets=$(jq -c --arg a "$POLICY_ASSET_ID" --argjson u "$ups" --arg p "$MS_POLICY_ID" '
  [.[]? | select(.assetId == $a and (.upstreamId as $x | $u | index($x)) and ($p == "" or (.id | tostring) == $p))
   | {id: (.id | tostring), upstream_id: .upstreamId, asset_version: .assetVersion, disabled: (.disabled // false),
      pointcut: .pointcutData, current: ((.configurationData // {}) | del(.clientSecret))}]' "$HTTP_BODY")
if [[ $targets == '[]' ]]; then
  log_info "    no $POLICY_NAME${MS_POLICY_ID:+ $MS_POLICY_ID} on upstream(s) $(jq -r 'join(", ")' <<<"$ups") (use apply-policy.sh)"
  emit missing --argjson u "$ups" '{upstream_ids: $u, error: "no existing policy to update; use apply-policy.sh"}'
  exit "$EX_NOT_READY"
fi

# Overrides: salesforce-gateway.env credentials always; other keys only if their flag was given.
set_keys=$(json_array "${CFG_SET[@]+"${CFG_SET[@]}"}")
scope=$(jq -nc --arg s "$CFG_SCOPE" '$s | split(",") | map(gsub("^\\s+|\\s+$"; "")) | map(select(. != ""))')
overrides=$(jq -nc --arg ts "$token_endpoint" --arg cid "$client_id" --arg loc "$CFG_CREDENTIAL_LOCATION" \
  --arg fmt "$CFG_REQUEST_FORMAT" --argjson ttl "$CFG_CACHING_TTL" --argjson to "$CFG_FETCH_TIMEOUT" --argjson sc "$scope" \
  --argjson set "$set_keys" '
  {credentialLocation: $loc, tokenRequestBodyFormat: $fmt, cachingTtl: $ttl, tokenFetchTimeout: $to, scope: $sc}
  | with_entries(select(.key as $k | $set | index($k)))
  | if has("scope") and (.scope | length) == 0 then .scope = null else . end
  | {oauthService: $ts, grantType: "clientCredentials", clientId: $cid} + .')
plan=$(jq -c --argjson o "$overrides" '
  map(.current as $cur | (($cur + $o) | with_entries(select(.value != null))) as $n
      | {id, upstream_id, asset_version, current: $cur, configuration: ($n + {clientSecret: "***"}),
         changed: ([$n | to_entries[] | select(.value != $cur[.key]) | .key] + ["clientSecret"] | unique)})' <<<"$targets")
summary=$(jq -nc --arg i "$MS_INSTANCE_ID" --arg n "$POLICY_NAME" --arg a "$POLICY_ASSET_ID" --argjson p "$plan" \
  '{instance_id: $i, policy: {name: $n, asset_id: $a}, policies: $p}')

if [[ $MODE == validate ]]; then
  log_ok "ready to update $(jq -r 'map("\(.id) on \(.upstream_id) (changes: \(.changed | join(", ")))") | join("; ")' <<<"$plan")"
  emit ready --argjson s "$summary" '$s'
  exit "$EX_OK"
fi

updated=()
body="$WORK_DIR/update.json"
secret=$(env_get "$TF_ENV_FILE" "$ENV_CLIENT_SECRET")
redact_add "$secret"
while IFS= read -r t; do
  id=$(jq -r .id <<<"$t")
  TF_SECRET=$secret jq -n --argjson t "$t" --argjson o "$overrides" \
    --arg org "$MS_ORG_ID" --arg env "$MS_ENV_ID" --arg inst "$MS_INSTANCE_ID" --arg asset "$MS_API_ASSET_ID" \
    --arg name "$POLICY_NAME" --arg g "$POLICY_GROUP_ID" --arg a "$POLICY_ASSET_ID" '
    {orgId: $org, envId: $env, apiInstanceId: $inst, policyName: $name, groupId: $g, assetId: $a,
     assetVersion: $t.asset_version,
     configurationData: (($t.current + $o) | with_entries(select(.value != null)) | . + {clientSecret: env.TF_SECRET}),
     disabled: $t.disabled, provider: "mulesoft", apiAssetId: $asset, upstreamIds: [$t.upstream_id],
     governanceOverrideWarnings: false, pointcutData: $t.pointcut, policyId: $t.id, direction: "outbound"}' >"$body"
  http POST "$OMNI_URL/api/policies/update" "$body"
  rm -f "$body"
  http_ok "update policy $id"
  jq -e '.updated == true' "$HTTP_BODY" >/dev/null || fail "$EX_API" failed "update policy $id: response did not confirm updated=true"
  log_ok "$POLICY_NAME $id updated"
  updated+=("$id")
done < <(jq -c '.[]' <<<"$targets")
emit updated --argjson s "$summary" --argjson u "$(json_array "${updated[@]}")" '$s + {updated: $u}'
