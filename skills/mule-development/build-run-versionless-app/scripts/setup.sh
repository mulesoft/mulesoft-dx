#!/usr/bin/env bash
#
# Copyright (c) 2026, Salesforce, Inc.
# All rights reserved.
# For full license text, see the LICENSE.txt file
#
# Part of build-run-versionless-app skill.
#
# Make mule-maven-plugin resolvable by Maven (public Nexus release, or the bundled snapshot), then pull the
# build-time native tools (descriptor-gen, mule-ast) from the internal Nexus (not on public Nexus). Idempotent.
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
echo "  plugin:         ~/.m2 (mule-maven-plugin ${VERSION})"
echo "  descriptor-gen: ${DGEN}"
echo "  mule-ast:       ${MAST}"
echo "Next: scripts/build.sh <project-dir>"
