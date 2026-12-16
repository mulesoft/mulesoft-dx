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
#   2. Pull the versionless-runtime-tools ZIP for THIS host's classifier from the public
#      Mule Nexus and cache it under XDG_CACHE_HOME.
#
# NOT fetched here — the mule-maven-plugin resolves both by GAV from Nexus during
# `mvn package` (see build.sh): the switch VALIDATOR jar and the CONNECTOR bundles.
#
# The runtime-tools ZIP is self-contained per classifier: every classifier (incl. darwin and
# the other cross targets) carries mule-ast + descriptor-gen (BUILD), mule-server (RUN), and
# the runtime connector libraries (packed GAV-nested under connectors/). So both build.sh and
# deploy-run.sh work on this host from the one pulled ZIP.
#
# Nexus: the artifacts live on the PUBLIC Mule Nexus and are served anonymously — no VPN, no
# credentials. Offline: set RUNTIME_TOOLS_ZIP to a locally built runtime-tools ZIP to skip Nexus.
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

# ---- 2. runtime tools (mule-ast + descriptor-gen + mule-server + connectors) from Nexus ----
# Pinned to the published release. Override RUNTIME_TOOLS_VERSION to pull a different build
# (browse https://repository-master.mulesoft.org/nexus/repository/public/org/mule/tools/versionless/versionless-runtime-tools/).
RUNTIME_TOOLS_VERSION="${RUNTIME_TOOLS_VERSION:-0.1.1}"
TOOLS_CACHE="${XDG_CACHE_HOME:-$HOME/.cache}/mule-versionless/build-run-tools"
RESOLVE="${SKILL_DIR}/scripts/resolve-runtime-tools.sh"

[ -x "${RESOLVE}" ] || { echo "ERROR: ${RESOLVE} missing or not executable." >&2; exit 1; }

echo "==> Resolving versionless-runtime-tools ${RUNTIME_TOOLS_VERSION} from the public Mule Nexus"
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

# The same ZIP carries the RUN half (mule-server + the GAV-nested connector dylibs) on every
# classifier except windows, which defers mule-server. deploy-run.sh re-locates these from the
# cache; report them here only so the user knows run-time deploy is wired from the one pull.
SERVER="$(find "${TOOLS_CACHE}" -type f -name mule-server 2>/dev/null | head -1 || true)"
CONNDIR="$(find "${TOOLS_CACHE}" -type d -name connectors 2>/dev/null | head -1 || true)"
[ -n "${SERVER}" ] && chmod +x "${SERVER}" 2>/dev/null || true

echo ""
echo "Setup complete."
echo "  plugin:         ~/.m2 (bundled 4.11.0-SNAPSHOT)"
echo "  descriptor-gen: ${DGEN}"
echo "  mule-ast:       ${MAST}"
if [ -n "${SERVER}" ]; then
  echo "  mule-server:    ${SERVER}"
  echo "  connectors:     ${CONNDIR:-<none in ZIP>}"
  echo "Next: scripts/build.sh <project-dir>   then   scripts/deploy-run.sh <built-jar>"
else
  echo "  mule-server:    <not in this classifier's ZIP — build only, no local deploy>"
  echo "Next: scripts/build.sh <project-dir>"
fi
