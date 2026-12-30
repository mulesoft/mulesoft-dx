#!/usr/bin/env bash
# profile.sh — step 1: GET /api/auth/profile. Output: org_id, org_name, username.
STEP=profile
source "$(dirname "${BASH_SOURCE[0]}")/lib/common.sh"
USAGE="Usage: profile.sh"
parse_flags "$@"
allow_modes check
omni_session

log_step "Reading MuleSoft profile"
omni_get /api/auth/profile
out=$(jq -c '{org_id: .organization.id, org_name: .organization.name, username}' "$HTTP_BODY")
[[ $(jq -r '.org_id // empty' <<<"$out") ]] || fail "$EX_API" failed "profile has no organization.id"
log_ok "org $(jq -r '"\(.org_name) (\(.org_id))"' <<<"$out")"
emit ok --argjson o "$out" '$o'
