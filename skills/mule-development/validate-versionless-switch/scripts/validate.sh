#!/usr/bin/env bash
# Runs the versionless switch validator on a Mule project or packaged app jar. Args pass through to the jar:
#   validate.sh <project-dir|app.jar> [--out <file>] [--profile strict|acb] [--include-info] [--app-id <id>] [-D<key>=<value>...]
# Exit codes: 0 switchable, 3 blockers, 1 fail closed (or no JDK), 2 usage.
set -euo pipefail

# The validator is its own artifact, org.mule.tools.versionless:versionless-validator, released from mule-versionless
# (release/<x.y.z> branch builds) to the public MuleSoft Nexus. It is not part of mule-maven-plugin.
#   VERSIONLESS_VALIDATOR_VERSION  pin a released version (default: the newest release on public Nexus)
#   VERSIONLESS_VALIDATOR_REPO     releases repository base URL (default: public MuleSoft releases)
#   VERSIONLESS_VALIDATOR_JAR      run this local jar and skip Nexus
group_path="org/mule/tools/versionless"
artifact="versionless-validator"
repo="${VERSIONLESS_VALIDATOR_REPO:-https://repository.mulesoft.org/nexus/content/repositories/releases}"
dir="$repo/$group_path/$artifact"
cache="${XDG_CACHE_HOME:-$HOME/.cache}/mule-versionless"

sha1() { if command -v sha1sum >/dev/null; then sha1sum "$1"; else shasum -a 1 "$1"; fi | cut -d' ' -f1; }
sha256() { if command -v sha256sum >/dev/null; then sha256sum "$1"; else shasum -a 256 "$1"; fi | cut -d' ' -f1; }

# Prints the path of the released validator jar, downloading it into the cache the first time.
# Releases are immutable, so a cached jar of the same version is reused without a download.
fetch_release_jar() {
  local version="${VERSIONLESS_VALIDATOR_VERSION:-}" meta jar url part sum
  mkdir -p "$cache"
  if [[ -z "$version" ]]; then
    meta="$(curl -fsSL --connect-timeout 10 --retry 2 --max-time 30 "$dir/maven-metadata.xml" 2>/dev/null)" || return 2
    version="$(printf '%s\n' "$meta" | sed -n 's:.*<release>\(.*\)</release>.*:\1:p' | head -1)"
    [[ -n "$version" ]] || return 2
  fi
  jar="$cache/$artifact-$version.jar"
  [[ -f "$jar" ]] && { echo "$jar"; return 0; }

  url="$dir/$version/$artifact-$version.jar"
  part="$jar.part.$$"
  trap 'rm -f "${part:-}"; trap - RETURN' RETURN
  echo "Downloading validator $version from $url" >&2
  if ! curl -fsSL --connect-timeout 10 --retry 2 --max-time 300 -o "$part" "$url" \
     || ! sum="$(curl -fsSL --connect-timeout 10 --max-time 30 "$url.sha1" | tr -d '[:space:]')"; then
    echo "ERROR: could not download $url (or its .sha1)" >&2
    return 1
  fi
  if [[ "$(sha1 "$part")" != "${sum:0:40}" ]]; then
    echo "ERROR: $url does not match its .sha1" >&2
    return 1
  fi
  mv -f "$part" "$jar"
  echo "$jar"
}

