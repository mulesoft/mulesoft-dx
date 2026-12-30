#!/usr/bin/env bash
# secret-rest.sh — ORG-WIDE setting "Allow REST API access to consumer secrets"
# (ExternalClientAppSettings.enableClientSecretInRestApiAccess). Needed to fetch the client secret via REST.
# Target state is "enabled", or "disabled" with --disable (turn it back off once the secret was fetched).
#   --check    (default) exit 0 if the setting is in the target state, 1 if not. Metadata retrieve: can take ~90s.
#   --validate check-only deploy (no changes)
#   --apply    set it to the target state, then re-check.
#              Enabling requires --yes (= the user explicitly consented to the security impact).
STEP=secret-rest
source "$(dirname "${BASH_SOURCE[0]}")/lib/common.sh"
source "$(dirname "${BASH_SOURCE[0]}")/lib/metadata.sh"
USAGE="Usage: secret-rest.sh [--check|--validate|--apply] [--disable] [--yes] -o <org> [--api-version ..] [--env-file ./salesforce-gateway.env]
  (no --disable) target = enabled; --apply needs --yes
  --disable      target = disabled. Reports whether the secret was already retrieved ($ENV_CLIENT_SECRET set in --env-file):
                 turning the setting off does not affect an already-retrieved secret."
parse_flags "$@"
require TF_ORG TF_API_VERSION

target=true
[[ $DISABLE == true ]] && target=false
target_word=$([[ $target == true ]] && echo enabled || echo disabled)


check_and_exit() {
  local status_ok=${1:-} dir value state
  log_info "    retrieving Settings:ExternalClientApp (can take a minute)…"
  dir=$(sf_retrieve "$WORK_DIR/retrieve" Settings:ExternalClientApp) ||
    fail "$EX_PREREQ" error "could not retrieve ExternalClientApp settings from '$TF_ORG'"
  value=$(xml_value "$dir/settings/ExternalClientApp.settings" enableClientSecretInRestApiAccess)
  [[ $value == true ]] || value=false
  state=$([[ $value == true ]] && echo enabled || echo disabled)
  if [[ $value == "$target" ]]; then
    log_ok "$state (target: $target_word)"
    emit "${status_ok:-$state}" --argjson v "$value" --arg t "$target_word" --argjson sr "$secret_retrieved" --arg sf "$TF_ENV_FILE" \
      '{enabled: $v, target: $t} + (if $sr == null then {} else {secret_retrieved: $sr, env_file: $sf} end)'
    exit "$EX_OK"
  fi
  if [[ $value == true ]]; then
    log_warn "⚠️  still enabled org-wide (target: $target_word)"
  else
    log_info "    $state (target: $target_word)"
  fi
  emit "$state" --argjson v "$value" --arg t "$target_word" --argjson sr "$secret_retrieved" --arg sf "$TF_ENV_FILE" \
      '{enabled: $v, target: $t} + (if $sr == null then {} else {secret_retrieved: $sr, env_file: $sf} end)'
  exit "$EX_NOT_READY"
}

log_step "Secret REST access setting ($MODE, target: $target_word)"
# With --disable, say explicitly whether the secret was already retrieved before the setting goes off.
secret_retrieved=null
if [[ $target == false ]]; then
  if env_has "$TF_ENV_FILE" "$ENV_CLIENT_SECRET"; then
    secret_retrieved=true
    log_ok "client secret already retrieved and saved in $TF_ENV_FILE — turning the setting off does not affect it"
  else
    secret_retrieved=false
    log_warn "client secret NOT retrieved yet ($ENV_CLIENT_SECRET not in $TF_ENV_FILE): once off, it can't be fetched via REST — only copied from Setup UI"
  fi
fi
case $MODE in
  check) check_and_exit ;;
  validate)
    gen_secret_rest_package "$WORK_DIR/settings" "$target"
    sf_deploy "$WORK_DIR/settings" settings --dry-run ||
      { emit invalid --argjson e "$DEPLOY_ERRORS" '{errors: $e}'; exit "$EX_DEPLOY"; }
    log_ok "check-only deploy succeeded"
    emit ready --arg t "$target_word" '{target: $t}'
    ;;
  apply)
    if [[ $target == true ]]; then
      [[ $ASSUME_YES == true ]] ||
        fail "$EX_USAGE" refused "enabling an org-wide security setting needs --yes (explicit user consent)"
      log_warn "⚠️  SECURITY WARNING: enabling org-wide 'Allow REST API access to consumer secrets' in '$TF_ORG' (turn off later with --apply --disable)"
    else
      log_info "    disabling org-wide 'Allow REST API access to consumer secrets' in '$TF_ORG'$([[ $secret_retrieved == true ]] && echo " (secret already retrieved: $TF_ENV_FILE)")"
    fi
    gen_secret_rest_package "$WORK_DIR/settings" "$target"
    sf_deploy "$WORK_DIR/settings" settings ||
      { emit failed --argjson e "$DEPLOY_ERRORS" '{errors: $e}'; exit "$EX_DEPLOY"; }
    log_ok "deployed"
    check_and_exit applied
    ;;
esac
