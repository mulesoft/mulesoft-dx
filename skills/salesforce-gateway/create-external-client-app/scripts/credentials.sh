#!/usr/bin/env bash
# credentials.sh — read the External Client Application's consumer key (Client ID) and, if the org allows it, the secret, via Connect REST.
# Read-only in the org. Writes SALESFORCE_GATEWAY_CLIENT_ID, SALESFORCE_GATEWAY_TOKEN_ENDPOINT and SALESFORCE_GATEWAY_CLIENT_SECRET to --env-file
# (default ./salesforce-gateway.env, owner-only chmod 600) — the secret never goes to stdout/logs.
# Output: client_id (not secret), secret_retrieved, env_file, token_endpoint.
STEP=credentials
source "$(dirname "${BASH_SOURCE[0]}")/lib/common.sh"
USAGE="Usage: credentials.sh -o <org> [--app-name ..] [--api-version ..] [--env-file ./salesforce-gateway.env]
Secret is only returned when secret-rest.sh is enabled AND the caller has ViewClientSecret + ExternalClientAppDeveloper."
MODE=fetch
parse_flags "$@"
require TF_ORG TF_APP_NAME TF_API_VERSION

log_step "Credentials for External Client Application $TF_APP_NAME"
org_session
app_id=$(sf_query "SELECT Id FROM ExternalClientApplication WHERE DeveloperName='$(soql_escape "$TF_APP_NAME")'" | jq -r '.[0].Id // empty') || true
[[ -n $app_id ]] || fail "$EX_CREDS" missing "External Client Application '$TF_APP_NAME' not found (run external-client-app.sh --apply)"

consumer_id=""
for attempt in 1 2 3 4; do # credentials can lag right after deploy
  consumer_id=$(sf_rest_get "/services/data/v$TF_API_VERSION/apps/oauth/credentials/$app_id" 2>>"$SF_STDERR_LOG" |
    jq -r '.consumers[0].id // empty') || true
  [[ -n $consumer_id ]] && break
  log_debug "consumer not ready (attempt $attempt)"
  sleep $((attempt * 2))
done
[[ -n $consumer_id ]] || fail "$EX_CREDS" failed "could not read OAuth consumer for External Client Application $app_id"

creds=$(sf_rest_get "/services/data/v$TF_API_VERSION/apps/oauth/credentials/$app_id/$consumer_id?part=KeyAndSecret" 2>>"$SF_STDERR_LOG") || creds='{}'
client_id=$(jq -r '.key // empty' <<<"$creds")
secret=$(jq -r '.secret // empty' <<<"$creds")
unset creds
[[ -n $client_id ]] || fail "$EX_CREDS" failed "could not read consumer key for External Client Application $app_id"
log_ok "Client ID retrieved"

secret_ok=false warnings='[]' token_endpoint="$ORG_BASE_URL/services/oauth2/token"
kvs=("$ENV_CLIENT_ID=$client_id" "$ENV_TOKEN_ENDPOINT=$token_endpoint")
if [[ -n $secret ]]; then
  kvs+=("$ENV_CLIENT_SECRET=$secret")
else
  warnings='["secret not returned: enable secret-rest.sh (-x) and ensure ViewClientSecret + ExternalClientAppDeveloper, or copy it from Setup UI"]'
  log_warn "$(jq -r '.[0]' <<<"$warnings")"
fi
if env_write "$TF_ENV_FILE" "${kvs[@]}"; then
  [[ -n $secret ]] && secret_ok=true
  log_ok "$ENV_CLIENT_ID + $ENV_TOKEN_ENDPOINT$([[ -n $secret ]] && echo " + $ENV_CLIENT_SECRET") written to $TF_ENV_FILE (chmod 600, owner only)"
else
  warnings=$(jq -c --arg f "$TF_ENV_FILE" '. + ["could not write \($f)"]' <<<"$warnings")
  log_warn "could not write $TF_ENV_FILE"
fi
unset secret kvs

emit ok --arg cid "$client_id" --argjson s "$secret_ok" --arg f "$TF_ENV_FILE" --arg url "$ORG_BASE_URL" --arg te "$token_endpoint" \
  --arg id "$app_id" --argjson w "$warnings" \
  '{client_id: $cid, secret_retrieved: $s, env_file: $f,
    my_domain: $url, token_endpoint: $te, app_id: $id, warnings: $w}'