# TODO: remove this fallback (and fetch_internal_snapshot) once the first versionless-validator release is on
# public Nexus (mule-versionless PR #703 release flow). Until then the only build is the master snapshot on the
# internal Nexus, which needs NEXUS_USERNAME/NEXUS_PASSWORD (or ~/.netrc) and the VPN.
fetch_internal_snapshot() {
  local version=0.0.1-SNAPSHOT cfg meta value jar url part sum cred old
  local sdir="https://nexus-proxy.repo.local.sfdc.net/nexus/content/repositories/snapshots/$group_path/$artifact/$version"
  mkdir -p "$cache"
  # Credentials go through a curl config file so they do not show in the process list.
  cfg="$(mktemp)" meta="$(mktemp)" part=""
  trap 'rm -f "${cfg:-}" "${meta:-}" "${part:-}"; trap - RETURN' RETURN
  if [[ -n "${NEXUS_USERNAME:-}" ]]; then
    cred="$NEXUS_USERNAME:${NEXUS_PASSWORD:-}"
    cred="${cred//\\/\\\\}"
    printf 'user = "%s"\n' "${cred//\"/\\\"}" >"$cfg"
  fi
  get() { curl -fsSL --config "$cfg" --netrc-optional --connect-timeout 10 --retry 2 "$@"; }
  if ! get --max-time 30 -o "$meta" "$sdir/maven-metadata.xml"; then
    echo "ERROR: could not read $sdir/maven-metadata.xml. On 401, set NEXUS_USERNAME and NEXUS_PASSWORD (or a" >&2
    echo "       ~/.netrc entry); otherwise check the VPN. Or set VERSIONLESS_VALIDATOR_JAR to a local jar." >&2
    return 1
  fi
  value="${version%-SNAPSHOT}-$(sed -n 's:.*<timestamp>\(.*\)</timestamp>.*:\1:p' "$meta" | head -1)-$(sed -n 's:.*<buildNumber>\(.*\)</buildNumber>.*:\1:p' "$meta" | head -1)"
  jar="$cache/$artifact-$value.jar"
  [[ -f "$jar" ]] && { echo "$jar"; return 0; }
  url="$sdir/$artifact-$value.jar"
  part="$jar.part.$$"
  echo "Downloading the internal validator snapshot (~12 MB) from $url" >&2
  if ! get --max-time 300 -o "$part" "$url" || ! sum="$(get --max-time 30 "$url.sha256" | tr -d '[:space:]')"; then
    echo "ERROR: could not download $url" >&2
    return 1
  fi
  [[ "$(sha256 "$part")" == "$sum" ]] || { echo "ERROR: $url does not match its .sha256" >&2; return 1; }
  mv -f "$part" "$jar"
  # Keep only the newest snapshot; released jars in the cache are left alone.
  for old in "$cache/$artifact-${version%-SNAPSHOT}"-*.jar; do
    [[ "$old" == "$jar" ]] || rm -f "$old"
  done
  echo "$jar"
}

fetch_jar() {
  local rc=0 jar
  jar="$(fetch_release_jar)" || rc=$?
  if ((rc == 0)); then echo "$jar"; return 0; fi
  if ((rc == 2)); then
    if [[ -n "${VERSIONLESS_VALIDATOR_VERSION:-}" ]]; then return 1; fi
    # No release listed (none published yet), or public Nexus is unreachable.
    jar="$(ls -t "$cache/$artifact"-[0-9]*.[0-9]*.[0-9]*.jar 2>/dev/null | grep -Ev -- '-[0-9]{8}\.[0-9]{6}-[0-9]+\.jar$|\.part\.' | head -1 || true)"
    if [[ -n "$jar" ]]; then
      echo "WARNING: could not read $dir/maven-metadata.xml; using the cached $jar" >&2
      echo "$jar"; return 0
    fi
    echo "WARNING: no $artifact release found at $dir; falling back to the internal Nexus snapshot." >&2
    fetch_internal_snapshot
    return
  fi
  return 1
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
if [[ -n "${VERSIONLESS_VALIDATOR_JAR:-}" ]]; then
  jar="$VERSIONLESS_VALIDATOR_JAR"
  [[ -f "$jar" ]] || { echo "ERROR: validator jar not found at $jar" >&2; exit 1; }
else
  jar="$(fetch_jar)" || exit 1
fi

# Default report location: for a project dir, write under <project>/target/ (git-ignored, and skipped by the
# staged switch) so a read-only pre-check does not leave an untracked file in the source tree. For a jar the
# validator's own default (next to the jar) is kept. An explicit --out always wins.
args=("$@")
has_out=0
for a in "${args[@]}"; do [[ "$a" == "--out" || "$a" == --out=* ]] && has_out=1; done
if ((has_out == 0)) && [[ -n "${args[0]:-}" && -d "${args[0]}" ]]; then
  proj="$(cd "${args[0]}" && pwd)"
  mkdir -p "$proj/target"
  args+=(--out "$proj/target/$(basename "$proj")-versionless-switch-report.json")
fi

exec "$java_bin" -jar "$jar" "${args[@]}"
