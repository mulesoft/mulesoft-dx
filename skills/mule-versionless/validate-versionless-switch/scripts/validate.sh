#!/usr/bin/env bash
# Runs the versionless switch validator on a Mule project or packaged app jar. Args pass through to the jar:
#   validate.sh <project-dir|app.jar> [--out <file>] [--profile strict|acb] [--include-info] [--app-id <id>] [-D<key>=<value>...]
# Exit codes: 0 switchable, 3 blockers, 1 fail closed (or no JDK), 2 usage.
#
# Both the validator jar and the capability data (versionless-core-descriptors) are pulled by
# GAV from the PUBLIC Mule Nexus release repo (served anonymously — no VPN, no credentials) and
# cached. The validator jar also embeds a copy of the capability data; this script feeds the
# published core-descriptors zip via --capabilities so the gate runs against the RELEASED
# capability set, decoupled from whatever was baked into the jar. There is NO generation
# fallback — if the artifacts are not published, the run fails.
#
# Env:
#   VERSIONLESS_NEXUS_URL      Maven repo base (default the public Mule Nexus). NEXUS_SNAPSHOTS_URL is a legacy alias.
#   VALIDATOR_VERSION          validator GAV version (default: latest release from maven-metadata).
#   CAPABILITIES_VERSION       core-descriptors GAV version (default: latest release from maven-metadata).
#   VERSIONLESS_VALIDATOR_JAR  use this local validator jar instead of Nexus.
#   VERSIONLESS_CAPABILITIES   use this local capabilities dir/zip (passed to --capabilities) instead of Nexus.
#   VERSIONLESS_SKIP_CAPABILITIES=1  do not pull/pass capabilities; use the jar's embedded data.
#   NEXUS_USERNAME/PASSWORD    only for a private mirror; the public release repo needs none.
set -euo pipefail

GROUP_PATH="org/mule/tools/versionless"
BASE="${VERSIONLESS_NEXUS_URL:-${NEXUS_SNAPSHOTS_URL:-https://repository-master.mulesoft.org/nexus/repository/public}}"
# Versions default to the LATEST RELEASE published to the Nexus — read from each GAV's
# maven-metadata.xml below (once get() exists), so the skill tracks the newest released
# core-descriptors/validator instead of a hardcoded pin. An explicit VALIDATOR_VERSION /
# CAPABILITIES_VERSION still wins; a hardcoded fallback covers an unreachable/private repo.
VALIDATOR_VERSION="${VALIDATOR_VERSION:-}"
CAPABILITIES_VERSION="${CAPABILITIES_VERSION:-}"
FALLBACK_VERSION="0.1.1"
CACHE="${XDG_CACHE_HOME:-$HOME/.cache}/mule-versionless"

sha256() { if command -v sha256sum >/dev/null; then sha256sum "$1"; else shasum -a 256 "$1"; fi | cut -d' ' -f1; }

# Credentials go through a curl config file so they never show in the process list. The public
# release repo needs none; the file is populated only when NEXUS_USERNAME is set (private mirror).
cfg="$(mktemp)"; chmod 600 "$cfg"; : > "$cfg"
trap 'rm -f "$cfg"' EXIT
if [[ -n "${NEXUS_USERNAME:-}" ]]; then
  cred="$NEXUS_USERNAME:${NEXUS_PASSWORD:-}"
  cred="${cred//\\/\\\\}"                         # curl config treats \ and " as special
  printf 'user = "%s"\n' "${cred//\"/\\\"}" >"$cfg"
fi
get() { curl -fsSL --config "$cfg" --netrc-optional --connect-timeout 10 --retry 2 "$@"; }

# latest_release <artifactId> — echo the newest RELEASE version from the GAV's maven-metadata.xml
# (<release>, falling back to <latest>). Release repos publish this, so it is how the skill pulls
# the latest released core-descriptors/validator rather than a pinned version. Prints nothing + a
# non-zero status when the metadata is unreachable, letting the caller fall back.
latest_release() {
  local art="$1" meta ver
  meta="$(mktemp)"
  if ! get --max-time 30 -o "$meta" "$BASE/$GROUP_PATH/$art/maven-metadata.xml"; then
    rm -f "$meta"
    return 1
  fi
  ver="$(sed -n 's:.*<release>\(.*\)</release>.*:\1:p' "$meta" | head -1)"
  if [[ -z "$ver" ]]; then
    ver="$(sed -n 's:.*<latest>\(.*\)</latest>.*:\1:p' "$meta" | head -1)"
  fi
  rm -f "$meta"
  [[ -n "$ver" ]] && printf '%s\n' "$ver"
}

