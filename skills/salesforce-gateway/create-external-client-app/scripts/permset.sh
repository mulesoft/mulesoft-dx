#!/usr/bin/env bash
# permset.sh — permission set (API Enabled) assigned to the integration user.
#   --check    (default) permset exists, ApiEnabled, assigned to -u
#   --validate check-only deploy of the generated metadata (no changes)
#   --apply    deploy + assign, then re-check
STEP=permset
source "$(dirname "${BASH_SOURCE[0]}")/lib/common.sh"
source "$(dirname "${BASH_SOURCE[0]}")/lib/metadata.sh"
USAGE="Usage: permset.sh [--check|--validate|--apply] -o <org> -u <service-user>
       [--permset-name ..] [--permset-label ..] [--api-version ..] [--keep-dir <dir>]"
parse_flags "$@"
require TF_ORG TF_SERVICE_USER TF_PERMSET_NAME TF_API_VERSION

check_and_exit() {
  local status_ok=${1:-ok} ps assigned
  ps=$(sf_query "SELECT Id, Name, Label, PermissionsApiEnabled FROM PermissionSet WHERE Name='$(soql_escape "$TF_PERMSET_NAME")'" |
    jq -c '.[0] // empty | {id: .Id, name: .Name, label: .Label, api_enabled: .PermissionsApiEnabled}') ||
    fail "$EX_PREREQ" error "permission set lookup failed in org '$TF_ORG'"
  if [[ -z $ps ]]; then
    log_warn "permission set $TF_PERMSET_NAME not found"
    emit missing --arg n "$TF_PERMSET_NAME" '{permset: {name: $n}, assigned: false}'
    exit "$EX_NOT_READY"
  fi
  expect_eq ApiEnabled true "$(jq -r .api_enabled <<<"$ps")"
  assigned=$(sf_query "SELECT Id FROM PermissionSetAssignment WHERE PermissionSet.Name='$(soql_escape "$TF_PERMSET_NAME")' AND Assignee.Username='$(soql_escape "$TF_SERVICE_USER")'" |
    jq 'length > 0') || fail "$EX_PREREQ" error "assignment lookup failed"
  expect_eq "assigned to $TF_SERVICE_USER" true "$assigned"
  if [[ $DRIFT != '[]' ]]; then
    jq -r '.[] | "\(.field): expected \(.expected), got \(.actual)"' <<<"$DRIFT" | while IFS= read -r l; do log_warn "$l"; done
    emit drift --argjson p "$ps" --argjson a "$assigned" --argjson d "$DRIFT" '{permset: $p, assigned: $a, drift: $d}'
    exit "$EX_NOT_READY"
  fi
  log_ok "permission set $TF_PERMSET_NAME ok, assigned to $TF_SERVICE_USER"
  emit "$status_ok" --argjson p "$ps" '{permset: $p, assigned: true}'
  exit "$EX_OK"
}

log_step "Permission set $TF_PERMSET_NAME ($MODE)"
case $MODE in
  check) check_and_exit ;;
  validate)
    gen_permset_package "$WORK_DIR/ps"
    sf_deploy "$WORK_DIR/ps" permset --dry-run ||
      { emit invalid --argjson e "$DEPLOY_ERRORS" '{errors: $e}'; exit "$EX_DEPLOY"; }
    log_ok "check-only deploy succeeded"
    emit ready '{}'
    ;;
  apply)
    gen_permset_package "$WORK_DIR/ps"
    sf_deploy "$WORK_DIR/ps" permset ||
      { emit failed --argjson e "$DEPLOY_ERRORS" '{errors: $e}'; exit "$EX_DEPLOY"; }
    log_ok "deployed"
    if out=$(sf_run org assign permset -o "$TF_ORG" -n "$TF_PERMSET_NAME" -b "$TF_SERVICE_USER" --json 2>>"$SF_STDERR_LOG"); then
      log_ok "assigned to $TF_SERVICE_USER"
    else
      # Already-assigned is reported as a failure by sf; the re-check below decides.
      log_debug "assign: $(jq -c '.result.failures // .message' <<<"$out" 2>/dev/null)"
    fi
    check_and_exit applied
    ;;
esac
