#!/usr/bin/env bash
#
# Copyright (c) 2026, Salesforce, Inc.
# All rights reserved.
# For full license text, see the LICENSE.txt file
#
# Part of build-run-versionless-app skill.
#
# Package a versionless Mule app: `mvn package` drives the Nexus-pulled descriptor-gen +
# mule-ast binaries (from setup.sh) and the bundled mule-maven-plugin resolves — from the
# internal Nexus, by GAV through Maven Resolver — the switch VALIDATOR jar (the validate-phase
# gate) and each CONNECTOR bundle declared in project-manifest.json. The output is a
# *-mule-application-versionless.jar with META-INF/mule-artifact/artifact.ast inside.
#
# NO binaries, validator jar, or connector zips are checked into the skill: everything but the
# mule-maven-plugin itself comes from Nexus at build time.
#
# Usage: scripts/build.sh <project-dir>
#   <project-dir>  a versionless Mule app root (pom.xml with
#                  <packaging>mule-application-versionless</packaging>). Defaults to CWD.
#
# Nexus prerequisites: on the Salesforce VPN, with NEXUS_USERNAME / NEXUS_PASSWORD exported.
# Env overrides:
#   NEXUS_SNAPSHOTS_URL  snapshots repo base (default the internal nexus-proxy snapshots group).
#   MAVEN_SETTINGS       path to YOUR settings.xml to use verbatim instead of the generated one
#                        (set this if your org mirrors Maven Central — add <server> ids
#                        'versionless-connectors' and 'versionless-validator' to it).
#   RUNTIME_TOOLS_VERSION must match the value setup.sh resolved (same default).
set -euo pipefail

SKILL_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PROJECT_DIR="$(cd "${1:-$PWD}" && pwd)"

if [ ! -f "${PROJECT_DIR}/pom.xml" ]; then
  echo "ERROR: no pom.xml in ${PROJECT_DIR} — not a Mule project root." >&2
  exit 1
fi

# The build binaries live in the cache setup.sh populated; re-locate them here.
RUNTIME_TOOLS_VERSION="${RUNTIME_TOOLS_VERSION:-0.0.9-pvt-tzeree-internal-nexus-multiplatform-136cf0-SNAPSHOT}"
TOOLS_CACHE="${XDG_CACHE_HOME:-$HOME/.cache}/mule-versionless/build-run-tools"
DGEN="$(find "${TOOLS_CACHE}" -type f -name descriptor-gen 2>/dev/null | head -1 || true)"
MAST="$(find "${TOOLS_CACHE}" -type f -name mule-ast 2>/dev/null | head -1 || true)"
if [ -z "${DGEN}" ] || [ -z "${MAST}" ]; then
  echo "ERROR: descriptor-gen / mule-ast not found under ${TOOLS_CACHE} — run scripts/setup.sh first." >&2
  exit 1
fi

NEXUS_SNAPSHOTS_URL="${NEXUS_SNAPSHOTS_URL:-https://nexus-proxy.repo.local.sfdc.net/nexus/content/repositories/snapshots}"

# Maven Resolver authenticates to the connector + validator repos via <server> entries whose
# ids match connectorRepositoryIds / switchValidatorRepositoryId. Generate a settings.xml that
# carries just those two servers, with credentials as ${env.*} references so NEXUS_PASSWORD is
# never written to disk (Maven interpolates them at resolve time). Callers whose org mirrors
# Central should instead point MAVEN_SETTINGS at their own settings.xml (with the two servers).
SETTINGS_TMP=""
cleanup() { [ -n "${SETTINGS_TMP}" ] && rm -f "${SETTINGS_TMP}"; }
trap cleanup EXIT
if [ -n "${MAVEN_SETTINGS:-}" ]; then
  [ -f "${MAVEN_SETTINGS}" ] || { echo "ERROR: MAVEN_SETTINGS not found: ${MAVEN_SETTINGS}" >&2; exit 1; }
  SETTINGS_ARG=(-s "${MAVEN_SETTINGS}")
else
  if [ -z "${NEXUS_USERNAME:-}" ] && [ ! -f "${HOME}/.netrc" ]; then
    echo "WARNING: NEXUS_USERNAME is unset and no ~/.netrc — the connector/validator fetch will 401." >&2
    echo "         Export NEXUS_USERNAME/NEXUS_PASSWORD (VPN required), or set MAVEN_SETTINGS." >&2
  fi
  SETTINGS_TMP="$(mktemp -t versionless-settings.XXXXXX.xml)"
  chmod 600 "${SETTINGS_TMP}"
  cat > "${SETTINGS_TMP}" <<'XML'
<settings xmlns="http://maven.apache.org/SETTINGS/1.0.0">
  <servers>
    <server>
      <id>versionless-connectors</id>
      <username>${env.NEXUS_USERNAME}</username>
      <password>${env.NEXUS_PASSWORD}</password>
    </server>
    <server>
      <id>versionless-validator</id>
      <username>${env.NEXUS_USERNAME}</username>
      <password>${env.NEXUS_PASSWORD}</password>
    </server>
  </servers>
</settings>
XML
  SETTINGS_ARG=(-s "${SETTINGS_TMP}")
fi

echo "==> Packaging ${PROJECT_DIR}"
echo "    descriptor-gen:  ${DGEN}"
echo "    mule-ast:        ${MAST}"
echo "    connector repo:  ${NEXUS_SNAPSHOTS_URL}  (id versionless-connectors)"
echo "    validator repo:  ${NEXUS_SNAPSHOTS_URL}  (id versionless-validator)"

# The plugin resolves the two build-time CLIs by absolute path (-D). It resolves each connector
# in project-manifest.json by groupId:artifactId from the Nexus snapshots repo; LATEST_SNAPSHOT
# lists and takes the newest published snapshot (the switch tool writes manifest entries without
# a version — the published versionless version differs from the app's classic pin). The switch
# gate (validate phase) resolves the versionless-validator jar from the same repo by GAV.
( cd "${PROJECT_DIR}" && mvn clean package "${SETTINGS_ARG[@]}" \
    -DdescriptorGenBinary="${DGEN}" \
    -DmuleAstBinary="${MAST}" \
    -DconnectorRepositoryUrl="${NEXUS_SNAPSHOTS_URL}" \
    -DconnectorRepositoryIds="versionless-connectors" \
    -DconnectorVersionStrategy="LATEST_SNAPSHOT" \
    -DswitchValidatorRepositoryUrl="${NEXUS_SNAPSHOTS_URL}" \
    -DswitchValidatorRepositoryId="versionless-validator" )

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
