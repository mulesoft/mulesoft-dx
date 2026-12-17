#!/usr/bin/env bash
# sf-org-list.sh — `sf org list --json` with credentials removed (accessToken, refreshToken, password, clientSecret),
# so its output is safe to show to an LLM. Extra args are passed to `sf org list` (e.g. --skip-connection-status).
# Exit code is sf's; if sf's output isn't JSON, nothing of it is printed (it could hold a token).
set -uo pipefail

command -v jq >/dev/null 2>&1 || { printf '[ERROR] jq not found (brew install jq)\n' >&2; exit 3; }
command -v sf >/dev/null 2>&1 || { printf '[ERROR] Salesforce CLI (sf) not found\n' >&2; exit 3; }

out=$(SF_SKIP_NEW_VERSION_CHECK=true SF_DISABLE_TELEMETRY=true SF_DISABLE_LOG_FILE=true NO_COLOR=1 \
  sf org list --json "$@")
rc=$?

jq 'walk(if type == "object" then del(.accessToken, .refreshToken, .password, .clientSecret) else . end)' \
  <<<"$out" 2>/dev/null ||
  { printf '{"status":1,"message":"sf org list returned non-JSON output (suppressed)"}\n'; rc=${rc/#0/1}; }
unset out
exit "$rc"
