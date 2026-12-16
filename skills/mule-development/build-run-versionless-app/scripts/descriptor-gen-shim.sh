#!/usr/bin/env bash
#
# Copyright (c) 2026, Salesforce, Inc.
# All rights reserved.
# For full license text, see the LICENSE.txt file
#
# Part of build-run-versionless-app skill.
#
# Stand-in for `descriptor-gen` that build.sh hands the mule-maven-plugin as -DdescriptorGenBinary, so the
# build takes descriptors from where they are published instead of generating them:
#
#   core --out-dir <dir>
#       The plugin stages the Mule Core descriptor this way. Copy extension-model.json + dsl.json +
#       schema.xsd from versionless-core-descriptors (public Nexus; capabilities/extensions/mule/).
#       runtime-tools 0.1.1 has no `core` subcommand, so this is also what keeps the build working.
#
#   generate --extension-model <dir>/extension-model.json --out-dir <dir>
#       The plugin has just fetched the connector bundle from Anypoint Exchange (through Maven, so it
#       sits in the local repository) and staged only its extension model. Connector bundles ship
#       their own dsl.json + schema.xsd, so copy those from the bundle whose
#       META-INF/mule-artifact/extension-model.json is byte-identical to the staged one. Only when no
#       such bundle ships them does it run the real descriptor-gen.
#
#   anything else
#       Run the real descriptor-gen unchanged.
#
# Remove this once the plugin reads versionless-core-descriptors and the bundle sidecars itself.
#
# Env (set by build.sh):
#   CORE_DESCRIPTORS_DIR   unpacked core-descriptors dir (contains capabilities/).
#   DESCRIPTOR_GEN_REAL    path to the real descriptor-gen binary.
#   MAVEN_LOCAL_REPO       local Maven repository the plugin resolves into (default ~/.m2/repository).
set -euo pipefail

real() { exec "${DESCRIPTOR_GEN_REAL:?DESCRIPTOR_GEN_REAL is unset (run through scripts/build.sh)}" "$@"; }

# Parse --flag value pairs into ext_model / out_dir; anything unexpected means "not ours".
parse() {
  ext_model=""; out_dir=""
  while [ $# -gt 0 ]; do
    case "$1" in
      --out-dir) out_dir="${2:-}"; shift 2 ;;
      --extension-model) ext_model="${2:-}"; shift 2 ;;
      *) return 1 ;;
    esac
  done
}

case "${1:-}" in
  core)
    shift
    parse "$@" && [ -n "${out_dir}" ] && [ -z "${ext_model}" ] \
      || { echo "descriptor-gen-shim: usage: core --out-dir <dir>" >&2; exit 2; }
    src="${CORE_DESCRIPTORS_DIR:?CORE_DESCRIPTORS_DIR is unset (run through scripts/build.sh)}/capabilities/extensions/mule"
    mkdir -p "${out_dir}"
    for f in extension-model.json dsl.json schema.xsd; do
      [ -f "${src}/${f}" ] || { echo "descriptor-gen-shim: ${src}/${f} missing from core-descriptors" >&2; exit 1; }
      cp "${src}/${f}" "${out_dir}/${f}"
    done
    echo "descriptor-gen-shim: Mule Core descriptor from versionless-core-descriptors (${CORE_DESCRIPTORS_DIR})"
    exit 0 ;;
  generate)
    parse "${@:2}" && [ -n "${ext_model}" ] && [ -n "${out_dir}" ] && [ -f "${ext_model}" ] || real "$@"
    # The plugin stages each connector under connector-schemas/<artifactId>/, so the folder name is the
    # artifactId; the bundle is <artifactId>-<version>-connector-versionless.zip somewhere in the local repo.
    artifact="$(basename "$(dirname "${ext_model}")")"
    repo="${MAVEN_LOCAL_REPO:-$HOME/.m2/repository}"
    tmp="$(mktemp -d "${TMPDIR:-/tmp}/dgshim.XXXXXX")"; trap 'rm -rf "${tmp}"' EXIT
    while IFS= read -r zip; do
      rm -rf "${tmp:?}"/*
      unzip -q -o "${zip}" 'META-INF/mule-artifact/extension-model.json' 'META-INF/mule-artifact/dsl.json' \
        'META-INF/mule-artifact/schema.xsd' extension-model.json dsl.json schema.xsd -d "${tmp}" 2>/dev/null || true
      # Same lookup as the plugin: the META-INF/mule-artifact/ layout wins over a root-level copy.
      d="${tmp}/META-INF/mule-artifact"; [ -f "${d}/extension-model.json" ] || d="${tmp}"
      if [ -f "${d}/extension-model.json" ] && cmp -s "${d}/extension-model.json" "${ext_model}" \
         && [ -f "${d}/dsl.json" ] && [ -f "${d}/schema.xsd" ]; then
        mkdir -p "${out_dir}"
        cp "${d}/dsl.json" "${d}/schema.xsd" "${out_dir}/"
        echo "descriptor-gen-shim: ${artifact} dsl.json + schema.xsd from its connector bundle (${zip#"${repo}"/})"
        exit 0
      fi
    done < <(find "${repo}" -path "*/${artifact}/*" -name "${artifact}-*-connector-versionless.zip" -type f 2>/dev/null)
    echo "descriptor-gen-shim: no ${artifact} bundle with shipped dsl.json/schema.xsd in ${repo}; generating them" >&2
    rm -rf "${tmp}"; trap - EXIT
    real "$@" ;;
  *)
    real "$@" ;;
esac
