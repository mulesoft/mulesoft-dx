#!/usr/bin/env bash
#
# Copyright (c) 2026, Salesforce, Inc.
# All rights reserved.
# For full license text, see the LICENSE.txt file
#
# Part of the build-run-versionless-app skill. This is the canonical copy — setup.sh
# invokes it to pull the per-host runtime-tools ZIP from Nexus.
#
# Resolve one published versionless-runtime-tools classifier ZIP from the PUBLIC Mule Nexus
# (repository-master.mulesoft.org, repo "public") and unpack it. mule-versionless CI
# (scripts/pipeline/sfci/package-runtime-tools*.sh) cross-publishes, under ONE GAV and for
# every classifier, the build-time tools (mule-ast, descriptor-gen), the mule-server runtime,
# and the runtime connector libraries (packed GAV-nested under connectors/). This script is
# the read side of that publish.
#
# The public release repo is served ANONYMOUSLY — no VPN, no credentials. NEXUS_USERNAME /
# NEXUS_PASSWORD are still honored (for an internal mirror or a private SNAPSHOT) but are not
# needed for a public release version.
#
# Usage:
#   resolve-runtime-tools.sh --version <gav-version> --out-dir <dir> [--classifier <c>]
#
#   --version <v>      The versionless-runtime-tools GAV version to resolve (required).
#                      A release (e.g. 0.1.1) resolves to a deterministic asset path; a
#                      -SNAPSHOT reads the per-classifier snapshotVersion from maven-metadata.
#   --out-dir <dir>    Unpack the ZIP here. Created if absent; its prior contents are
#                      removed first (required).
#   --classifier <c>   Classifier to fetch (default: this host's). One of
#                      linux-amd64 linux-arm64 darwin-amd64 darwin-arm64 windows-amd64.
#                      NOTE the arch token is amd64, not x86_64 — see classifier_for_host.
#
# Env:
#   RUNTIME_TOOLS_ZIP        Use this local ZIP instead of Nexus (offline / local build).
#   VERSIONLESS_NEXUS_URL    Override the repo base URL (default the public Mule Nexus).
#   NEXUS_SNAPSHOTS_URL      Legacy alias for VERSIONLESS_NEXUS_URL (internal SNAPSHOT repo).
#   NEXUS_USERNAME/PASSWORD  Credentials for a private mirror (or a ~/.netrc entry). Not
#                            needed for the public release repo.
#
# On success prints one provenance line to stdout:  <classifier> <resolved-value> <sha256>
# ( <resolved-value> is "local" when RUNTIME_TOOLS_ZIP is used.) Diagnostics go to stderr.
# Exit: 0 unpacked, 1 resolve/download/verify failed, 2 usage.
set -euo pipefail

GROUP_PATH="org/mule/tools/versionless"
ARTIFACT="versionless-runtime-tools"
BASE="${VERSIONLESS_NEXUS_URL:-${NEXUS_SNAPSHOTS_URL:-https://repository-master.mulesoft.org/nexus/repository/public}}"

die()  { echo "ERROR: $*" >&2; exit 1; }
usage() { echo "usage: $0 --version <gav-version> --out-dir <dir> [--classifier <c>]" >&2; exit 2; }
sha256() { if command -v sha256sum >/dev/null; then sha256sum "$1"; else shasum -a 256 "$1"; fi | cut -d' ' -f1; }

# The published classifier for this host. uname's os/arch tokens are normalized to the
# arch spelling the ZIPs actually use (amd64, NOT x86_64 — that is the committed bin/ dir
# spelling, translated by the caller). Windows is a published classifier but ships no
# mule-server (the cross lane defers it), so a Windows host can build but not deploy/run.
classifier_for_host() {
  local os arch
  os="$(uname -s | tr '[:upper:]' '[:lower:]')"
  case "$os" in
    darwin) os=darwin ;;
    linux)  os=linux ;;
    mingw*|msys*|cygwin*|windows*) os=windows ;;
    *) die "unsupported OS for runtime-tools classifier: $(uname -s)" ;;
  esac
  arch="$(uname -m)"
  case "$arch" in
    arm64|aarch64) arch=arm64 ;;
    x86_64|amd64)  arch=amd64 ;;
    *) die "unsupported arch for runtime-tools classifier: $(uname -m)" ;;
  esac
  printf '%s-%s' "$os" "$arch"
}

VERSION="" OUT_DIR="" CLASSIFIER=""
while [ $# -gt 0 ]; do
  case "$1" in
    --version)    VERSION="${2:?--version needs a value}"; shift 2 ;;
    --out-dir)    OUT_DIR="${2:?--out-dir needs a path}"; shift 2 ;;
    --classifier) CLASSIFIER="${2:?--classifier needs a value}"; shift 2 ;;
    -h|--help)    usage ;;
    *)            echo "unknown argument: $1" >&2; usage ;;
  esac
done
[ -n "$VERSION" ] || usage
[ -n "$OUT_DIR" ] || usage
[ -n "$CLASSIFIER" ] || CLASSIFIER="$(classifier_for_host)"

command -v unzip >/dev/null 2>&1 || die "unzip not found on PATH."

# Clean + (re)create the unpack target so stale binaries from a prior run never linger.
rm -rf "$OUT_DIR"
mkdir -p "$OUT_DIR"
OUT_DIR="$(cd "$OUT_DIR" && pwd)"