# Resolve the version defaults now that get()/latest_release are available. Fall back to the last
# known release only if maven-metadata is unreachable, so an offline/private run still works.
if [[ -z "$VALIDATOR_VERSION" ]]; then
  VALIDATOR_VERSION="$(latest_release versionless-validator || true)"
  VALIDATOR_VERSION="${VALIDATOR_VERSION:-$FALLBACK_VERSION}"
fi
if [[ -z "$CAPABILITIES_VERSION" ]]; then
  CAPABILITIES_VERSION="$(latest_release versionless-core-descriptors || true)"
  CAPABILITIES_VERSION="${CAPABILITIES_VERSION:-$VALIDATOR_VERSION}"
fi
echo "Resolved versions: validator=$VALIDATOR_VERSION  core-descriptors(capabilities)=$CAPABILITIES_VERSION" >&2

# resolve_asset <artifactId> <ext> <version> — echoes the cached file path, downloading +
# sha-verifying when absent. A release version maps to a deterministic asset path; a -SNAPSHOT
# reads the timestamp/buildNumber from maven-metadata (internal repos only).
resolve_asset() {
  local art="$1" ext="$2" ver="$3" dir value file url sha part meta
  dir="$BASE/$GROUP_PATH/$art/$ver"
  mkdir -p "$CACHE"
  case "$ver" in
    *-SNAPSHOT)
      meta="$(mktemp)"
      if ! get --max-time 30 -o "$meta" "$dir/maven-metadata.xml"; then
        rm -f "$meta"
        file="$(ls -t "$CACHE/$art-"*".$ext" 2>/dev/null | head -1 || true)"
        if [[ -n "$file" ]]; then echo "WARNING: Nexus unreachable; using cached $file" >&2; echo "$file"; return 0; fi
        echo "ERROR: could not read $dir/maven-metadata.xml. On 401 set NEXUS_USERNAME/NEXUS_PASSWORD (or a ~/.netrc entry) and check the VPN." >&2
        return 1
      fi
      value="${ver%-SNAPSHOT}-$(sed -n 's:.*<timestamp>\(.*\)</timestamp>.*:\1:p' "$meta" | head -1)-$(sed -n 's:.*<buildNumber>\(.*\)</buildNumber>.*:\1:p' "$meta" | head -1)"
      rm -f "$meta"
      ;;
    *) value="$ver" ;;
  esac
  file="$CACHE/$art-$value.$ext"
  if [[ -f "$file" ]]; then echo "$file"; return 0; fi
  url="$dir/$art-$value.$ext"
  part="$file.part.$$"
  echo "Downloading $url" >&2
  if ! get --max-time 300 -o "$part" "$url" || ! sha="$(get --max-time 30 "$url.sha256" | tr -d '[:space:]')"; then
    rm -f "$part"
    echo "ERROR: could not download $url (or its .sha256). For a public release check the version exists at $dir/" >&2
    return 1
  fi
  if [[ -z "$sha" || "$(sha256 "$part")" != "$sha" ]]; then
    rm -f "$part"
    echo "ERROR: $url does not match its .sha256" >&2
    return 1
  fi
  mv -f "$part" "$file"
  echo "$file"
}

