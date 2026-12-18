#!/usr/bin/env bash
#
# Copyright (c) 2026, Salesforce, Inc.
# All rights reserved.
# For full license text, see the LICENSE.txt file
#
# Part of build-run-versionless-app skill.
#
# Package a versionless Mule app: `mvn package` drives the Nexus-pulled mule-ast binary (from setup.sh).
# Nothing is generated besides the AST: each connector's extension-model.json + dsl.json + schema.xsd
# are staged verbatim from its bundle on Exchange, and Mule Core is not staged at all (mule-ast and the
# switch validator carry the built-in core model).
# The mule-maven-plugin resolves, by GAV through Maven Resolver:
#   - the switch VALIDATOR jar (the validate-phase gate) from PUBLIC MuleSoft Nexus (releases);
#   - each CONNECTOR bundle declared in project-manifest.json (by groupId:artifactId, with NO
#     version pinned) from Anypoint EXCHANGE — by default the qax facade, newest SNAPSHOT.
# The output is a *-mule-application-versionless.jar with META-INF/mule-artifact/artifact.ast inside.
#
# NO binaries, validator jar, or connector zips are checked into the skill.
#
# Usage: scripts/build.sh <project-dir>
#   <project-dir>  a versionless Mule app root (pom.xml with
#                  <packaging>mule-application-versionless</packaging>). Defaults to CWD.
#
# Env overrides:
#   VERSIONLESS_VALIDATOR_VERSION  validator release to gate with (default: newest release; 0.1.0 if unreachable).
#   VERSIONLESS_VALIDATOR_REPO     validator repo base URL (default public MuleSoft releases).
#   CONNECTOR_REPOSITORY_URL / CONNECTOR_REPOSITORY_IDS / CONNECTOR_VERSION_STRATEGY
#                        connector source. Default: the qax Anypoint Exchange facade
#                        (https://maven.qax.anypoint.mulesoft.com/api/v3/maven) with
#                        CONNECTOR_VERSION_STRATEGY=LATEST_SNAPSHOT — resolves each connector by the
#                        groupId:artifactId in project-manifest.json (no version pinned) and takes
#                        the newest published snapshot. Resolved ANONYMOUSLY — qax/prod Exchange
#                        serve the versionless connector bundle without credentials; this script
#                        never sends credentials. Override the URL/strategy for a released/prod
#                        Exchange (e.g. CONNECTOR_VERSION_STRATEGY=LATEST_RELEASE).
#   MAVEN_SETTINGS       path to YOUR settings.xml, used verbatim. The ONLY way to supply
#                        credentials: for a credentialed repo, put the <server> (id matching
#                        CONNECTOR_REPOSITORY_IDS, or anypoint-exchange-v3 for the default
#                        Exchange) in that settings.xml.
set -euo pipefail

SKILL_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PROJECT_DIR="$(cd "${1:-$PWD}" && pwd)"

if [ ! -f "${PROJECT_DIR}/pom.xml" ]; then
  echo "ERROR: no pom.xml in ${PROJECT_DIR} — not a Mule project root." >&2
  exit 1
fi

# The build binary lives in the cache setup.sh populated; re-locate it here.
TOOLS_CACHE="${XDG_CACHE_HOME:-$HOME/.cache}/mule-versionless/build-run-tools"
MAST="$(find "${TOOLS_CACHE}" -type f -name mule-ast 2>/dev/null | head -1 || true)"
if [ -z "${MAST}" ]; then
  echo "ERROR: mule-ast not found under ${TOOLS_CACHE} — run scripts/setup.sh first." >&2
  exit 1
fi

VALIDATOR_REPO="${VERSIONLESS_VALIDATOR_REPO:-https://repository.mulesoft.org/nexus/content/repositories/releases}"
# Same default as the validate-versionless-switch skill: the newest release on the repo, so the build gate
# and the standalone check agree. Falls back to 0.1.0 when the metadata is unreachable.
VALIDATOR_VERSION="${VERSIONLESS_VALIDATOR_VERSION:-}"
if [ -z "${VALIDATOR_VERSION}" ]; then
  VALIDATOR_VERSION="$(curl -fsSL --connect-timeout 10 --max-time 30 \
    "${VALIDATOR_REPO}/org/mule/tools/versionless/versionless-validator/maven-metadata.xml" 2>/dev/null \
    | sed -n 's:.*<release>\(.*\)</release>.*:\1:p' | head -1 || true)"
  [ -n "${VALIDATOR_VERSION}" ] || { VALIDATOR_VERSION=0.1.0; echo "WARNING: could not read the latest validator release; using ${VALIDATOR_VERSION}." >&2; }
