#!/usr/bin/env bash
#
# Copyright (c) 2026, Salesforce, Inc.
# All rights reserved.
# For full license text, see the LICENSE.txt file
#
# Part of build-run-versionless-app skill.
#
# Package a versionless Mule app: `mvn package` drives the bundled mule-ast binary and pulls
# connector schemas from internal Nexus (build-snapshots), producing a
# *-mule-application-versionless.jar with META-INF/mule-artifact/artifact.ast inside. There is
# no build-time schema generation: each connector bundle ships its own pre-generated dsl.json +
# schema.xsd, which the plugin stages verbatim (a bundle missing them fails the build). Requires
# VPN + NEXUS_USERNAME / NEXUS_PASSWORD — nothing connector-related is checked in; the bundle
# (extension-model.json + dsl.json + schema.xsd + release-manifest) is fetched from Nexus.
#
# Usage: scripts/build.sh [--stage] <project-dir>
#   <project-dir>  a versionless Mule app root (pom.xml with
#                  <packaging>mule-application-versionless</packaging>). Defaults to CWD.
#   --stage        build the staged versionless tree the switch-classic-mule-to-versionless
#                  skill writes under <root>/target/versionless-staging/ instead of the
#                  given dir. By default this builds <project-dir> as-is (the source tree).
set -euo pipefail

SKILL_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

# Parse args: an optional --stage flag plus the project dir (in any order).
STAGE=0
PROJECT_ARG=""
for a in "$@"; do
  case "$a" in
    --stage) STAGE=1 ;;
    *) PROJECT_ARG="$a" ;;
  esac
done
PROJECT_DIR="$(cd "${PROJECT_ARG:-$PWD}" && pwd)"

# With --stage, build the staged versionless tree instead of the given dir. If the caller
# already pointed us at the staging dir, use it as-is. Without --stage, build the given dir.
if [ "${STAGE}" -eq 1 ] && [ "$(basename "${PROJECT_DIR}")" != "versionless-staging" ]; then
  if [ -f "${PROJECT_DIR}/target/versionless-staging/pom.xml" ]; then
    PROJECT_DIR="${PROJECT_DIR}/target/versionless-staging"
    echo "==> Using staged versionless tree: ${PROJECT_DIR}"
  else
    echo "ERROR: --stage given but no staged tree at ${PROJECT_DIR}/target/versionless-staging/pom.xml" >&2
    echo "       Run the switch with --stage first, or omit --stage to build the source tree." >&2
    exit 1
  fi
fi

if [ ! -f "${PROJECT_DIR}/pom.xml" ]; then
  echo "ERROR: no pom.xml in ${PROJECT_DIR} — not a Mule project root." >&2
  exit 1
fi

os="$(uname -s | tr '[:upper:]' '[:lower:]')"
arch="$(uname -m)"; case "${arch}" in arm64|aarch64) arch="arm64";; x86_64|amd64) arch="x86_64";; esac
BIN_DIR="${SKILL_DIR}/bin/${os}-${arch}"
SETTINGS="${SKILL_DIR}/connector-settings.xml"

# Connector pull from internal Nexus. All overridable via env. The repo id MUST match the
# <server> id in connector-settings.xml — that is how Maven applies the credentials.
CONNECTOR_REPO_ID="${CONNECTOR_REPO_ID:-build-snapshots}"
CONNECTOR_REPO_URL="${CONNECTOR_REPO_URL:-https://nexus-proxy.repo.local.sfdc.net/nexus/content/repositories/snapshots}"
CONNECTOR_VERSION_STRATEGY="${CONNECTOR_VERSION_STRATEGY:-LATEST_SNAPSHOT}"
# Versionless connectors have no mainline SNAPSHOT line yet — every published version is a
# feature branch. Narrow LATEST_SNAPSHOT to one known-good publishing line (the one that ships
# pre-generated dsl.json + schema.xsd inside each bundle) so a build is reproducible. Override
# as the blessed line moves; set empty to take the newest bundle across all branches.
CONNECTOR_SNAPSHOT_FILTER="${CONNECTOR_SNAPSHOT_FILTER:-ship-descriptors-in-bundle}"

[ -x "${BIN_DIR}/mule-ast" ] || { echo "ERROR: ${BIN_DIR}/mule-ast missing — run scripts/setup.sh first." >&2; exit 1; }

[ -f "${SETTINGS}" ] || { echo "ERROR: ${SETTINGS} missing (connector Nexus settings)." >&2; exit 1; }
if [ -z "${NEXUS_USERNAME:-}" ] || [ -z "${NEXUS_PASSWORD:-}" ]; then
  echo "ERROR: NEXUS_USERNAME / NEXUS_PASSWORD must be set to pull connectors from Nexus (VPN required)." >&2
  exit 1
fi

echo "==> Packaging ${PROJECT_DIR}"
echo "    binaries:       ${BIN_DIR}"
echo "    connector repo: ${CONNECTOR_REPO_URL} [${CONNECTOR_VERSION_STRATEGY}${CONNECTOR_SNAPSHOT_FILTER:+ filter=${CONNECTOR_SNAPSHOT_FILTER}}]"

# The plugin resolves the mule-ast CLI by absolute path (-D) and pulls connector bundles
# (extension-model.json + dsl.json + schema.xsd + release-manifest, verifyBundle-checked) from
# internal Nexus via the real-pull resolver, staging the shipped dsl.json + schema.xsd verbatim
# (no generation). Credentials come from connector-settings.xml (env-interpolated), which
# carries no external:* mirror so the repo URL is hit directly. No PATH mutation.
MVN_ARGS=(
  -s "${SETTINGS}"
  -DmuleAstBinary="${BIN_DIR}/mule-ast"
  -DconnectorRepositoryIds="${CONNECTOR_REPO_ID}"
  -DconnectorRepositoryUrl="${CONNECTOR_REPO_URL}"
  -DconnectorVersionStrategy="${CONNECTOR_VERSION_STRATEGY}"
)
if [ -n "${CONNECTOR_SNAPSHOT_FILTER}" ]; then
  MVN_ARGS+=( -DconnectorSnapshotFilter="${CONNECTOR_SNAPSHOT_FILTER}" )
fi
( cd "${PROJECT_DIR}" && mvn clean package "${MVN_ARGS[@]}" )

JAR="$(ls -1 "${PROJECT_DIR}"/target/*-mule-application-versionless.jar 2>/dev/null | head -1 || true)"
if [ -z "${JAR}" ]; then
  echo "ERROR: build finished but no *-mule-application-versionless.jar in target/." >&2
  echo "       Confirm the pom's packaging is mule-application-versionless." >&2
  exit 1
fi

echo ""
echo "Built: ${JAR}"
# Capture the listing first: piping unzip straight into `grep -q` lets grep close the
# pipe on the first match, and under `set -o pipefail` unzip's SIGPIPE fails the check.
listing="$(unzip -l "${JAR}")"
if printf '%s\n' "${listing}" | grep -q 'META-INF/mule-artifact/artifact.ast'; then
  echo "       contains META-INF/mule-artifact/artifact.ast  ✓"
else
  echo "WARNING: artifact.ast NOT found in the jar — deploy will fail." >&2
fi
