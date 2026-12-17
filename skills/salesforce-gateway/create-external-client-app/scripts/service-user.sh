#!/usr/bin/env bash
# service-user.sh — the External Client Application's run-as (client_credentials) user.
#   --check    (default) user exists and is active
#   --validate profile exists; reports whether the user would be created or reused (no changes)
#   --apply    create the user if absent, then re-check
STEP=service-user
source "$(dirname "${BASH_SOURCE[0]}")/lib/common.sh"
USAGE="Usage: service-user.sh [--check|--validate|--apply] -o <org> -u <service-user> [-e <email>]
       [--profile <name>] [--first-name ..] [--last-name ..] [--user-alias ..]
-e is required for --validate/--apply (used as the new user's email)."
parse_flags "$@"
require TF_ORG TF_SERVICE_USER
[[ $MODE == check ]] || require TF_ADMIN_EMAIL TF_USER_ALIAS

lookup_user() {
  USER_REC=$(sf_query "SELECT Id, Username, IsActive, Email, Profile.Name FROM User WHERE Username='$(soql_escape "$TF_SERVICE_USER")'" |
    jq -c '.[0] // empty | {id: .Id, username: .Username, active: .IsActive, email: .Email, profile: .Profile.Name}') ||
    fail "$EX_PREREQ" error "user lookup failed in org '$TF_ORG' (not authenticated? run prereqs.sh -o $TF_ORG)"
}

# emit check result; exit 0 if exists+active
check_and_exit() {
  local status_ok=${1:-ok}
  lookup_user
  if [[ -z $USER_REC ]]; then
    log_warn "user $TF_SERVICE_USER not found"
    emit missing --arg u "$TF_SERVICE_USER" '{user: {username: $u}}'
    exit "$EX_NOT_READY"
  fi
  if [[ $(jq -r .active <<<"$USER_REC") != true ]]; then
    log_warn "user $TF_SERVICE_USER exists but is inactive"
    emit drift --argjson u "$USER_REC" '{user: $u, drift: [{field: "IsActive", expected: "true", actual: "false"}]}'
    exit "$EX_NOT_READY"
  fi
  local warnings='[]' actual_profile
  actual_profile=$(jq -r .profile <<<"$USER_REC")
  if [[ $actual_profile != "$TF_PROFILE_NAME" ]]; then
    warnings=$(jq -nc --arg a "$actual_profile" --arg p "$TF_PROFILE_NAME" '["profile is \($a), not \($p) (existing user reused as-is)"]')
    log_warn "$(jq -r '.[0]' <<<"$warnings")"
  fi
  log_ok "user $TF_SERVICE_USER $(jq -r .id <<<"$USER_REC") active"
  emit "$status_ok" --argjson u "$USER_REC" --argjson w "$warnings" '{user: $u, warnings: $w}'
  exit "$EX_OK"
}

log_step "Integration user $TF_SERVICE_USER ($MODE)"
case $MODE in
  check) check_and_exit ;;
  validate | apply)
    lookup_user
    if [[ -n $USER_REC ]]; then
      log_ok "already exists — will be reused"
      [[ $MODE == validate ]] && { emit ready --argjson u "$USER_REC" '{action: "reuse", user: $u}'; exit 0; }
      check_and_exit unchanged
    fi
    profile_id=$(sf_query "SELECT Id FROM Profile WHERE Name='$(soql_escape "$TF_PROFILE_NAME")'" | jq -r '.[0].Id // empty') ||
      fail "$EX_PREREQ" error "profile lookup failed"
    [[ -n $profile_id ]] || fail "$EX_PREREQ" invalid "profile '$TF_PROFILE_NAME' not found (Salesforce Integration license?)"
    log_ok "profile '$TF_PROFILE_NAME' found ($profile_id)"
    if [[ $MODE == validate ]]; then
      emit ready --arg p "$profile_id" '{action: "create", profile_id: $p}'
      exit 0
    fi
    out=$(sf_run data create record -o "$TF_ORG" --json -s User -v \
      "FirstName='$TF_USER_FIRST_NAME' LastName='$TF_USER_LAST_NAME' Alias='$TF_USER_ALIAS' Email='$TF_ADMIN_EMAIL' Username='$TF_SERVICE_USER' ProfileId=$profile_id TimeZoneSidKey=America/Los_Angeles LocaleSidKey=en_US LanguageLocaleKey=en_US EmailEncodingKey=UTF-8 IsActive=true" \
      2>>"$SF_STDERR_LOG") || fail "$EX_DEPLOY" failed "user creation failed: $(jq -r '.message // empty' <<<"$out" 2>/dev/null)"
    log_ok "created $(jq -r .result.id <<<"$out")"
    check_and_exit created
    ;;
esac
