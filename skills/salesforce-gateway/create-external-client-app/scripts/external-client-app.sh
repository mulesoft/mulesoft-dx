#!/usr/bin/env bash
# external-client-app.sh — External Client Application + OAuth settings + global OAuth settings + OAuth policies.
#   --check    (default) External Client Application exists; retrieves its metadata and compares the fields this tool sets
#   --validate check-only deploy of the generated metadata (no changes)
#   --apply    deploy (upsert), then re-check
STEP=external-client-app
source "$(dirname "${BASH_SOURCE[0]}")/lib/common.sh"
source "$(dirname "${BASH_SOURCE[0]}")/lib/metadata.sh"
USAGE="Usage: external-client-app.sh [--check|--validate|--apply] -o <org> -u <service-user> -e <admin-email>
       [--app-name ..] [--app-label ..] [--permset-name ..] [--scopes ..] [--callback-url ..] [--api-version ..] [--keep-dir <dir>]
The permission set and integration user must exist before --validate/--apply (run permset.sh first)."
parse_flags "$@"
require TF_ORG TF_SERVICE_USER TF_ADMIN_EMAIL TF_APP_NAME TF_PERMSET_NAME TF_API_VERSION TF_CALLBACK_URL

sorted_csv() { tr ',' '\n' <<<"$1" | sed 's/^ *//; s/ *$//' | grep -v '^$' | sort | paste -sd, -; }

check_and_exit() {
  local status_ok=${1:-ok} app_id a=$TF_APP_NAME dir f
  app_id=$(sf_query "SELECT Id FROM ExternalClientApplication WHERE DeveloperName='$(soql_escape "$a")'" | jq -r '.[0].Id // empty') ||
    fail "$EX_PREREQ" error "External Client Application lookup failed in org '$TF_ORG'"
  if [[ -z $app_id ]]; then
    log_warn "External Client Application $a not found"
    emit missing --arg a "$a" '{external_client_app: {name: $a}}'
    exit "$EX_NOT_READY"
  fi
  log_ok "External Client Application $a exists ($app_id); retrieving metadata to verify…"
  dir=$(sf_retrieve "$WORK_DIR/retrieve" "ExternalClientApplication:$a" "ExtlClntAppOauthSettings:${a}_oauth" \
    "ExtlClntAppGlobalOauthSettings:${a}_glbloauth" "ExtlClntAppOauthConfigurablePolicies:${a}_oauthPlcy") ||
    fail "$EX_PREREQ" error "metadata retrieve failed for External Client Application $a"

  f="$dir/externalClientApps/$a.eca"
  if [[ -f $f ]]; then
    expect_eq contactEmail "$TF_ADMIN_EMAIL" "$(xml_value "$f" contactEmail)"
    expect_eq label "$TF_APP_LABEL" "$(xml_value "$f" label)"
  else drift_add "component ExternalClientApplication" present missing; fi

  f="$dir/extlClntAppOauthSettings/${a}_oauth.ecaOauth"
  if [[ -f $f ]]; then
    expect_eq scopes "$(sorted_csv "$TF_OAUTH_SCOPES")" "$(sorted_csv "$(xml_value "$f" commaSeparatedOauthScopes)")"
  else drift_add "component ExtlClntAppOauthSettings" present missing; fi

  f="$dir/extlClntAppGlobalOauthSets/${a}_glbloauth.ecaGlblOauth"
  if [[ -f $f ]]; then
    expect_eq "global isClientCredentialsFlowEnabled" true "$(xml_value "$f" isClientCredentialsFlowEnabled)"
    expect_eq callbackUrl "$TF_CALLBACK_URL" "$(xml_value "$f" callbackUrl)"
  else drift_add "component ExtlClntAppGlobalOauthSettings" present missing; fi

  f="$dir/extlClntAppOauthPolicies/${a}_oauthPlcy.ecaOauthPlcy"
  if [[ -f $f ]]; then
    expect_eq "policy isClientCredentialsFlowEnabled" true "$(xml_value "$f" isClientCredentialsFlowEnabled)"
    expect_eq clientCredentialsFlowUser "$TF_SERVICE_USER" "$(xml_value "$f" clientCredentialsFlowUser)"
    expect_eq permittedUsersPolicyType AdminApprovedPreAuthorized "$(xml_value "$f" permittedUsersPolicyType)"
    local ps
    ps=$(xml_value "$f" commaSeparatedPermissionSet)
    [[ ,$(sorted_csv "$ps"), == *,"$TF_PERMSET_NAME",* ]] || drift_add commaSeparatedPermissionSet "contains $TF_PERMSET_NAME" "$ps"
  else drift_add "component ExtlClntAppOauthConfigurablePolicies" present missing; fi

  if [[ $DRIFT != '[]' ]]; then
    jq -r '.[] | "\(.field): expected \(.expected), got \(.actual)"' <<<"$DRIFT" | while IFS= read -r l; do log_warn "$l"; done
    emit drift --arg id "$app_id" --argjson d "$DRIFT" '{external_client_app: {id: $id}, drift: $d}'
    exit "$EX_NOT_READY"
  fi
  log_ok "External Client Application configuration matches"
  emit "$status_ok" --arg id "$app_id" --arg a "$a" '{external_client_app: {id: $id, name: $a}}'
  exit "$EX_OK"
}

log_step "External Client Application $TF_APP_NAME ($MODE)"
case $MODE in
  check) check_and_exit ;;
  validate)
    gen_external_client_app_package "$WORK_DIR/app"
    sf_deploy "$WORK_DIR/app" external-client-app --dry-run ||
      { emit invalid --argjson e "$DEPLOY_ERRORS" '{errors: $e}'; exit "$EX_DEPLOY"; }
    log_ok "check-only deploy succeeded"
    emit ready '{}'
    ;;
  apply)
    gen_external_client_app_package "$WORK_DIR/app"
    sf_deploy "$WORK_DIR/app" external-client-app ||
      { emit failed --argjson e "$DEPLOY_ERRORS" '{errors: $e}'; exit "$EX_DEPLOY"; }
    log_ok "deployed"
    check_and_exit applied
    ;;
esac
