#!/usr/bin/env bash
# login.sh — step 0: POST $MULESOFT_URL/accounts/login with MULESOFT_USER / MULESOFT_PASSWORD.
# Writes the access token to --token-file (chmod 600). Token and password never go to stdout/logs/argv.
STEP=login
source "$(dirname "${BASH_SOURCE[0]}")/lib/common.sh"
USAGE="Usage: login.sh [--token-file ./.mulesoft-token]"
MODE=apply
parse_flags "$@"
require MULESOFT_URL MULESOFT_USER MULESOFT_PASSWORD
redact_add "$MULESOFT_PASSWORD"

log_step "Logging in to ${MULESOFT_URL%/} as $MULESOFT_USER"
body="$WORK_DIR/login.json"
jq -n '{username: env.MULESOFT_USER, password: env.MULESOFT_PASSWORD}' >"$body"
http POST "${MULESOFT_URL%/}/accounts/login" "$body"
rm -f "$body"
http_ok "login"
token=$(jq -r '.access_token // empty' "$HTTP_BODY")
[[ -n $token ]] || fail "$EX_AUTH" unauthorized "login response has no access_token"
(umask 077; printf '%s' "$token" >"$MS_TOKEN_FILE") && chmod 600 "$MS_TOKEN_FILE" ||
  fail "$EX_PREREQ" failed "could not write $MS_TOKEN_FILE"
unset token
log_ok "access token written to $MS_TOKEN_FILE (chmod 600)"
emit ok --arg f "$MS_TOKEN_FILE" --arg t "$(jq -r '.token_type // empty' "$HTTP_BODY")" \
  '{token_file: $f, token_type: $t}'
