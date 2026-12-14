#!/usr/bin/env bash
#
# Copyright (c) 2026, Salesforce, Inc.
# All rights reserved.
# For full license text, see the LICENSE.txt file
#
# Part of build-run-versionless-app skill.
#
# Make mule-maven-plugin resolvable by Maven, then verify the bundled native binaries can run. Idempotent.
#
# mule-maven-plugin is one artifact: its modules (mule-packager, which builds the versionless package,
# mule-classloader-model, mule-deployer, mule-artifact-tools) are released with it under the same version and
# arrive as its transitive dependencies. The switch validator is a separate artifact
# (org.mule.tools.versionless:versionless-validator) fetched by the validate-versionless-switch skill.
#
# Resolution for org.mule.tools.maven:mule-maven-plugin:${MULE_MAVEN_PLUGIN_VERSION}:
#   MULE_MAVEN_PLUGIN_LOCAL_DIR set  - `mvn install` that plugin checkout into ~/.m2
#   a release version (x.y.z)        - fetched from public MuleSoft Nexus (reused from ~/.m2 when present)
#   4.11.0-SNAPSHOT                  - kept if already in ~/.m2, else the bundled m2-plugin/ copy (not on public Nexus)
set -euo pipefail

SKILL_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
M2_REPO="${HOME}/.m2/repository"
PLUGIN_SRC="${SKILL_DIR}/m2-plugin/org/mule/tools/maven"
PLUGIN_DST="${M2_REPO}/org/mule/tools/maven"
# TODO: default to 4.11.0 once mule-maven-plugin 4.11.0 (mule-maven-plugin PR #1107) is released to public Nexus.
VERSION="${MULE_MAVEN_PLUGIN_VERSION:-4.11.0-SNAPSHOT}"
PUBLIC_RELEASES="https://repository.mulesoft.org/nexus/content/repositories/releases"
BUNDLED_VERSION="4.11.0-SNAPSHOT"
MODULES="mule-artifact-tools mule-classloader-model mule-deployer mule-packager mule-maven-plugin"

