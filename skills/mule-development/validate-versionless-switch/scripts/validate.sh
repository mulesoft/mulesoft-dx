#!/usr/bin/env bash
# Runs the versionless switch validator on a Mule project or packaged app jar. Args pass through to the jar:
#   validate.sh <project-dir|app.jar> [--out <file>] [--profile strict|acb] [--include-info] [--app-id <id>] [-D<key>=<value>...]
# Exit codes: 0 switchable, 3 blockers, 1 fail closed (or no JDK), 2 usage.
set -euo pipefail

# The validator jar ships with mule-maven-plugin (classifier "validator") on the public MuleSoft Nexus.
# Override the version/classifier with MULE_MAVEN_PLUGIN_VERSION / VALIDATOR_CLASSIFIER.
# Unpublished build: `mvn install` the plugin checkout (jar lands in ~/.m2 and is found first), or set
# VERSIONLESS_VALIDATOR_JAR to a jar path.
version="${MULE_MAVEN_PLUGIN_VERSION:-4.11.0-SNAPSHOT}"
classifier="${VALIDATOR_CLASSIFIER:-validator}"
base="https://repository.mulesoft.org/nexus/content/repositories"
case "$version" in *-SNAPSHOT) repo="$base/snapshots" ;; *) repo="$base/releases" ;; esac
m2="${MAVEN_REPO_LOCAL:-$HOME/.m2/repository}"

# Prints the path of the validator jar in the local Maven repository, fetching it from public Nexus when absent.
# -U makes Maven re-check snapshots, so a newly published build is picked up.
fetch_jar() {
  local artifact="org.mule.tools.maven:mule-maven-plugin:$version:jar:$classifier" dir
  command -v mvn >/dev/null 2>&1 || { echo "ERROR: mvn not found on PATH (needed to fetch the validator jar)." >&2; return 1; }
  if ! mvn -q -U org.apache.maven.plugins:maven-dependency-plugin:get \
       -Dartifact="$artifact" -DremoteRepositories="mulesoft::default::$repo" >&2; then
    echo "ERROR: could not resolve $artifact from $repo." >&2
    echo "       Check network access and that this version is published, or set MULE_MAVEN_PLUGIN_VERSION," >&2
    echo "       install a local plugin build with 'mvn install', or set VERSIONLESS_VALIDATOR_JAR." >&2
    return 1
  fi
  dir="$m2/org/mule/tools/maven/mule-maven-plugin/$version"
  ls -t "$dir"/mule-maven-plugin-*-"$classifier".jar 2>/dev/null | head -1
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

exec "$java_bin" -jar "$jar" "$@"
