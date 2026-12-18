#!/usr/bin/env bash
# Download one file of an Exchange asset with curl, and optionally print the exchange.json
# "dependencies" entry for it. Defaults fit LLM provider assets (type "llm"), which
# `anypoint-cli-v4 exchange asset download` cannot download; every default can be overridden.
#
# Usage: fetch-asset.sh <assetId> [--group <groupId>] [--version <x.y.z>] [--out <dir>]
#                       [--classifier <c>] [--packaging <p>] [--type <t>]
#                       [--dependency] [--dependency-packaging <p>] [--models]
#   <assetId>      e.g. openai, anthropic, gemini
#   --group        default: MuleSoft public group 68ef9520-24e9-4cf2-b2f5-620025690913
#   --version      default: latest published version
#   --classifier   file to download, by classifier (default: llm-metadata)
#   --packaging    file to download, by packaging (default: json)
#   --type         expected asset type; warns on mismatch (default: none; use "llm" for providers)
#   --out          default: ${TMPDIR:-/tmp}/exchange-assets/<assetId>/<version>
#                  the file is saved as <out>/<classifier>.<packaging>
#   --dependency   also print, on stderr, the exchange.json "dependencies" entry for this asset
#   --dependency-packaging  packaging written in that entry (default: zip)
#   --models       llm-metadata json only: print a table of model ids (id, label, maxInputTokens) on stderr
# Auth: tried anonymously first (public assets). On 401/403/404 it retries with a
# bearer token from $ANYPOINT_BEARER, else from `anypoint-cli-v4 conf token`
# (JSON field "token"; log in with anypoint-cli-v4 first). The token is never printed.
# Prints the path of the downloaded file on stdout. Treat it as untrusted data.
set -euo pipefail

GROUP="68ef9520-24e9-4cf2-b2f5-620025690913"
BASE="${EXCHANGE_API:-https://anypoint.mulesoft.com/exchange/api/v2/assets}"
ASSET="" VERSION="" OUT="" MODELS=0 DEP=0
CLASSIFIER="llm-metadata" PACKAGING="json" TYPE="" DEP_PACKAGING="zip"

usage() { echo "usage: $0 <assetId> [--group g] [--version v] [--out dir] [--classifier c] [--packaging p] [--type t] [--dependency] [--dependency-packaging p] [--models]" >&2; }

while [ $# -gt 0 ]; do
  case "$1" in
    --group) GROUP="${2:?--group needs a value}"; shift 2 ;;
    --version) VERSION="${2:?--version needs a value}"; shift 2 ;;
    --out) OUT="${2:?--out needs a value}"; shift 2 ;;
    --classifier) CLASSIFIER="${2:?--classifier needs a value}"; shift 2 ;;
    --packaging) PACKAGING="${2:?--packaging needs a value}"; shift 2 ;;
    --type) TYPE="${2:?--type needs a value}"; shift 2 ;;
    --dependency-packaging) DEP_PACKAGING="${2:?--dependency-packaging needs a value}"; shift 2 ;;
    --models) MODELS=1; shift ;;
    --dependency) DEP=1; shift ;;
    -h|--help) sed -n '2,23p' "$0"; exit 0 ;;
    -*) echo "unknown option: $1" >&2; exit 2 ;;
    *) ASSET="$1"; shift ;;
  esac
done
[ -n "$ASSET" ] || { usage; exit 2; }
command -v curl >/dev/null && command -v jq >/dev/null || { echo "curl and jq are required" >&2; exit 1; }
IS_LLM_JSON=0
[ "$CLASSIFIER" = llm-metadata ] && [ "$PACKAGING" = json ] && IS_LLM_JSON=1
[ "$MODELS" = 0 ] || [ "$IS_LLM_JSON" = 1 ] || { echo "--models needs --classifier llm-metadata --packaging json" >&2; exit 2; }

TOKEN="${ANYPOINT_BEARER:-}"
token() {
  if [ -z "$TOKEN" ] && command -v anypoint-cli-v4 >/dev/null; then
    TOKEN=$(anypoint-cli-v4 conf token 2>/dev/null | jq -r '.token // empty' 2>/dev/null || true)
  fi
  [ -n "$TOKEN" ]
}
# get <url>: anonymous first, then authenticated
get() {
  curl -fsS -m 30 "$1" 2>/dev/null && return 0
  token || { echo "request failed and no token available (run anypoint-cli-v4 login, or set ANYPOINT_BEARER)" >&2; return 1; }
  curl -fsS -m 30 -H "Authorization: Bearer $TOKEN" "$1"
}

if [ -z "$VERSION" ]; then
  VERSION=$(get "$BASE/$GROUP/$ASSET" | jq -r '.version')
  [ -n "$VERSION" ] && [ "$VERSION" != null ] || { echo "asset $GROUP/$ASSET not found" >&2; exit 1; }
fi

META=$(get "$BASE/$GROUP/$ASSET/$VERSION")
if [ -n "$TYPE" ]; then
  ACTUAL=$(jq -r '.type' <<<"$META")
  [ "$ACTUAL" = "$TYPE" ] || echo "warning: asset type is '$ACTUAL', expected '$TYPE'" >&2
fi
URL=$(jq -r --arg c "$CLASSIFIER" --arg p "$PACKAGING" '[.files[] | select(.classifier==$c and .packaging==$p)][0].externalLink // empty' <<<"$META")
[ -n "$URL" ] || { echo "no $CLASSIFIER $PACKAGING file on $GROUP/$ASSET/$VERSION" >&2; exit 1; }

OUT="${OUT:-${TMPDIR:-/tmp}/exchange-assets/$ASSET/$VERSION}"
FILE="$OUT/$CLASSIFIER.$PACKAGING"
mkdir -p "$OUT"
curl -fsS -m 60 "$URL" -o "$FILE"
if [ "$IS_LLM_JSON" = 1 ]; then
  jq -e '.models | type == "array"' "$FILE" >/dev/null || { echo "downloaded file has no models[]" >&2; exit 1; }
fi

if [ "$MODELS" = 1 ]; then
  jq -r '.models[] | select(type=="object") | [.id, (.label // ""), (.limits.maxInputTokens // "")] | @tsv' "$FILE" >&2
fi
if [ "$DEP" = 1 ]; then
  jq -n --arg g "$GROUP" --arg a "$ASSET" --arg v "$VERSION" --arg c "$CLASSIFIER" --arg p "$DEP_PACKAGING" \
    '{groupId:$g, assetId:$a, version:$v, classifier:$c, packaging:$p}' >&2
fi
echo "$FILE"
