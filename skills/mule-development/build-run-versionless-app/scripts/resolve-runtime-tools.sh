#!/usr/bin/env bash
#
# Copyright (c) 2026, Salesforce, Inc.
# All rights reserved.
# For full license text, see the LICENSE.txt file
#
# Part of the build-run-versionless-app skill. This is the canonical copy — setup.sh
# invokes it to pull the per-host runtime-tools ZIP from Nexus.
#
# Resolve one published versionless-runtime-tools classifier ZIP from the internal
# Nexus and unpack it. mule-versionless CI (scripts/pipeline/sfci/package-runtime-tools*.sh)
# cross-publishes the build-time tools (mule-ast, descriptor-gen) for every classifier
# under ONE GAV; the host lane (linux-amd64) additionally bundles mule-server + the
# runtime connector libraries. This script is the read side of that publish: it mirrors
# the validate-versionless-switch skill's validate.sh fetch_jar (curl --config creds,
# XDG cache, sha256 verify, local-jar override) adapted for a per-classifier ZIP.
#
# Usage:
#   resolve-runtime-tools.sh --out-dir <dir> [--version <v>] [--internal-version <v>] [--classifier <c>]
#
# Lookup order: PUBLIC MuleSoft Nexus (releases) FIRST, then the internal Nexus snapshots.
#   1. public releases: --version <x.y.z> if given, else the newest <release> in the public
#      maven-metadata. Anonymous. Skipped when --version is a -SNAPSHOT (public serves none).
#   2. internal snapshots (VPN + NEXUS_* creds): --version when it is a -SNAPSHOT, else
#      --internal-version (CI stamps snapshots per branch+build; there is no "latest", so it is named).
#
#   --version <v>      A released x.y.z (public) or a -SNAPSHOT (internal only). Optional.
#   --internal-version <v>  Snapshot used when the public lookup finds nothing, e.g.
#                      0.0.6-<branch-slug>-SNAPSHOT. Required unless --version is a snapshot.
#   --out-dir <dir>    Unpack the ZIP here. Created if absent; its prior contents are
#                      removed first (required).
#   --classifier <c>   Nexus classifier to fetch (default: this host's). One of
#                      linux-amd64 linux-arm64 darwin-amd64 darwin-arm64 windows-amd64.
#                      NOTE the arch token is amd64, not x86_64 — see classifier_for_host.
#
# Env:
#   RUNTIME_TOOLS_ZIP        Use this local ZIP instead of Nexus (offline / local build).
#   NEXUS_USERNAME/PASSWORD  Credentials (or a ~/.netrc entry). 401 without them.
#   NEXUS_SNAPSHOTS_URL      Override the internal snapshots repo base URL.
#   NEXUS_PUBLIC_URL         Override the public releases repo base URL.
#
# On success prints one provenance line to stdout:  <classifier> <resolved-value> <sha256>
# ( <resolved-value> is "local" when RUNTIME_TOOLS_ZIP is used.) Diagnostics go to stderr.
# Exit: 0 unpacked, 1 resolve/download/verify failed, 2 usage.
set -euo pipefail

GROUP_PATH="org/mule/tools/versionless"
ARTIFACT="versionless-runtime-tools"
BASE="${NEXUS_SNAPSHOTS_URL:-https://nexus-proxy.repo.local.sfdc.net/nexus/content/repositories/snapshots}"
PUBLIC_BASE="${NEXUS_PUBLIC_URL:-https://repository.mulesoft.org/nexus/content/repositories/releases}"

die()  { echo "ERROR: $*" >&2; exit 1; }
usage() { echo "usage: $0 --out-dir <dir> [--version <v>] [--internal-version <v>] [--classifier <c>]" >&2; exit 2; }
sha256() { if command -v sha256sum >/dev/null; then sha256sum "$1"; else shasum -a 256 "$1"; fi | cut -d' ' -f1; }

# The published classifier for this host. uname's os/arch tokens are normalized to the
# arch spelling the ZIPs actually use (amd64, NOT x86_64 — that is the committed bin/ dir
# spelling, translated by the caller). Windows is intentionally NOT a published classifier:
# the cross lane excludes windows-amd64 (the MinGW/dlltool cross-link never worked in the
# no-egress build env), so a Windows host has nothing to resolve and fails fast here rather
# than requesting a classifier that will never exist in Nexus.
classifier_for_host() {
  local os arch
  os="$(uname -s | tr '[:upper:]' '[:lower:]')"
  case "$os" in
    darwin) os=darwin ;;
    linux)  os=linux ;;
    mingw*|msys*|cygwin*|windows*) die "windows is not a published runtime-tools classifier (the cross lane excludes windows-amd64)." ;;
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

VERSION="" INTERNAL_VERSION="" OUT_DIR="" CLASSIFIER=""
while [ $# -gt 0 ]; do
  case "$1" in
    --version)    VERSION="${2:?--version needs a value}"; shift 2 ;;
    --internal-version) INTERNAL_VERSION="${2:?--internal-version needs a value}"; shift 2 ;;
    --out-dir)    OUT_DIR="${2:?--out-dir needs a path}"; shift 2 ;;
    --classifier) CLASSIFIER="${2:?--classifier needs a value}"; shift 2 ;;
    -h|--help)    usage ;;
    *)            echo "unknown argument: $1" >&2; usage ;;
  esac
done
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

