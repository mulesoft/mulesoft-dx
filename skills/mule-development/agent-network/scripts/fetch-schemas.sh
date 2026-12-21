#!/usr/bin/env bash
# Fetch the published agent-fabric-schema jar (JSON schemas + model-router examples)
# into a local cache and print the cache directory on stdout.
#
#   fetch-schemas.sh [--version <v>] [--force]
#
# Without --version it resolves the latest release from maven-metadata.xml.
# If the network is unavailable it falls back to the newest cached version and
# says so on stderr. Everything except the final path goes to stderr.
set -euo pipefail

BASE="${AGENT_FABRIC_SCHEMA_REPO:-https://repository-master.mulesoft.org/nexus/content/repositories/releases/com/mulesoft/agents/agent-fabric-schema}"
CACHE_ROOT="${MODEL_ROUTER_SCHEMA_CACHE:-${XDG_CACHE_HOME:-$HOME/.cache}/model-router-schemas}"
version=""; force=0
while [ $# -gt 0 ]; do
  case "$1" in
    --version) version="${2:?--version needs a value}"; shift 2 ;;
    --force) force=1; shift ;;
    -h|--help) sed -n '2,10p' "$0"; exit 0 ;;
    *) echo "unknown argument: $1" >&2; exit 2 ;;
  esac
done

mkdir -p "$CACHE_ROOT"
latest_cached() { ls -1 "$CACHE_ROOT" 2>/dev/null | sort -V | tail -1; }

if [ -z "$version" ]; then
  if meta=$(curl -fsS -m 30 "$BASE/maven-metadata.xml" 2>/dev/null); then
    version=$(printf '%s' "$meta" | sed -n 's|.*<release>\(.*\)</release>.*|\1|p' | head -1)
  fi
  if [ -z "$version" ]; then
    version=$(latest_cached)
    [ -n "$version" ] || { echo "offline and nothing cached: cannot fetch schemas" >&2; exit 1; }
    echo "WARNING: could not reach the repository; using cached version $version (may be stale)" >&2
  fi
fi

dir="$CACHE_ROOT/$version"
if [ "$force" = 1 ] || [ ! -f "$dir/.complete" ]; then
  tmp=$(mktemp -d); trap 'rm -rf "$tmp"' EXIT
  echo "downloading agent-fabric-schema $version ..." >&2
  curl -fsS -m 120 -o "$tmp/schema.jar" "$BASE/$version/agent-fabric-schema-$version.jar"
  rm -rf "$dir"; mkdir -p "$dir"
  unzip -q -o "$tmp/schema.jar" -d "$tmp/x"
  # Source schemas (with $ref between files) + the self-contained bundled ones.
  cp "$tmp"/x/*.json "$dir"/ 2>/dev/null || true
  [ -d "$tmp/x/agent-fabric/bundled" ] && cp -R "$tmp/x/agent-fabric/bundled" "$dir/bundled"
  [ -f "$tmp/x/agent-fabric/index.json" ] && cp "$tmp/x/agent-fabric/index.json" "$dir/index.json"
  mkdir -p "$dir/examples"
  cp "$tmp"/x/agent-fabric/examples/agent_network_v2/model-router-*.yaml "$dir/examples"/ 2>/dev/null || true
  [ -f "$dir/model_routers.json" ] || { echo "model_routers.json missing from jar $version" >&2; rm -rf "$dir"; exit 1; }
  touch "$dir/.complete"
fi

echo "$dir"
