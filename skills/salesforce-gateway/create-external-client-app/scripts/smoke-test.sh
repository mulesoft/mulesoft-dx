#!/usr/bin/env bash
# smoke-test.sh — client_credentials token request against the org's token endpoint.
# Credentials go to curl via stdin, never argv. Prints token metadata only (never the token).
STEP=smoke-test
source "$(dirname "${BASH_SOURCE[0]}")/lib/common.sh"
USAGE="Usage: smoke-test.sh -o <org> [--env-file ./salesforce-gateway.env] [--client-id <id>]
Reads SALESFORCE_GATEWAY_CLIENT_ID / SALESFORCE_GATEWAY_CLIENT_SECRET from --env-file (--client-id overrides the ID).
Exit 6 if rejected — new policies can take ~1 minute to propagate; re-run."
MODE=check
parse_flags "$@"
[[ -n $TF_CLIENT_ID ]] || TF_CLIENT_ID=$(env_get "$TF_ENV_FILE" "$ENV_CLIENT_ID")
require TF_ORG TF_CLIENT_ID
env_has "$TF_ENV_FILE" "$ENV_CLIENT_SECRET" ||
  fail "$EX_USAGE" invalid "$ENV_CLIENT_SECRET missing in '$TF_ENV_FILE' (run credentials.sh with -x)"

log_step "client_credentials smoke test"
org_session
esc() { local s=${1//\\/\\\\}; printf '%s' "${s//\"/\\\"}"; }
resp=$({
  printf 'url = "%s/services/oauth2/token"\ndata = "grant_type=client_credentials"\n' "$ORG_BASE_URL"
  printf 'data-urlencode = "client_id=%s"\n' "$(esc "$TF_CLIENT_ID")"
  printf 'data-urlencode = "client_secret=%s"\n' "$(esc "$(env_get "$TF_ENV_FILE" "$ENV_CLIENT_SECRET")")"
} | curl -sS --max-time 60 -K -) || fail "$EX_SMOKE" error "token request failed (network)"

if jq -e .access_token >/dev/null 2>&1 <<<"$resp"; then
  log_ok "token issued"
  emit ok --argjson r "$resp" '{token: ($r | {token_type, scope, instance_url, issued_at})}'
  exit "$EX_OK"
fi
err=$(jq -c '{error, error_description}' <<<"$resp" 2>/dev/null || jq -nc --arg r "$resp" '{error: $r}')
log_warn "token request rejected: $err (policies can take ~1 min to propagate; re-run)"
emit rejected --argjson e "$err" '{response: $e}'
exit "$EX_SMOKE"