# The Nexus path needs curl (download) and python3 (parse maven-metadata). The RUNTIME_TOOLS_ZIP
# override above returns before here, so an offline local-ZIP run needs neither — only unzip.
command -v curl    >/dev/null 2>&1 || die "curl not found on PATH (needed to fetch from Nexus; or set RUNTIME_TOOLS_ZIP to a local ZIP)."
command -v python3 >/dev/null 2>&1 || die "python3 not found on PATH (needed to parse maven-metadata; or set RUNTIME_TOOLS_ZIP to a local ZIP)."

cache="${XDG_CACHE_HOME:-$HOME/.cache}/mule-versionless/runtime-tools"
mkdir -p "$cache"

# Credentials go through a curl config file so they never show in the process list.
cfg="$(mktemp)"; meta="$(mktemp)"; part=""
trap 'rm -f "$cfg" "$meta" "$part"' EXIT
: > "$cfg"; chmod 600 "$cfg"
if [ -n "${NEXUS_USERNAME:-}" ]; then
  cred="$NEXUS_USERNAME:${NEXUS_PASSWORD:-}"
  cred="${cred//\\/\\\\}"                         # curl config treats \ and " as special
  printf 'user = "%s"\n' "${cred//\"/\\\"}" > "$cfg"
fi
get() { curl -fsSL --config "$cfg" --netrc-optional --connect-timeout 10 --retry 2 "$@"; }

# ---- 1. Public MuleSoft Nexus (releases): tried first, anonymous. ------------------------
pget() { curl -fsSL --connect-timeout 10 --retry 2 "$@"; }   # no creds: NEXUS_* never goes to the public repo
try_public() {
  case "$VERSION" in *-SNAPSHOT) return 1 ;; esac            # public serves no snapshots
  local pdir="$PUBLIC_BASE/$GROUP_PATH/$ARTIFACT" ver="$VERSION" pmeta pzip want got
  if [ -z "$ver" ]; then
    pmeta="$(mktemp)"
    if ! pget --max-time 30 -o "$pmeta" "$pdir/maven-metadata.xml" 2>/dev/null; then rm -f "$pmeta"; return 1; fi
    ver="$(python3 -I -c 'import sys,xml.etree.ElementTree as E; print(E.parse(sys.argv[1]).getroot().findtext("versioning/release") or "")' "$pmeta" 2>/dev/null || true)"
    rm -f "$pmeta"
    [ -n "$ver" ] || return 1
  fi
  pzip="$cache/$ARTIFACT-$ver-$CLASSIFIER.zip"
  part="$pzip.part.$$"
  if ! pget --max-time 300 -o "$part" "$pdir/$ver/$ARTIFACT-$ver-$CLASSIFIER.zip" 2>/dev/null; then part=""; return 1; fi
  want="$(pget --max-time 30 "$pdir/$ver/$ARTIFACT-$ver-$CLASSIFIER.zip.sha1" 2>/dev/null | tr -d '[:space:]' | cut -c1-40 || true)"
  got="$(shasum -a 1 "$part" | cut -d' ' -f1)"
  if [ -z "$want" ] || [ "$got" != "$want" ]; then
    echo "WARNING: public $ARTIFACT $ver failed its .sha1 check (got $got, want ${want:-none}); not using it." >&2
    rm -f "$part"; part=""; return 1
  fi
  mv -f "$part" "$pzip"; part=""
  echo "==> resolved $ARTIFACT $ver ($CLASSIFIER) from public Nexus" >&2
  unpack "$pzip" "public:$ver"
}
if try_public; then exit 0; fi
echo "==> $ARTIFACT not found on public Nexus${VERSION:+ for $VERSION}; trying the internal Nexus snapshots" >&2

# ---- 2. Internal Nexus snapshots (VPN + credentials). -------------------------------------
case "$VERSION" in *-SNAPSHOT) ;; *) VERSION="$INTERNAL_VERSION" ;; esac
[ -n "$VERSION" ] || die "no public release of $ARTIFACT and no snapshot named. Pass --internal-version <snapshot> (setup.sh: RUNTIME_TOOLS_INTERNAL_VERSION), or set RUNTIME_TOOLS_ZIP."
dir="$BASE/$GROUP_PATH/$ARTIFACT/$VERSION"

# Resolve the per-(classifier, zip) snapshotVersion value. This MUST be read per classifier,
# not reconstructed from the metadata's top-level <timestamp>/<buildNumber>: the host lane and
# the cross lane publish seconds apart within one build, so classifiers can carry different
# snapshot values under the same GAV-version (e.g. linux-amd64 -1 while the rest are -2).
if ! get --max-time 30 -o "$meta" "$dir/maven-metadata.xml"; then
  die "could not read $dir/maven-metadata.xml. On 401, set NEXUS_USERNAME and NEXUS_PASSWORD (or a ~/.netrc entry); otherwise check the VPN. Or set RUNTIME_TOOLS_ZIP to a local ZIP."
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
  die "could not download $url (or its .sha256)"
fi
[ -n "$remote_sha" ] || die "empty .sha256 for $url"
local_sha="$(sha256 "$part")"
[ "$local_sha" = "$remote_sha" ] || die "$url does not match its .sha256 (got $local_sha, want $remote_sha)"
printf '%s\n' "$remote_sha" > "$side"
mv -f "$part" "$zip"; part=""

unpack "$zip" "$value"
