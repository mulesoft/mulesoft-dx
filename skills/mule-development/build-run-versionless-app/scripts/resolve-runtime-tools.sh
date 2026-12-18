#!/usr/bin/env bash
#
# Copyright (c) 2026, Salesforce, Inc.
# All rights reserved.
# For full license text, see the LICENSE.txt file
#
# Part of the build-run-versionless-app skill. This is the canonical copy — setup.sh
# invokes it to pull the per-host runtime-tools ZIP from the PUBLIC MuleSoft Nexus.
#
# Resolve one published versionless-runtime-tools classifier ZIP from the public MuleSoft
# Nexus (releases) and unpack it. mule-versionless CI (scripts/pipeline/sfci/package-runtime-tools*.sh)
# cross-publishes the build-time tools (mule-ast, descriptor-gen) for every classifier
# under ONE GAV; the host lane (linux-amd64) additionally bundles mule-server + the runtime
# connector libraries. This script is the read side of that publish: anonymous curl, XDG
# cache, sha1 verify, local-ZIP override. No credentials are used — everything is read
# anonymously from the public repo; an unreleased/pre-release build uses RUNTIME_TOOLS_ZIP.
#
# Usage:
#   resolve-runtime-tools.sh --out-dir <dir> [--version <v>] [--classifier <c>]
#
#   --version <v>      A released x.y.z to pin. Optional; default is the newest <release>
#                      in the public maven-metadata.
#   --out-dir <dir>    Unpack the ZIP here. Created if absent; its prior contents are
#                      removed first (required).
#   --classifier <c>   Nexus classifier to fetch (default: this host's). One of
#                      linux-amd64 linux-arm64 darwin-amd64 darwin-arm64.
#                      NOTE the arch token is amd64, not x86_64 — see classifier_for_host.
#
# Env:
#   RUNTIME_TOOLS_ZIP  Use this local ZIP instead of Nexus (offline / pre-release dev build).
#   NEXUS_PUBLIC_URL   Override the public releases repo base URL.
#
# On success prints one provenance line to stdout:  <classifier> <resolved-value> <sha256>
# ( <resolved-value> is "local" when RUNTIME_TOOLS_ZIP is used, else "public:<version>".)
# Diagnostics go to stderr.
# Exit: 0 unpacked, 1 resolve/download/verify failed, 2 usage.
set -euo pipefail

GROUP_PATH="org/mule/tools/versionless"
ARTIFACT="versionless-runtime-tools"
PUBLIC_BASE="${NEXUS_PUBLIC_URL:-https://repository.mulesoft.org/nexus/content/repositories/releases}"

die()  { echo "ERROR: $*" >&2; exit 1; }
usage() { echo "usage: $0 --out-dir <dir> [--version <v>] [--classifier <c>]" >&2; exit 2; }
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

# ---- Local override: skip Nexus entirely (offline / pre-release dev build). ----------------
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

part=""
trap 'rm -f "$part"' EXIT

# ---- Public MuleSoft Nexus (releases): resolved anonymously. -------------------------------
pget() { curl -fsSL --connect-timeout 10 --retry 2 "$@"; }   # anonymous: no credentials are ever sent
pdir="$PUBLIC_BASE/$GROUP_PATH/$ARTIFACT"
ver="$VERSION"
if [ -z "$ver" ]; then
  pmeta="$(mktemp)"
  if ! pget --max-time 30 -o "$pmeta" "$pdir/maven-metadata.xml"; then
    rm -f "$pmeta"
    die "could not read $pdir/maven-metadata.xml from the public Nexus. Pass --version <x.y.z>, or set RUNTIME_TOOLS_ZIP to a local ZIP."
  fi
  ver="$(python3 -I -c 'import sys,xml.etree.ElementTree as E; print(E.parse(sys.argv[1]).getroot().findtext("versioning/release") or "")' "$pmeta" 2>/dev/null || true)"
  rm -f "$pmeta"
  [ -n "$ver" ] || die "no <release> in $pdir/maven-metadata.xml. Pass --version <x.y.z>, or set RUNTIME_TOOLS_ZIP."
fi

pzip="$cache/$ARTIFACT-$ver-$CLASSIFIER.zip"
part="$pzip.part.$$"
if ! pget --max-time 300 -o "$part" "$pdir/$ver/$ARTIFACT-$ver-$CLASSIFIER.zip"; then
  part=""
  die "could not download $ARTIFACT $ver ($CLASSIFIER) from the public Nexus. Check the version/classifier, or set RUNTIME_TOOLS_ZIP."
fi
want="$(pget --max-time 30 "$pdir/$ver/$ARTIFACT-$ver-$CLASSIFIER.zip.sha1" 2>/dev/null | tr -d '[:space:]' | cut -c1-40 || true)"
got="$(shasum -a 1 "$part" | cut -d' ' -f1)"
if [ -z "$want" ] || [ "$got" != "$want" ]; then
  rm -f "$part"; part=""
  die "public $ARTIFACT $ver failed its .sha1 check (got $got, want ${want:-none})."
fi
mv -f "$part" "$pzip"; part=""
echo "==> resolved $ARTIFACT $ver ($CLASSIFIER) from public Nexus" >&2
unpack "$pzip" "public:$ver"
