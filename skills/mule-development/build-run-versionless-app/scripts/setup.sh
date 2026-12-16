#!/usr/bin/env bash
#
# Copyright (c) 2026, Salesforce, Inc.
# All rights reserved.
# For full license text, see the LICENSE.txt file
#
# Part of build-run-versionless-app skill.
#
# Make mule-maven-plugin resolvable by Maven (public Nexus release, or a local build), then pull the
# build-time native tools (descriptor-gen, mule-ast) from public Nexus, falling back to the internal Nexus,
# and the versionless-core-descriptors zip from public Nexus. Idempotent.
# Connectors and the switch validator are NOT fetched here: build.sh lets the plugin resolve them
# (connectors from Anypoint Exchange, the validator from public Nexus).
#
# mule-maven-plugin is one artifact: its modules (mule-packager, which builds the versionless package,
# mule-classloader-model, mule-deployer, mule-artifact-tools) are released with it under the same version and
# arrive as its transitive dependencies. The switch validator is a separate artifact
# (org.mule.tools.versionless:versionless-validator) fetched by the validate-versionless-switch skill.
#
# Resolution for org.mule.tools.maven:mule-maven-plugin:${MULE_MAVEN_PLUGIN_VERSION}:
#   MULE_MAVEN_PLUGIN_LOCAL_DIR set  - `mvn install` that plugin checkout into ~/.m2
#   a release version (x.y.z)        - fetched from public MuleSoft Nexus (reused from ~/.m2 when present)
#   a -SNAPSHOT version              - must already be in ~/.m2 (public Nexus serves no snapshots)
set -euo pipefail

SKILL_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
M2_REPO="${HOME}/.m2/repository"
PLUGIN_DST="${M2_REPO}/org/mule/tools/maven"
VERSION="${MULE_MAVEN_PLUGIN_VERSION:-4.11.0}"
PUBLIC_RELEASES="https://repository.mulesoft.org/nexus/content/repositories/releases"

echo "==> Resolving mule-maven-plugin ${VERSION}"
command -v mvn >/dev/null 2>&1 || { echo "ERROR: mvn not found on PATH (need Maven 3.8+)." >&2; exit 1; }
if [ -n "${MULE_MAVEN_PLUGIN_LOCAL_DIR:-}" ]; then
  # Unpublished plugin: build the plugin checkout and install it into ~/.m2.
  echo "    installing local plugin build from ${MULE_MAVEN_PLUGIN_LOCAL_DIR}"
  (cd "${MULE_MAVEN_PLUGIN_LOCAL_DIR}" && mvn -q -DskipTests install)
  # Report the version actually installed (a checkout is usually a -SNAPSHOT), not the default.
  VERSION="$(cd "${MULE_MAVEN_PLUGIN_LOCAL_DIR}" && mvn -q help:evaluate -Dexpression=project.version -DforceStdout 2>/dev/null || true)"
  VERSION="${VERSION:-unknown}"
  echo "    installed local build ${VERSION} into ${PLUGIN_DST}"
  echo "    (the app pom's mule-maven-plugin version must match; the switch writes 4.11.0-SNAPSHOT)"
else
  case "${VERSION}" in
    *-SNAPSHOT)
      if ls "${PLUGIN_DST}/mule-maven-plugin/${VERSION}"/mule-maven-plugin-*.jar >/dev/null 2>&1; then
        echo "    ${VERSION} already installed in ${PLUGIN_DST}"
      else
        echo "ERROR: ${VERSION} is a snapshot, which public Nexus does not serve, and it is not in ${PLUGIN_DST}." >&2
        echo "       Use a released version (MULE_MAVEN_PLUGIN_VERSION) or MULE_MAVEN_PLUGIN_LOCAL_DIR=<plugin checkout>." >&2
        exit 1
      fi ;;
    *)
      # One artifact: the plugin's modules come in as its transitive dependencies. A release already in
      # ~/.m2 is reused without a download (releases are immutable).
      if ! mvn -q org.apache.maven.plugins:maven-dependency-plugin:get \
           -Dartifact="org.mule.tools.maven:mule-maven-plugin:${VERSION}" \
           -DremoteRepositories="mulesoft-public::default::${PUBLIC_RELEASES}" >&2; then
        echo "ERROR: could not fetch mule-maven-plugin ${VERSION} from ${PUBLIC_RELEASES}." >&2
        echo "       Check that the version is released, or set MULE_MAVEN_PLUGIN_LOCAL_DIR to a plugin checkout." >&2
        exit 1
      fi
      echo "    resolved from public Nexus into ${PLUGIN_DST}" ;;
  esac
