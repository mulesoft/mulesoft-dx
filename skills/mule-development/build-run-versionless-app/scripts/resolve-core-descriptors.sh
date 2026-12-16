#!/usr/bin/env bash
#
# Copyright (c) 2026, Salesforce, Inc.
# All rights reserved.
# For full license text, see the LICENSE.txt file
#
# Part of build-run-versionless-app skill.
#
# Resolve org.mule.tools.versionless:versionless-core-descriptors (a zip) from PUBLIC MuleSoft Nexus,
# verify its sha256 against the published .zip.sha256, cache it, and unpack it once per version.
# The zip holds the built-in Mule descriptors (core `mule`, `ee`, and the runtime-provided modules:
# extension-model.json + dsl.json + schema.xsd each), the runtime's supported elements, top-level
# types, runtime-provided list, runtime flags and DataWeave capabilities. It replaces generating the
# core model with `descriptor-gen core` (that subcommand is gone from runtime-tools 0.1.1).
# Connector descriptors are NOT here: they come from each connector's bundle on Anypoint Exchange.
#
# Usage: resolve-core-descriptors.sh [--version <x.y.z>]
#   --version  release to use (default: CORE_DESCRIPTORS_VERSION, else the newest <release> in the
#              public maven-metadata).
#
# Env overrides:
#   CORE_DESCRIPTORS_VERSION  same as --version.
#   CORE_DESCRIPTORS_ZIP      a local core-descriptors zip to use instead of Nexus (not verified).
#   NEXUS_PUBLIC_URL          public releases repo base URL.
#
# On success prints the unpacked directory (it contains capabilities/) as the only stdout line.
set -euo pipefail

GROUP_PATH="org/mule/tools/versionless"
ARTIFACT="versionless-core-descriptors"
PUBLIC_BASE="${NEXUS_PUBLIC_URL:-https://repository.mulesoft.org/nexus/content/repositories/releases}"
CACHE="${XDG_CACHE_HOME:-$HOME/.cache}/mule-versionless/core-descriptors"
VERSION="${CORE_DESCRIPTORS_VERSION:-}"

die() { echo "ERROR: $*" >&2; exit 1; }
sha256() { if command -v sha256sum >/dev/null; then sha256sum "$1"; else shasum -a 256 "$1"; fi | cut -d' ' -f1; }

while [ $# -gt 0 ]; do
  case "$1" in
    --version) VERSION="${2:-}"; shift 2 ;;
    *) echo "usage: $0 [--version <x.y.z>]" >&2; exit 2 ;;
  esac
done

command -v unzip >/dev/null 2>&1 || die "unzip not found on PATH."
mkdir -p "${CACHE}"

# Unpack into <cache>/<label>/ through a temp dir, so a half-unpacked tree is never left behind.
unpack() { # unpack <zip> <label>
  local dest="${CACHE}/$2" tmp
  if [ ! -f "${dest}/capabilities/extensions/mule/extension-model.json" ]; then
    tmp="$(mktemp -d "${CACHE}/.unpack.XXXXXX")"
    unzip -q -o "$1" -d "${tmp}" || { rm -rf "${tmp}"; die "could not unpack $1"; }
    [ -f "${tmp}/capabilities/extensions/mule/extension-model.json" ] \
      || { rm -rf "${tmp}"; die "$1 has no capabilities/extensions/mule/extension-model.json — not a core-descriptors zip?"; }
    rm -rf "${dest}"; mv "${tmp}" "${dest}"
  fi
  echo "${dest}"
}

if [ -n "${CORE_DESCRIPTORS_ZIP:-}" ]; then
  [ -f "${CORE_DESCRIPTORS_ZIP}" ] || die "CORE_DESCRIPTORS_ZIP not found: ${CORE_DESCRIPTORS_ZIP}"
  echo "    core-descriptors: local zip ${CORE_DESCRIPTORS_ZIP} (not verified)" >&2
  unpack "${CORE_DESCRIPTORS_ZIP}" "local-$(sha256 "${CORE_DESCRIPTORS_ZIP}" | cut -c1-12)"
  exit 0
fi

command -v curl >/dev/null 2>&1 || die "curl not found on PATH (or set CORE_DESCRIPTORS_ZIP to a local zip)."
pget() { curl -fsSL --connect-timeout 10 --retry 2 "$@"; }   # anonymous: public Nexus needs no credentials

dir="${PUBLIC_BASE}/${GROUP_PATH}/${ARTIFACT}"
if [ -z "${VERSION}" ]; then
  VERSION="$(pget --max-time 30 "${dir}/maven-metadata.xml" 2>/dev/null \
    | sed -n 's:.*<release>\(.*\)</release>.*:\1:p' | head -1 || true)"
  [ -n "${VERSION}" ] || die "could not read the newest ${ARTIFACT} release from ${dir}/maven-metadata.xml (set CORE_DESCRIPTORS_VERSION, or CORE_DESCRIPTORS_ZIP)."
fi

zip="${CACHE}/${ARTIFACT}-${VERSION}.zip"
side="${zip}.sha256"
url="${dir}/${VERSION}/${ARTIFACT}-${VERSION}.zip"

if ! { [ -f "${zip}" ] && [ -f "${side}" ] && [ "$(sha256 "${zip}")" = "$(tr -d '[:space:]' < "${side}")" ]; }; then
  part="${zip}.part"
  if ! pget --max-time 120 -o "${part}" "${url}" || ! want="$(pget --max-time 30 "${url}.sha256" | tr -d '[:space:]')"; then
    rm -f "${part}"; die "could not download ${url} (or its .sha256)"
  fi
  got="$(sha256 "${part}")"
  [ "${got}" = "${want}" ] || { rm -f "${part}"; die "sha256 mismatch for ${url}: got ${got}, expected ${want}"; }
  mv "${part}" "${zip}"; printf '%s\n' "${want}" > "${side}"
fi
echo "    core-descriptors: ${VERSION} ($(tr -d '[:space:]' < "${side}" | cut -c1-12)…) from ${dir}" >&2
unpack "${zip}" "${VERSION}"
