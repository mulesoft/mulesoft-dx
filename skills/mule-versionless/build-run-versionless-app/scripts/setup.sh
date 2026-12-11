#!/usr/bin/env bash
#
# Copyright (c) 2026, Salesforce, Inc.
# All rights reserved.
# For full license text, see the LICENSE.txt file
#
# Part of build-run-versionless-app skill.
#
# Prepare the versionless BUILD toolchain with NO checked-in binaries. Two steps:
#   1. Install the bundled mule-maven-plugin snapshot into ~/.m2. This is the ONLY
#      vendored artifact the skill ships: the plugin's versionless build path lives on
#      an unreleased 4.11.0-SNAPSHOT that no remote repo serves yet (it rides the open
#      switch-validation-on-build PR). It can be checked in until that PR merges+releases.
#   2. Pull the versionless-runtime-tools (descriptor-gen + mule-ast) for THIS host's
#      classifier from the internal Nexus and cache them under XDG_CACHE_HOME.
#
# NOT fetched here — the mule-maven-plugin resolves both by GAV from Nexus during
# `mvn package` (see build.sh): the switch VALIDATOR jar and the CONNECTOR bundles.
#
# "until the build" scope: the darwin/arm64 (and the other cross) runtime-tools ZIPs carry
# only descriptor-gen + mule-ast — enough to BUILD. mule-server + the runtime connector
# libraries ship only in the linux-amd64 host-lane ZIP, so deploy/run (deploy-run.sh) is a
# linux-amd64 concern and is out of scope on a darwin host.
#
# Nexus prerequisites (build.sh needs them too): on the Salesforce VPN, with
#   NEXUS_USERNAME / NEXUS_PASSWORD exported (or a ~/.netrc entry for nexus-proxy...).
# Offline: set RUNTIME_TOOLS_ZIP to a locally built runtime-tools ZIP to skip Nexus.
set -euo pipefail

SKILL_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
M2_REPO="${HOME}/.m2/repository"
PLUGIN_SRC="${SKILL_DIR}/m2-plugin/org/mule/tools/maven"
PLUGIN_DST="${M2_REPO}/org/mule/tools/maven"

# ---- 1. mule-maven-plugin (the one allowed vendored artifact) -----------------------------
echo "==> Installing mule-maven-plugin 4.11.0-SNAPSHOT into ${PLUGIN_DST}"
for module in mule-artifact-tools mule-classloader-model mule-deployer mule-packager mule-maven-plugin; do
  src="${PLUGIN_SRC}/${module}/4.11.0-SNAPSHOT"
  dst="${PLUGIN_DST}/${module}/4.11.0-SNAPSHOT"
  if [ ! -d "${src}" ]; then
    echo "ERROR: bundled artifact missing: ${src}" >&2
    exit 1
  fi
  mkdir -p "${dst}"
  cp "${src}"/*.jar "${dst}/" 2>/dev/null || true   # mule-artifact-tools is pom-only
  cp "${src}"/*.pom "${dst}/"
  echo "    installed ${module}"
done

# ---- 2. runtime tools (descriptor-gen + mule-ast) from Nexus ------------------------------
# Snapshots are stamped per branch+build; there is no "latest", so a version is pinned here.
# Override RUNTIME_TOOLS_VERSION to point at the current published runtime-tools build
# (browse the GAV dir at
#  $NEXUS_SNAPSHOTS_URL/org/mule/tools/versionless/versionless-runtime-tools/ to find it).
RUNTIME_TOOLS_VERSION="${RUNTIME_TOOLS_VERSION:-0.0.9-pvt-tzeree-internal-nexus-multiplatform-136cf0-SNAPSHOT}"
TOOLS_CACHE="${XDG_CACHE_HOME:-$HOME/.cache}/mule-versionless/build-run-tools"
RESOLVE="${SKILL_DIR}/scripts/resolve-runtime-tools.sh"

[ -x "${RESOLVE}" ] || { echo "ERROR: ${RESOLVE} missing or not executable." >&2; exit 1; }

echo "==> Resolving versionless-runtime-tools ${RUNTIME_TOOLS_VERSION} from Nexus"
if [ -z "${RUNTIME_TOOLS_ZIP:-}" ] && [ -z "${NEXUS_USERNAME:-}" ] && [ ! -f "${HOME}/.netrc" ]; then
  echo "WARNING: NEXUS_USERNAME is unset and no ~/.netrc — the Nexus fetch will 401." >&2
  echo "         Export NEXUS_USERNAME/NEXUS_PASSWORD (VPN required), or set RUNTIME_TOOLS_ZIP" >&2
  echo "         to a local runtime-tools ZIP for an offline setup." >&2
fi
# resolve-runtime-tools.sh picks this host's classifier and unpacks into --out-dir, verifying
# sha256 and caching the ZIP. It honors RUNTIME_TOOLS_ZIP (local override) and NEXUS_* creds.
"${RESOLVE}" --version "${RUNTIME_TOOLS_VERSION}" --out-dir "${TOOLS_CACHE}"

# Locate the two build-time binaries anywhere in the unpacked tree and make them executable
# (a ZIP does not always preserve the exec bit).
DGEN="$(find "${TOOLS_CACHE}" -type f -name descriptor-gen 2>/dev/null | head -1 || true)"
MAST="$(find "${TOOLS_CACHE}" -type f -name mule-ast 2>/dev/null | head -1 || true)"
if [ -z "${DGEN}" ] || [ -z "${MAST}" ]; then
  echo "ERROR: the runtime-tools ZIP did not contain descriptor-gen and mule-ast." >&2
  echo "       Unpacked under ${TOOLS_CACHE}. Check the classifier/version." >&2
  exit 1
fi
chmod +x "${DGEN}" "${MAST}" 2>/dev/null || true

echo "==> Verifying the build binaries run on this host"
# The plugin at 8b62aa54 never shells out to 'descriptor-gen core' (the runtime binaries own
# the core model now), so the cheapest proof the binary is runnable on this OS/arch is --help.
if ! "${DGEN}" --help >/dev/null 2>&1; then
  echo "ERROR: '${DGEN}' failed to run on this host — likely an OS/arch mismatch." >&2
  exit 1
fi
if ! "${MAST}" --help >/dev/null 2>&1; then
  echo "ERROR: '${MAST}' failed to run on this host — likely an OS/arch mismatch." >&2
  exit 1
fi

echo "==> Checking toolchain"
command -v mvn  >/dev/null 2>&1 || { echo "ERROR: mvn not found on PATH (need Maven 3.8+)." >&2; exit 1; }
command -v java >/dev/null 2>&1 || { echo "ERROR: java not found on PATH (need JDK 17)." >&2; exit 1; }

echo ""
echo "Setup complete."
echo "  plugin:         ~/.m2 (bundled 4.11.0-SNAPSHOT)"
echo "  descriptor-gen: ${DGEN}"
echo "  mule-ast:       ${MAST}"
echo "Next: scripts/build.sh <project-dir>"
