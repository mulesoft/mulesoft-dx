#!/usr/bin/env bash
# login.sh — browser login to a My Domain org via `sf org login web`, saved under an alias.
# Waits for the user to finish in the browser. Run in the background.
STEP=login
source "$(dirname "${BASH_SOURCE[0]}")/lib/common.sh"
USAGE="Usage: login.sh -o <alias> --instance-url https://<mydomain>.my.salesforce.com
Only custom My Domain URLs are accepted."
MODE=apply
parse_flags "$@"
require TF_ORG TF_LOGIN_URL
log_step "Logging in to $TF_LOGIN_URL as alias '$TF_ORG' — complete the login in the browser"
SF_SKIP_NEW_VERSION_CHECK=true sf org login web --alias "$TF_ORG" --instance-url "$TF_LOGIN_URL" >&2 ||
  fail "$EX_PREREQ" failed "sf org login web failed or timed out"
org_session
log_ok "logged in as $ORG_USERNAME; saved as '$TF_ORG'"
emit ok --arg u "$ORG_USERNAME" --arg url "$ORG_BASE_URL" '{username: $u, instanceUrl: $url}'