# Normalize a capabilities dir/zip into a directory that DIRECTLY contains bundle.json — the
# validator's --capabilities loader reads <path>/bundle.json. The published core-descriptors zip
# nests everything under a capabilities/ prefix, so unpack it and descend to the bundle.json dir.
capabilities_dir() {
  local src="$1" base work found
  if [[ -d "$src" ]]; then
    [[ -f "$src/bundle.json" ]] && { echo "$src"; return 0; }
  else
    command -v unzip >/dev/null 2>&1 || { echo "ERROR: unzip not found on PATH (needed to unpack the capabilities zip)." >&2; return 1; }
    base="$(basename "$src")"; base="${base%.zip}"
    work="$CACHE/capabilities/$base"
    rm -rf "$work"; mkdir -p "$work"
    unzip -oq "$src" -d "$work" || { echo "ERROR: could not unpack capabilities zip $src" >&2; return 1; }
    src="$work"
  fi
  found="$(find "$src" -name bundle.json -type f 2>/dev/null | head -1 || true)"
  [[ -n "$found" ]] || { echo "ERROR: no bundle.json found under capabilities source $1" >&2; return 1; }
  dirname "$found"
}

java_major() {
  "$1" -version 2>&1 | awk -F'"' '/version/{print $2}' | awk -F. '{print ($1=="1")?$2:$1}' | head -1
}

# The PATH java can be a wrapper stub on some corporate machines, so try it last.
candidates=()
[[ -n "${JAVA_HOME:-}" ]] && candidates+=("$JAVA_HOME/bin/java")
if [[ -x /usr/libexec/java_home ]] && home="$(/usr/libexec/java_home -v 17+ 2>/dev/null)"; then
  candidates+=("$home/bin/java")
fi
candidates+=(
  /opt/homebrew/opt/openjdk@17/bin/java
  /usr/local/opt/openjdk@17/bin/java
  /usr/lib/jvm/java-17-openjdk/bin/java
  /usr/lib/jvm/temurin-17-jdk/bin/java
)
command -v java >/dev/null 2>&1 && candidates+=("$(command -v java)")

java_bin=""
for c in "${candidates[@]}"; do
  if [[ -x "$c" ]] && major="$(java_major "$c")" && [[ "$major" =~ ^[0-9]+$ ]] && ((major >= 17)); then
    java_bin="$c"
    break
  fi
done
if [[ -z "$java_bin" ]]; then
  echo "ERROR: no JDK 17+ found. Set JAVA_HOME to a JDK 17+ install, or install one" >&2
  echo "       (macOS: 'brew install openjdk@17'; Linux: a temurin/openjdk 17 package)." >&2
  exit 1
fi

# Resolve the validator jar (local override or Nexus by GAV).
if [[ -n "${VERSIONLESS_VALIDATOR_JAR:-}" ]]; then
  jar="$VERSIONLESS_VALIDATOR_JAR"
  [[ -f "$jar" ]] || { echo "ERROR: validator jar not found at $jar" >&2; exit 1; }
else
  jar="$(resolve_asset versionless-validator jar "$VALIDATOR_VERSION")" || exit 1
fi

# Resolve the capability data: local override, skip (use embedded), or the published zip.
cap_args=()
if [[ -n "${VERSIONLESS_CAPABILITIES:-}" ]]; then
  [[ -e "$VERSIONLESS_CAPABILITIES" ]] || { echo "ERROR: VERSIONLESS_CAPABILITIES not found: $VERSIONLESS_CAPABILITIES" >&2; exit 1; }
  capdir="$(capabilities_dir "$VERSIONLESS_CAPABILITIES")" || exit 1
  cap_args=(--capabilities "$capdir")
elif [[ "${VERSIONLESS_SKIP_CAPABILITIES:-}" == 1 ]]; then
  : # use the validator jar's embedded capability data
else
  cap="$(resolve_asset versionless-core-descriptors zip "$CAPABILITIES_VERSION")" || exit 1
  capdir="$(capabilities_dir "$cap")" || exit 1
  cap_args=(--capabilities "$capdir")
fi

# The CLI takes the project/jar as args[0] (positional) and parses options from args[1]; so
# --capabilities must come AFTER the target. Leave -h/--help/no-arg to the jar's own usage path.
# ${cap_args[@]+...} guards the empty-array expansion under bash's `set -u`.
if [[ $# -ge 1 && "$1" != "-h" && "$1" != "--help" ]]; then
  target="$1"; shift
  exec "$java_bin" -jar "$jar" "$target" ${cap_args[@]+"${cap_args[@]}"} "$@"
else
  exec "$java_bin" -jar "$jar" "$@"
fi
