#!/usr/bin/env bash
#
# Copyright (c) 2026, Salesforce, Inc.
# All rights reserved.
# For full license text, see the LICENSE.txt file
#
# Part of build-run-versionless-app skill.
#
# Package a versionless Mule app: `mvn package` drives the Nexus-pulled descriptor-gen +
# mule-ast binaries (from setup.sh) and the bundled mule-maven-plugin resolves — by GAV through
# Maven Resolver — the switch VALIDATOR jar (the validate-phase gate) and each CONNECTOR bundle
# declared in project-manifest.json. The output is a *-mule-application-versionless.jar with
# META-INF/mule-artifact/artifact.ast inside.
#
# NO binaries, validator jar, or connector zips are checked into the skill: everything but the
# mule-maven-plugin itself comes from a Maven repo at build time. The default repo is the PUBLIC
# Mule Nexus release repo (served anonymously — no VPN, no credentials), where the switch
# validator is published. Connectors (org.mule.versionless.connectors) are NOT on the public
# repo yet: a connectorless app builds from public alone; an app that declares connectors needs
# a repo that serves those bundles — point the connector repo there via VERSIONLESS_NEXUS_URL
# (with NEXUS_USERNAME/PASSWORD or MAVEN_SETTINGS if it is a private mirror). There is NO
# generation fallback — a connector whose bundle is not in the repo fails the build.
#
# Usage: scripts/build.sh <project-dir>
#   <project-dir>  a versionless Mule app root (pom.xml with
#                  <packaging>mule-application-versionless</packaging>). Defaults to CWD.
#
# Env overrides:
#   VERSIONLESS_NEXUS_URL  Maven repo base for the validator + connectors (default the public
#                          Mule Nexus release repo). NEXUS_SNAPSHOTS_URL is a legacy alias.
#   CONNECTOR_REPO_URL     Maven repo base for the connector bundles only (default VERSIONLESS_NEXUS_URL).
#                          Point this at Anypoint Exchange's anonymous Maven facade to pull connectors
#                          from Exchange while the validator stays on the public Mule Nexus.
#   VALIDATOR_VERSION      switch validator GAV version (default the published release).
#   CONNECTOR_VERSION_STRATEGY  PINNED | LATEST_RELEASE | LATEST_SNAPSHOT (default LATEST_RELEASE).
#   MAVEN_SETTINGS         path to YOUR settings.xml, used verbatim instead of the generated one.
#   NEXUS_USERNAME/PASSWORD  only for a private mirror; the public release repo needs none.
#   RUNTIME_TOOLS_VERSION  must match the value setup.sh resolved (same default).
set -euo pipefail

SKILL_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PROJECT_DIR="$(cd "${1:-$PWD}" && pwd)"

if [ ! -f "${PROJECT_DIR}/pom.xml" ]; then
  echo "ERROR: no pom.xml in ${PROJECT_DIR} — not a Mule project root." >&2
  exit 1
fi

# The build binaries live in the cache setup.sh populated; re-locate them here.
RUNTIME_TOOLS_VERSION="${RUNTIME_TOOLS_VERSION:-0.1.1}"
TOOLS_CACHE="${XDG_CACHE_HOME:-$HOME/.cache}/mule-versionless/build-run-tools"
DGEN="$(find "${TOOLS_CACHE}" -type f -name descriptor-gen 2>/dev/null | head -1 || true)"
MAST="$(find "${TOOLS_CACHE}" -type f -name mule-ast 2>/dev/null | head -1 || true)"
if [ -z "${DGEN}" ] || [ -z "${MAST}" ]; then
  echo "ERROR: descriptor-gen / mule-ast not found under ${TOOLS_CACHE} — run scripts/setup.sh first." >&2
  exit 1
fi

# The switch validator and (where published) the connector bundles come from this Maven repo.
# Default: the public Mule Nexus release repo, served anonymously.
REPO_URL="${VERSIONLESS_NEXUS_URL:-${NEXUS_SNAPSHOTS_URL:-https://repository-master.mulesoft.org/nexus/repository/public}}"
VALIDATOR_VERSION="${VALIDATOR_VERSION:-0.1.1}"
CONNECTOR_VERSION_STRATEGY="${CONNECTOR_VERSION_STRATEGY:-LATEST_RELEASE}"
# The connector bundles may live in a different repo than the validator — e.g. the validator on the
# public Mule Nexus but the connectors on Anypoint Exchange's anonymous Maven facade (which serves
# the zip but no release-manifest sidecar; the plugin stages such a bundle without the sha256 check).
# CONNECTOR_REPO_URL overrides only the connector repo and defaults to REPO_URL, so a single-repo
# setup is unchanged.
CONNECTOR_REPO_URL="${CONNECTOR_REPO_URL:-${REPO_URL}}"

# settings.xml selection:
#   MAVEN_SETTINGS set      -> use it verbatim.
#   NEXUS_USERNAME set      -> private mirror: generate a settings.xml with the two <server>
#                             entries, credentials as ${env.*} refs (Maven interpolates at
#                             resolve time, so NEXUS_PASSWORD is never written to disk).
#   otherwise               -> anonymous public repo: no -s, no credentials.
SETTINGS_ARG=()
SETTINGS_TMP=""
cleanup() { [ -n "${SETTINGS_TMP}" ] && rm -f "${SETTINGS_TMP}"; }
trap cleanup EXIT
if [ -n "${MAVEN_SETTINGS:-}" ]; then
  [ -f "${MAVEN_SETTINGS}" ] || { echo "ERROR: MAVEN_SETTINGS not found: ${MAVEN_SETTINGS}" >&2; exit 1; }
  SETTINGS_ARG=(-s "${MAVEN_SETTINGS}")
elif [ -n "${NEXUS_USERNAME:-}" ]; then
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
echo "    validator repo:  ${REPO_URL}"
echo "    connector repo:  ${CONNECTOR_REPO_URL}"
echo "    validator:       org.mule.tools.versionless:versionless-validator:${VALIDATOR_VERSION}"
echo "    connectors:      strategy ${CONNECTOR_VERSION_STRATEGY} (resolved only if project-manifest.json lists any)"

# The plugin resolves the two build-time CLIs by absolute path (-D). It resolves each connector
# in project-manifest.json by groupId:artifactId from the connector repo (none resolve for a
# connectorless app). The switch gate (validate phase) resolves versionless-validator by GAV
# from the same repo. ${SETTINGS_ARG[@]+...} guards the empty-array expansion under bash 3.2's
# `set -u`, which otherwise treats an empty array as unbound.
( cd "${PROJECT_DIR}" && mvn clean package ${SETTINGS_ARG[@]+"${SETTINGS_ARG[@]}"} \
    -DdescriptorGenBinary="${DGEN}" \
    -DmuleAstBinary="${MAST}" \
    -DconnectorRepositoryUrl="${CONNECTOR_REPO_URL}" \
    -DconnectorRepositoryIds="versionless-connectors" \
    -DconnectorVersionStrategy="${CONNECTOR_VERSION_STRATEGY}" \
    -DswitchValidatorRepositoryUrl="${REPO_URL}" \
    -DswitchValidatorRepositoryId="versionless-validator" \
    -DswitchValidatorVersion="${VALIDATOR_VERSION}" )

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