# TODO: remove install_bundled_plugin, m2-plugin/ and the SNAPSHOT branch below once mule-maven-plugin 4.11.0 is
# on public Nexus; the release branch then covers every user.
install_bundled_plugin() {
  local module src dst f differs=0
  if ls "${PLUGIN_DST}/mule-maven-plugin/${BUNDLED_VERSION}"/mule-maven-plugin-*.jar >/dev/null 2>&1; then
    for module in ${MODULES}; do
      for f in "${PLUGIN_SRC}/${module}/${BUNDLED_VERSION}"/*; do
        cmp -s "${f}" "${PLUGIN_DST}/${module}/${BUNDLED_VERSION}/$(basename "${f}")" || differs=1
      done
    done
    if [ "${differs}" -eq 1 ]; then
      # Another build shares the SNAPSHOT label (e.g. a local `mvn install` of mule-maven-plugin PR #1107). It is
      # kept: the bundled copy predates the groupId/artifactId manifest format and may be the older of the two.
      echo "    a different ${BUNDLED_VERSION} is already in ${PLUGIN_DST}; keeping it (not the bundled copy)"
      echo "    to use a specific build instead, set MULE_MAVEN_PLUGIN_LOCAL_DIR=<plugin checkout>"
    else
      echo "    bundled ${BUNDLED_VERSION} already installed in ${PLUGIN_DST}"
    fi
    return
  fi
  for module in ${MODULES}; do
    src="${PLUGIN_SRC}/${module}/${BUNDLED_VERSION}"
    dst="${PLUGIN_DST}/${module}/${BUNDLED_VERSION}"
    [ -d "${src}" ] || { echo "ERROR: bundled artifact missing: ${src}" >&2; exit 1; }
    mkdir -p "${dst}"
    cp "${src}"/*.jar "${dst}/" 2>/dev/null || true   # mule-artifact-tools is pom-only
    cp "${src}"/*.pom "${dst}/"
    echo "    installed ${module} (bundled)"
  done
}

echo "==> Resolving mule-maven-plugin ${VERSION}"
command -v mvn >/dev/null 2>&1 || { echo "ERROR: mvn not found on PATH (need Maven 3.8+)." >&2; exit 1; }
if [ -n "${MULE_MAVEN_PLUGIN_LOCAL_DIR:-}" ]; then
  # Unpublished plugin: build the plugin checkout and install it into ~/.m2.
  echo "    installing local plugin build from ${MULE_MAVEN_PLUGIN_LOCAL_DIR}"
  (cd "${MULE_MAVEN_PLUGIN_LOCAL_DIR}" && mvn -q -DskipTests install)
  echo "    installed local build into ${PLUGIN_DST}"
elif [ "${VERSION}" = "${BUNDLED_VERSION}" ]; then
  echo "    ${VERSION} is not on public Nexus"
  install_bundled_plugin
else
  case "${VERSION}" in
    *-SNAPSHOT)
      echo "ERROR: ${VERSION} is a snapshot, which public Nexus does not serve. Use a released version," >&2
      echo "       ${BUNDLED_VERSION} (bundled), or MULE_MAVEN_PLUGIN_LOCAL_DIR=<plugin checkout>." >&2
      exit 1 ;;
  esac
  # One artifact: the plugin's modules come in as its transitive dependencies. A release already in
  # ~/.m2 is reused without a download (releases are immutable).
  if ! mvn -q org.apache.maven.plugins:maven-dependency-plugin:get \
       -Dartifact="org.mule.tools.maven:mule-maven-plugin:${VERSION}" \
       -DremoteRepositories="mulesoft-public::default::${PUBLIC_RELEASES}" >&2; then
    echo "ERROR: could not fetch mule-maven-plugin ${VERSION} from ${PUBLIC_RELEASES}." >&2
    echo "       Check that the version is released, or set MULE_MAVEN_PLUGIN_LOCAL_DIR to a plugin checkout." >&2
    exit 1
  fi
  echo "    resolved from public Nexus into ${PLUGIN_DST}"
fi

# Detect the host platform and confirm a matching binary set is bundled.
os="$(uname -s | tr '[:upper:]' '[:lower:]')"
arch="$(uname -m)"
case "${arch}" in
  arm64|aarch64) arch="arm64" ;;
  x86_64|amd64)  arch="x86_64" ;;
esac
BIN_DIR="${SKILL_DIR}/bin/${os}-${arch}"

echo "==> Verifying native binaries for ${os}-${arch}"
if [ ! -d "${BIN_DIR}" ]; then
  echo "ERROR: no bundled binaries for this platform (${os}-${arch})." >&2
  echo "       Bundled platforms: $(cd "${SKILL_DIR}/bin" && ls -1 | tr '\n' ' ')" >&2
  echo "       Rebuild from the mule-versionless repo (see SKILL.md 'Unsupported platform')." >&2
  exit 1
fi
for bin in descriptor-gen mule-ast mule-server; do
  if [ ! -x "${BIN_DIR}/${bin}" ]; then
    echo "ERROR: missing or non-executable binary: ${BIN_DIR}/${bin}" >&2
    exit 1
  fi
done
# The runtime dlopens connectors from bin/<os>-<arch>/connectors/ at deploy time (deploy-run.sh
# points MULE_CONNECTOR_DIR here). An app that declares a connector fails to deploy without it.
CONNECTOR_DIR="${BIN_DIR}/connectors"
if [ ! -d "${CONNECTOR_DIR}" ] || [ -z "$(ls -A "${CONNECTOR_DIR}" 2>/dev/null)" ]; then
  echo "WARNING: no bundled runtime connectors in ${CONNECTOR_DIR}." >&2
  echo "         Apps that declare a connector (e.g. HTTP) will fail to deploy with" >&2
  echo "         'app requires connectors not installed on this host'. Rebuild them per" >&2
  echo "         SKILL.md 'Unsupported platform'." >&2
fi

# descriptor-gen core needs no input — the cheapest end-to-end proof a binary runs on this host.
smoke="$(mktemp -d)"
trap 'rm -rf "${smoke}"' EXIT
if ! "${BIN_DIR}/descriptor-gen" core --out-dir "${smoke}" >/dev/null 2>&1; then
  echo "ERROR: '${BIN_DIR}/descriptor-gen' failed to run on this host." >&2
  echo "       Likely an OS/arch mismatch — rebuild per SKILL.md 'Unsupported platform'." >&2
  exit 1
fi

echo "==> Checking toolchain"
command -v mvn  >/dev/null 2>&1 || { echo "ERROR: mvn not found on PATH (need Maven 3.8+)." >&2; exit 1; }
command -v java >/dev/null 2>&1 || { echo "ERROR: java not found on PATH (need JDK 17)." >&2; exit 1; }

echo ""
echo "Setup complete. Binaries: ${BIN_DIR}"
echo "Next: scripts/build.sh <project-dir>"