unpack() { # unpack <zip> <resolved-value>
  unzip -oq "$1" -d "$OUT_DIR" || die "could not unpack $1"
  printf '%s %s %s\n' "$CLASSIFIER" "$2" "$(sha256 "$1")"
}

# ---- Local override: skip Nexus entirely (mirror of VERSIONLESS_VALIDATOR_JAR). -----------
if [ -n "${RUNTIME_TOOLS_ZIP:-}" ]; then
  [ -f "${RUNTIME_TOOLS_ZIP}" ] || die "RUNTIME_TOOLS_ZIP not found: ${RUNTIME_TOOLS_ZIP}"
  echo "==> using local ZIP ${RUNTIME_TOOLS_ZIP} (RUNTIME_TOOLS_ZIP; Nexus skipped)" >&2
  unpack "${RUNTIME_TOOLS_ZIP}" local
  exit 0
fi

# The Nexus path needs curl (download). The RUNTIME_TOOLS_ZIP override above returns before
# here, so an offline local-ZIP run needs neither curl nor python3 — only unzip.
command -v curl >/dev/null 2>&1 || die "curl not found on PATH (needed to fetch from Nexus; or set RUNTIME_TOOLS_ZIP to a local ZIP)."

dir="$BASE/$GROUP_PATH/$ARTIFACT/$VERSION"
cache="${XDG_CACHE_HOME:-$HOME/.cache}/mule-versionless/runtime-tools"
mkdir -p "$cache"

# Credentials go through a curl config file so they never show in the process list. The
# public release repo needs none; this is populated only when NEXUS_USERNAME is set.
cfg="$(mktemp)"; meta="$(mktemp)"; part=""
trap 'rm -f "$cfg" "$meta" "$part"' EXIT
: > "$cfg"; chmod 600 "$cfg"
if [ -n "${NEXUS_USERNAME:-}" ]; then
  cred="$NEXUS_USERNAME:${NEXUS_PASSWORD:-}"
  cred="${cred//\\/\\\\}"                         # curl config treats \ and " as special
  printf 'user = "%s"\n' "${cred//\"/\\\"}" > "$cfg"
fi
get() { curl -fsSL --config "$cfg" --netrc-optional --connect-timeout 10 --retry 2 "$@"; }

# Resolve the concrete artifact version. A release version (no -SNAPSHOT) is immutable and its
# asset filename is deterministic — no maven-metadata round-trip. A -SNAPSHOT must read the
# per-(classifier,zip) snapshotVersion from maven-metadata: the host lane and the cross lane
# publish seconds apart within one build, so classifiers can carry different snapshot values
# under the same GAV-version (e.g. linux-amd64 -1 while the rest are -2).
case "$VERSION" in
  *-SNAPSHOT)
    command -v python3 >/dev/null 2>&1 || die "python3 not found on PATH (needed to parse snapshot maven-metadata; or set RUNTIME_TOOLS_ZIP to a local ZIP)."
    if ! get --max-time 30 -o "$meta" "$dir/maven-metadata.xml"; then
      die "could not read $dir/maven-metadata.xml. On 401 set NEXUS_USERNAME/NEXUS_PASSWORD (or a ~/.netrc entry) and check the VPN; or set RUNTIME_TOOLS_ZIP to a local ZIP."
    fi
    value="$(python3 -I - "$meta" "$CLASSIFIER" <<'PY'
import sys, xml.etree.ElementTree as ET
meta, classifier = sys.argv[1], sys.argv[2]
for sv in ET.parse(meta).getroot().iter("snapshotVersion"):
    if sv.findtext("classifier") == classifier and sv.findtext("extension") == "zip":
        print(sv.findtext("value") or "")
        break
PY
)"
    [ -n "$value" ] || die "classifier '$CLASSIFIER' has no zip snapshot in $dir/maven-metadata.xml. Published classifiers: $(sed -n 's:.*<classifier>\(.*\)</classifier>.*:\1:p' "$meta" | sort -u | tr '\n' ' ')"
    ;;
  *)
    value="$VERSION"
    ;;
esac

zip="$cache/$ARTIFACT-$value-$CLASSIFIER.zip"
side="$cache/$ARTIFACT-$value-$CLASSIFIER.zip.sha256"

# Cache hit: the resolved value is immutable per publish, so the name pins the bytes. Still
# re-verify the cached ZIP against the cached sidecar (cheap, no network) to survive a
# truncated/corrupted prior download.
if [ -f "$zip" ] && [ -f "$side" ] && [ "$(sha256 "$zip")" = "$(tr -d '[:space:]' < "$side")" ]; then
  echo "==> cache hit: $zip" >&2
  unpack "$zip" "$value"
  exit 0
fi

url="$dir/$ARTIFACT-$value-$CLASSIFIER.zip"
part="$zip.part.$$"
echo "==> downloading $url" >&2
if ! get --max-time 300 -o "$part" "$url" || ! remote_sha="$(get --max-time 30 "$url.sha256" | tr -d '[:space:]')"; then
  die "could not download $url (or its .sha256). For a public release check the version/classifier exist at $dir/"
fi
[ -n "$remote_sha" ] || die "empty .sha256 for $url"
local_sha="$(sha256 "$part")"
[ "$local_sha" = "$remote_sha" ] || die "$url does not match its .sha256 (got $local_sha, want $remote_sha)"
printf '%s\n' "$remote_sha" > "$side"
mv -f "$part" "$zip"; part=""

unpack "$zip" "$value"
