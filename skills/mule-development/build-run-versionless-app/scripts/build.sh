#!/usr/bin/env bash
#
# Copyright (c) 2026, Salesforce, Inc.
# All rights reserved.
# For full license text, see the LICENSE.txt file
#
# Part of build-run-versionless-app skill.
#
# Package a versionless Mule app: `mvn package` drives the Nexus-pulled descriptor-gen +
# mule-ast binaries (from setup.sh). The built-in Mule Core descriptor comes from the
# versionless-core-descriptors zip on public Nexus, and each connector's dsl.json + schema.xsd from
# its bundle on Exchange — neither is generated. The plugin's descriptor-gen calls go to
# scripts/descriptor-gen-shim.sh, which copies them (it generates only for a bundle that ships none).
# The mule-maven-plugin resolves, by GAV through Maven Resolver:
#   - the switch VALIDATOR jar (the validate-phase gate) from PUBLIC MuleSoft Nexus (releases);
#   - each CONNECTOR bundle declared in project-manifest.json from Anypoint EXCHANGE
#     (the plugin's default repository id `anypoint-exchange-v3`).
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
#   CORE_DESCRIPTORS_VERSION / CORE_DESCRIPTORS_ZIP
#                        core-descriptors release (default: newest) or a local zip; see resolve-core-descriptors.sh.
#   MAVEN_LOCAL_REPO     local Maven repository, if not ~/.m2/repository (where the shim finds fetched bundles).
#   CONNECTOR_REPOSITORY_URL / CONNECTOR_REPOSITORY_IDS / CONNECTOR_VERSION_STRATEGY
#                        connector source. Default: the plugin's Anypoint Exchange repository.
#                        For a dev build against internal CI snapshots set e.g.
#                        CONNECTOR_REPOSITORY_URL=<internal snapshots URL>,
#                        CONNECTOR_REPOSITORY_IDS=versionless-connectors (needs NEXUS_* creds),
#                        CONNECTOR_VERSION_STRATEGY=LATEST_SNAPSHOT.
#   MAVEN_SETTINGS       path to YOUR settings.xml, used verbatim. Put your Exchange <server>
#                        credentials (id anypoint-exchange-v3) there.
set -euo pipefail

SKILL_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PROJECT_DIR="$(cd "${1:-$PWD}" && pwd)"

if [ ! -f "${PROJECT_DIR}/pom.xml" ]; then
  echo "ERROR: no pom.xml in ${PROJECT_DIR} — not a Mule project root." >&2
  exit 1
fi

# The build binaries live in the cache setup.sh populated; re-locate them here.
TOOLS_CACHE="${XDG_CACHE_HOME:-$HOME/.cache}/mule-versionless/build-run-tools"
DGEN="$(find "${TOOLS_CACHE}" -type f -name descriptor-gen 2>/dev/null | head -1 || true)"
MAST="$(find "${TOOLS_CACHE}" -type f -name mule-ast 2>/dev/null | head -1 || true)"
if [ -z "${DGEN}" ] || [ -z "${MAST}" ]; then
  echo "ERROR: descriptor-gen / mule-ast not found under ${TOOLS_CACHE} — run scripts/setup.sh first." >&2
  exit 1
fi

# Core descriptors from public Nexus (cached by setup.sh; re-resolved here so a version override applies).
# The shim serves the plugin's `descriptor-gen core` from them and a connector's `generate` from the sidecars
# its Exchange bundle ships (found in the local repo the plugin resolved it into).
CORE_DESCRIPTORS_DIR="$("${SKILL_DIR}/scripts/resolve-core-descriptors.sh")"
export CORE_DESCRIPTORS_DIR DESCRIPTOR_GEN_REAL="${DGEN}" MAVEN_LOCAL_REPO="${MAVEN_LOCAL_REPO:-$HOME/.m2/repository}"
DGEN_SHIM="${SKILL_DIR}/scripts/descriptor-gen-shim.sh"
chmod +x "${DGEN_SHIM}" 2>/dev/null || true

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
SETTINGS_TMP=""
BUILD_LOG=""
cleanup() { [ -n "${SETTINGS_TMP}" ] && rm -f "${SETTINGS_TMP}"; [ -n "${BUILD_LOG}" ] && rm -f "${BUILD_LOG}"; return 0; }
trap cleanup EXIT
CONNECTOR_ARGS=()
if [ -n "${CONNECTOR_REPOSITORY_URL:-}" ]; then
  # Optional internal connector repo (dev builds). Credentials via ${env.*} so they never hit disk.
  CONNECTOR_ARGS+=("-DconnectorRepositoryUrl=${CONNECTOR_REPOSITORY_URL}"
                   "-DconnectorRepositoryIds=${CONNECTOR_REPOSITORY_IDS:-versionless-connectors}")
  if [ -z "${MAVEN_SETTINGS:-}" ]; then
    SETTINGS_TMP="$(mktemp -t versionless-settings.XXXXXX.xml)"; chmod 600 "${SETTINGS_TMP}"
    cat > "${SETTINGS_TMP}" <<XML
<settings xmlns="http://maven.apache.org/SETTINGS/1.0.0">
  <servers>
    <server>
      <id>${CONNECTOR_REPOSITORY_IDS:-versionless-connectors}</id>
      <username>\${env.NEXUS_USERNAME}</username>
      <password>\${env.NEXUS_PASSWORD}</password>
    </server>
  </servers>
</settings>
XML
    SETTINGS_ARG=(-s "${SETTINGS_TMP}")
  fi
fi
[ -n "${CONNECTOR_VERSION_STRATEGY:-}" ] && CONNECTOR_ARGS+=("-DconnectorVersionStrategy=${CONNECTOR_VERSION_STRATEGY}")
if [ -n "${MAVEN_SETTINGS:-}" ]; then
  [ -f "${MAVEN_SETTINGS}" ] || { echo "ERROR: MAVEN_SETTINGS not found: ${MAVEN_SETTINGS}" >&2; exit 1; }
  SETTINGS_ARG=(-s "${MAVEN_SETTINGS}")
fi

echo "==> Packaging ${PROJECT_DIR}"
echo "    descriptor-gen:  ${DGEN} (core: ${CORE_DESCRIPTORS_DIR})"
echo "    mule-ast:        ${MAST}"
echo "    validator:       ${VALIDATOR_VERSION} from ${VALIDATOR_REPO}"
echo "    connectors:      ${CONNECTOR_REPOSITORY_URL:-Anypoint Exchange (plugin default)}"

# Keep a copy of the Maven log (outside target/, which `clean` wipes) to check that the switch gate ran.
BUILD_LOG="$(mktemp "${TMPDIR:-/tmp}/versionless-build.XXXXXX")"
( cd "${PROJECT_DIR}" && mvn clean package ${SETTINGS_ARG[@]+"${SETTINGS_ARG[@]}"} \
    -DdescriptorGenBinary="${DGEN_SHIM}" \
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