fi

SETTINGS_ARG=()
# Connectors resolve from Anypoint Exchange by the groupId:artifactId each project-manifest.json
# lists — NO version is pinned in the manifest. Default to the qax Exchange facade and take the
# newest SNAPSHOT it publishes. qax (and prod) Exchange serve the versionless connector bundle and
# its maven-metadata ANONYMOUSLY — this script never sends credentials. Override the URL for another
# facade (e.g. prod Exchange once the connectors are released) and CONNECTOR_VERSION_STRATEGY
# (LATEST_RELEASE / PINNED) for a reproducible build; for a credentialed repo, point MAVEN_SETTINGS
# at a settings.xml carrying the <server> for CONNECTOR_REPOSITORY_IDS.
CONNECTOR_REPOSITORY_URL="${CONNECTOR_REPOSITORY_URL:-https://maven.qax.anypoint.mulesoft.com/api/v3/maven}"
CONNECTOR_REPOSITORY_IDS="${CONNECTOR_REPOSITORY_IDS:-versionless-connectors}"
CONNECTOR_VERSION_STRATEGY="${CONNECTOR_VERSION_STRATEGY:-LATEST_SNAPSHOT}"
CONNECTOR_ARGS=("-DconnectorRepositoryUrl=${CONNECTOR_REPOSITORY_URL}"
                "-DconnectorRepositoryIds=${CONNECTOR_REPOSITORY_IDS}"
                "-DconnectorVersionStrategy=${CONNECTOR_VERSION_STRATEGY}")
if [ -n "${MAVEN_SETTINGS:-}" ]; then
  [ -f "${MAVEN_SETTINGS}" ] || { echo "ERROR: MAVEN_SETTINGS not found: ${MAVEN_SETTINGS}" >&2; exit 1; }
  SETTINGS_ARG=(-s "${MAVEN_SETTINGS}")
fi

echo "==> Packaging ${PROJECT_DIR}"
echo "    mule-ast:        ${MAST}"
echo "    validator:       ${VALIDATOR_VERSION} from ${VALIDATOR_REPO}"
echo "    connectors:      ${CONNECTOR_REPOSITORY_URL} (${CONNECTOR_VERSION_STRATEGY})"

# Keep a copy of the Maven log (outside target/, which `clean` wipes) to check that the switch gate ran.
BUILD_LOG="$(mktemp "${TMPDIR:-/tmp}/versionless-build.XXXXXX")"
( cd "${PROJECT_DIR}" && mvn clean package ${SETTINGS_ARG[@]+"${SETTINGS_ARG[@]}"} \
    -DmuleAstBinary="${MAST}" \
    -DswitchValidatorVersion="${VALIDATOR_VERSION}" \
    -DswitchValidatorRepositoryUrl="${VALIDATOR_REPO}" \
    ${CONNECTOR_ARGS[@]+"${CONNECTOR_ARGS[@]}"} ) 2>&1 | tee "${BUILD_LOG}"

JAR="$(ls -1 "${PROJECT_DIR}"/target/*-mule-application-versionless.jar 2>/dev/null | head -1 || true)"
if [ -z "${JAR}" ]; then
  echo "ERROR: build finished but no *-mule-application-versionless.jar in target/." >&2
  echo "       Confirm the pom's packaging is mule-application-versionless." >&2
  exit 1
fi

echo ""
echo "Built: ${JAR}"
if grep -q 'Validating versionless switchability' "${BUILD_LOG}"; then
  echo "       switch gate ran (validate-switch goal)  ✓"
else
  echo "WARNING: the switch gate did NOT run: this mule-maven-plugin build has no validate-switch goal," >&2
  echo "         so -DswitchValidatorVersion was ignored. Use a plugin build that includes it." >&2
fi
# Capture the listing first: piping unzip straight into `grep -q` lets grep close the
# pipe on the first match, and under `set -o pipefail` unzip's SIGPIPE fails the check.
listing="$(unzip -l "${JAR}")"
if printf '%s\n' "${listing}" | grep -q 'META-INF/mule-artifact/artifact.ast'; then
  echo "       contains META-INF/mule-artifact/artifact.ast  ✓"
else
  echo "WARNING: artifact.ast NOT found in the jar — deploy will fail." >&2
fi
