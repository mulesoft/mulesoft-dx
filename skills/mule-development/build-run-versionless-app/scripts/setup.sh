#!/usr/bin/env bash
#
# Copyright (c) 2026, Salesforce, Inc.
# All rights reserved.
# For full license text, see the LICENSE.txt file
#
# Part of build-run-versionless-app skill.
#
# Make mule-maven-plugin (which carries the versionless package + validator jars) resolvable by
# Maven, then verify the bundled native binaries can run. Idempotent.
#
# Resolution order for org.mule.tools.maven:mule-maven-plugin:${MULE_MAVEN_PLUGIN_VERSION}:
#   1. MULE_MAVEN_PLUGIN_LOCAL_DIR  - a local plugin checkout/build; installed into ~/.m2
#   2. already in ~/.m2             - nothing to do (e.g. a prior local `mvn install`)
#   3. public Nexus                 - fetched from repository.mulesoft.org
#   4. bundled m2-plugin/ copy      - offline fallback, only for the bundled 4.11.0-SNAPSHOT
set -euo pipefail

SKILL_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
M2_REPO="${HOME}/.m2/repository"
PLUGIN_SRC="${SKILL_DIR}/m2-plugin/org/mule/tools/maven"
PLUGIN_DST="${M2_REPO}/org/mule/tools/maven"
VERSION="${MULE_MAVEN_PLUGIN_VERSION:-4.11.0-SNAPSHOT}"
PUBLIC_REPO_BASE="https://repository.mulesoft.org/nexus/content/repositories"
case "${VERSION}" in
  *-SNAPSHOT) REMOTE_REPO="${PUBLIC_REPO_BASE}/snapshots" ;;
  *)          REMOTE_REPO="${PUBLIC_REPO_BASE}/releases" ;;
esac
MODULES="mule-artifact-tools mule-classloader-model mule-deployer mule-packager mule-maven-plugin"

plugin_in_m2() {
  ls "${PLUGIN_DST}/mule-maven-plugin/${VERSION}"/mule-maven-plugin-*.jar >/dev/null 2>&1
}

echo "==> Resolving mule-maven-plugin ${VERSION}"
if [ -n "${MULE_MAVEN_PLUGIN_LOCAL_DIR:-}" ]; then
  # Unpublished plugin: build the plugin checkout and install it into ~/.m2.
  echo "    installing local plugin build from ${MULE_MAVEN_PLUGIN_LOCAL_DIR}"
  command -v mvn >/dev/null 2>&1 || { echo "ERROR: mvn not found on PATH." >&2; exit 1; }
  (cd "${MULE_MAVEN_PLUGIN_LOCAL_DIR}" && mvn -q -DskipTests install)
  echo "    installed local build into ${PLUGIN_DST}"
elif plugin_in_m2; then
  echo "    already present in ${PLUGIN_DST}"
else
  command -v mvn >/dev/null 2>&1 || { echo "ERROR: mvn not found on PATH (need Maven 3.8+)." >&2; exit 1; }
  echo "    fetching from public Nexus ${REMOTE_REPO}"
  fetched=1
  for module in ${MODULES}; do
    if ! mvn -q org.apache.maven.plugins:maven-dependency-plugin:get \
         -Dartifact="org.mule.tools.maven:${module}:${VERSION}:pom" \
         -DremoteRepositories="mulesoft::default::${REMOTE_REPO}" >/dev/null 2>&1; then
      fetched=0; break
    fi
    # mule-artifact-tools is pom-only; the others also have a jar.
    if [ "${module}" != "mule-artifact-tools" ]; then
      mvn -q org.apache.maven.plugins:maven-dependency-plugin:get \
        -Dartifact="org.mule.tools.maven:${module}:${VERSION}:jar" \
        -DremoteRepositories="mulesoft::default::${REMOTE_REPO}" >/dev/null 2>&1 || { fetched=0; break; }
    fi
    echo "    fetched ${module}"
  done
  if [ "${fetched}" -ne 1 ]; then
    if [ "${VERSION}" = "4.11.0-SNAPSHOT" ] && [ -d "${PLUGIN_SRC}/mule-maven-plugin/${VERSION}" ]; then
      echo "WARNING: ${VERSION} is not on public Nexus yet; using the bundled copy." >&2
      for module in ${MODULES}; do
        src="${PLUGIN_SRC}/${module}/${VERSION}"
        dst="${PLUGIN_DST}/${module}/${VERSION}"
        mkdir -p "${dst}"
        cp "${src}"/*.jar "${dst}/" 2>/dev/null || true   # mule-artifact-tools is pom-only
        cp "${src}"/*.pom "${dst}/"
        echo "    installed ${module} (bundled)"
      done
    else
      echo "ERROR: could not fetch mule-maven-plugin ${VERSION} from ${REMOTE_REPO}." >&2
      echo "       Set MULE_MAVEN_PLUGIN_VERSION to a published version, or MULE_MAVEN_PLUGIN_LOCAL_DIR" >&2
      echo "       to a local plugin checkout to install it into ~/.m2." >&2
      exit 1
    fi
  fi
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
  echo "         SKILL.md 'Unsupported platform', or use skill update-runtime-binaries." >&2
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
