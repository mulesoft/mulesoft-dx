#!/usr/bin/env bash
# Runs the versionless switch validator on a Mule project or packaged app jar. Args pass through to the jar:
#   validate.sh <project-dir|app.jar> [--out <file>] [--profile strict|acb] [--include-info] [--app-id <id>] [-D<key>=<value>...]
# Exit codes: 0 switchable (or already versionless: nothing to validate), 3 blockers, 1 fail closed (or no JDK), 2 usage.
set -euo pipefail

# A project dir whose pom already has <packaging>mule-application-versionless</packaging> is already versionless:
# say so and stop (exit 0, no report) instead of validating a classic-to-versionless switch that already happened.
if [[ -n "${1:-}" && -f "$1/pom.xml" ]] && grep -q '<packaging>[[:space:]]*mule-application-versionless[[:space:]]*</packaging>' "$1/pom.xml"; then
  echo "ALREADY VERSIONLESS: $1/pom.xml has packaging mule-application-versionless. Nothing to validate; no report written."
  exit 0
fi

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

fetch_jar() {
  local rc=0 jar
  jar="$(fetch_release_jar)" || rc=$?
  if ((rc == 0)); then echo "$jar"; return 0; fi
  if ((rc == 2)); then
    if [[ -n "${VERSIONLESS_VALIDATOR_VERSION:-}" ]]; then return 1; fi
    # No release listed (none published yet), or public Nexus is unreachable.
    # Newest cached release by VERSION (not file time).
    jar="$(ls "$cache/$artifact"-[0-9]*.[0-9]*.[0-9]*.jar 2>/dev/null | grep -Ev -- '\.part\.' | sort -V | tail -1 || true)"
    if [[ -n "$jar" ]]; then
      echo "WARNING: could not read $dir/maven-metadata.xml; using the cached $jar" >&2
      echo "$jar"; return 0
    fi
    echo "ERROR: could not read $dir/maven-metadata.xml and no cached validator jar exists." >&2
    echo "       Check network access to $repo, or set VERSIONLESS_VALIDATOR_JAR to a local jar." >&2
    return 1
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
# Windows (Git Bash): common JDK install roots, newest first.
for root in "/c/Program Files/Eclipse Adoptium" "/c/Program Files/Java" "/c/Program Files/Microsoft" \
            "/c/Program Files/Amazon Corretto" "/c/Program Files/Zulu"; do
  [[ -d "$root" ]] || continue
  while IFS= read -r d; do candidates+=("$d/bin/java"); done < <(ls -d "$root"/*jdk*17* "$root"/*jdk*[2-9][0-9]* 2>/dev/null | sort -rV)
done
command -v java >/dev/null 2>&1 && candidates+=("$(command -v java)")

java_bin=""
for c in "${candidates[@]}"; do
  # -x on Windows can miss java.exe (no extension); accept either.
  if { [[ -x "$c" ]] || [[ -x "$c.exe" ]]; } && major="$(java_major "$c")" && [[ "$major" =~ ^[0-9]+$ ]] && ((major >= 17)); then
    java_bin="$c"
    break
  fi
done
if [[ -z "$java_bin" ]]; then
  echo "ERROR: no JDK 17+ found. Set JAVA_HOME to a JDK 17+ install, or install one" >&2
  echo "       (macOS: 'brew install openjdk@17'; Linux: a temurin/openjdk 17 package;" >&2
  echo "       Windows: 'winget install EclipseAdoptium.Temurin.17.JDK', then reopen the shell)." >&2
  echo "       Windows also needs bash on PATH to run this script (Git for Windows or WSL); PowerShell can launch it." >&2
  exit 1
fi
if [[ -n "${VERSIONLESS_VALIDATOR_JAR:-}" ]]; then
  jar="$VERSIONLESS_VALIDATOR_JAR"
  [[ -f "$jar" ]] || { echo "ERROR: validator jar not found at $jar" >&2; exit 1; }
else
  jar="$(fetch_jar)" || exit 1
fi

# Publish the runtime-provided module list (APIkit, validation, json-logger, ...) from the jar to
#   <cache>/capabilities/runtime/runtime-provided.json
# so the switch can drop those dependencies from pom.xml without writing them to project-manifest.json.
# Best effort: a failure here never blocks validation (the switch then warns and uses a built-in fallback).
extract_runtime_provided() {
  local dst="$cache/capabilities/runtime" tmp
  mkdir -p "$dst" 2>/dev/null || return 0
  tmp="$dst/runtime-provided.json.$$"
  if command -v unzip >/dev/null 2>&1; then
    unzip -p "$jar" capabilities/runtime/runtime-provided.json >"$tmp" 2>/dev/null || true
  else
    ( cd "$dst" && "$(dirname "$java_bin")/jar" xf "$jar" capabilities/runtime/runtime-provided.json 2>/dev/null \
        && mv -f capabilities/runtime/runtime-provided.json "$tmp" && rm -rf capabilities ) 2>/dev/null || true
  fi
  if [[ -s "$tmp" ]]; then mv -f "$tmp" "$dst/runtime-provided.json"; else rm -f "$tmp"; fi
  return 0
}
extract_runtime_provided

# The report NAME is the validator jar's own default (<name>-versionless-validation-report.json). Only for a
# project dir do we redirect the LOCATION to <project>/target/ (git-ignored, and skipped by the staged switch)
# so a read-only pre-check leaves no untracked file in the source tree. A jar's report goes next to the jar,
# which is the jar's own default, so nothing is passed. An explicit --out always wins.
args=("$@")
has_out=0
for a in "${args[@]}"; do [[ "$a" == "--out" || "$a" == --out=* ]] && has_out=1; done
if ((has_out == 0)) && [[ -n "${args[0]:-}" && -d "${args[0]}" ]]; then
  proj="$(cd "${args[0]}" && pwd)"
  mkdir -p "$proj/target"
  args+=(--out "$proj/target/$(basename "$proj")-versionless-validation-report.json")
fi

exec "$java_bin" -jar "$jar" "${args[@]}"
