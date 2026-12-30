#!/usr/bin/env bash
# list-orgs.sh — list orgs authenticated in the sf CLI (read-only).
STEP=list-orgs
source "$(dirname "${BASH_SOURCE[0]}")/lib/common.sh"
USAGE="Usage: list-orgs.sh
Lists sf CLI orgs: {orgs: [{alias, username, instanceUrl, connected}]}."
parse_flags "$@"
SF_ORG_LIST="$(dirname "${BASH_SOURCE[0]}")/sf-org-list.sh" # sf org list --json without access tokens
out=$("$SF_ORG_LIST" 2>>"$SF_STDERR_LOG") ||
  fail "$EX_PREREQ" failed "Salesforce CLI could not list authenticated orgs; inspect the output of sf-org-list.sh for the cause"
if ! jq -e '.status == 0 and (.result | type == "object")' <<<"$out" >/dev/null 2>&1; then
  fail "$EX_PREREQ" failed "Salesforce CLI returned an invalid or unsuccessful org list response"
fi
if jq -e '[(.result.nonScratchOrgs[]?, .result.scratchOrgs[]?)] | length == 0' <<<"$out" >/dev/null; then
  diagnostic=$("$SF_ORG_LIST" --skip-connection-status 2>>"$SF_STDERR_LOG") || diagnostic='{}'
  if jq -e '(.warnings // []) | any(.[]; test("auth file.*invalid|Keychain|SecKeychain"; "i"))' <<<"$diagnostic" >/dev/null; then
    fail "$EX_PREREQ" auth_unavailable "Salesforce CLI could not read saved org authentication from macOS Keychain; retry with approved access outside the sandbox"
  fi
fi
emit ok --argjson r "$out" '{orgs: [($r.result.nonScratchOrgs[]?, $r.result.scratchOrgs[]?)
  | {alias: (.alias // null), username, instanceUrl, connected: ((.connectedStatus // "") == "Connected")}]}'