fi

# ---- 2. runtime tools (descriptor-gen + mule-ast): public Nexus first, internal as fallback --
# resolve-runtime-tools.sh looks on PUBLIC MuleSoft Nexus (releases) first: RUNTIME_TOOLS_VERSION if you
# set a release, else the newest release. Only if public has none does it use the internal Nexus
# snapshot (VPN + NEXUS_* creds). Snapshots are stamped per branch+build; there is no "latest", so the
# fallback is pinned; override RUNTIME_TOOLS_INTERNAL_VERSION (browse the GAV dir at
#  $NEXUS_SNAPSHOTS_URL/org/mule/tools/versionless/versionless-runtime-tools/ to find the current one).
# RUNTIME_TOOLS_VERSION may also be a -SNAPSHOT, which skips the public lookup.
RUNTIME_TOOLS_VERSION="${RUNTIME_TOOLS_VERSION:-}"
RUNTIME_TOOLS_INTERNAL_VERSION="${RUNTIME_TOOLS_INTERNAL_VERSION:-}"   # no default: name one only for an internal (VPN) fallback
TOOLS_CACHE="${XDG_CACHE_HOME:-$HOME/.cache}/mule-versionless/build-run-tools"
RESOLVE="${SKILL_DIR}/scripts/resolve-runtime-tools.sh"

[ -x "${RESOLVE}" ] || { echo "ERROR: ${RESOLVE} missing or not executable." >&2; exit 1; }

echo "==> Resolving versionless-runtime-tools (public Nexus first${RUNTIME_TOOLS_INTERNAL_VERSION:+; internal ${RUNTIME_TOOLS_INTERNAL_VERSION} as fallback})"
if [ -z "${RUNTIME_TOOLS_ZIP:-}" ] && [ -z "${NEXUS_USERNAME:-}" ] && [ ! -f "${HOME}/.netrc" ]; then
  echo "NOTE: NEXUS_USERNAME is unset and no ~/.netrc. That is fine if public Nexus has the tools;" >&2
  echo "      otherwise the internal fallback will 401 (export NEXUS_USERNAME/NEXUS_PASSWORD on the VPN," >&2
  echo "      or set RUNTIME_TOOLS_ZIP to a local runtime-tools ZIP)." >&2
fi
# resolve-runtime-tools.sh picks this host's classifier and unpacks into --out-dir, verifying
# sha256 and caching the ZIP. It honors RUNTIME_TOOLS_ZIP (local override) and NEXUS_* creds.
"${RESOLVE}" ${RUNTIME_TOOLS_VERSION:+--version "${RUNTIME_TOOLS_VERSION}"} \
  ${RUNTIME_TOOLS_INTERNAL_VERSION:+--internal-version "${RUNTIME_TOOLS_INTERNAL_VERSION}"} --out-dir "${TOOLS_CACHE}"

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
# The cheapest proof a binary is runnable on this OS/arch is --help. (descriptor-gen 0.1.1+ has no
# `core` subcommand: the core model comes from versionless-core-descriptors, step 3 below.)
if ! "${DGEN}" --help >/dev/null 2>&1; then
  echo "ERROR: '${DGEN}' failed to run on this host — likely an OS/arch mismatch." >&2
  exit 1
fi
if ! "${MAST}" --help >/dev/null 2>&1; then
  echo "ERROR: '${MAST}' failed to run on this host — likely an OS/arch mismatch." >&2
  exit 1
fi

# ---- 3. core descriptors: versionless-core-descriptors zip from public Nexus ---------------------
# The built-in Mule descriptors (core, ee, runtime-provided modules) are published, not generated.
# build.sh hands them to the plugin; connector descriptors come from each bundle on Exchange.
echo "==> Resolving versionless-core-descriptors (public Nexus)"
CORE_DIR="$("${SKILL_DIR}/scripts/resolve-core-descriptors.sh")"

echo "==> Checking toolchain"
command -v mvn  >/dev/null 2>&1 || { echo "ERROR: mvn not found on PATH (need Maven 3.8+)." >&2; exit 1; }
command -v java >/dev/null 2>&1 || { echo "ERROR: java not found on PATH (need JDK 17)." >&2; exit 1; }

echo ""
echo "Setup complete."
echo "  plugin:         ~/.m2 (mule-maven-plugin ${VERSION})"
echo "  descriptor-gen: ${DGEN}"
echo "  mule-ast:       ${MAST}"
echo "  core descr.:    ${CORE_DIR}"
echo "Next: scripts/build.sh <project-dir>"
