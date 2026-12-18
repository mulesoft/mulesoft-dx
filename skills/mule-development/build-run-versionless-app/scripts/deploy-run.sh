#!/usr/bin/env bash
#
# Copyright (c) 2026, Salesforce, Inc.
# All rights reserved.
# For full license text, see the LICENSE.txt file
#
# Part of build-run-versionless-app skill.
#
# Drive the bundled mule-server runtime: start it, deploy a packaged jar, invoke a flow,
# list, or undeploy. The server reads only META-INF/mule-artifact/artifact.ast from the jar.
#
# Subcommands:
#   start                         start mule-server in the background (control :9090, app :8081)
#   stop                          stop a mule-server started by `start`
#   deploy <jar>                  POST /apps {"name": <app>, "path": <abs jar>} — one route per http:listener
#   run <app>/<path> [body]       POST http://:8081/<path> for app <app> (adds x-muleversionless-appname)
#   list                          GET /apps
#   undeploy <app>                DELETE /apps/<app>
#
# Env: MULE_CONTROL_PORT (9090), MULE_APP_PORT (8081) are honored by both this script and the server.
#      MULE_CONNECTOR_DIR — the directory under which the runtime resolves a declared connector on
#      demand as <dir>/<groupId>/<artifactId>/ (it reads that dir's connector-metadata.json and the
#      one dylib in it; a dylib sitting flat in <dir> is ignored). If unset, this script points the
#      server at the resolved tools cache's connectors/ dir so a versionless app that declares
#      connectors (e.g. http) deploys offline. The runtime's own default is /opt/mule/connectors,
#      which the skill does not populate — hence this override.
#      MULE_MAX_PAYLOAD_BYTES — the server aborts at start if unset (the image supplies its default),
#      so `start` defaults it to 1 MiB when the caller hasn't.
set -euo pipefail

SKILL_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# mule-server + the runtime http connector dylib are NOT checked in; they ship in the published
# versionless-runtime-tools ZIP, which the cross-publish lane builds for linux AND darwin (windows is
# a tracked follow-up) — see mule-versionless scripts/pipeline/sfci/package-runtime-tools-cross.sh.
# So setup.sh -> resolve-runtime-tools.sh lands a per-host mule-server + connectors/<groupId>/<artifactId>/
# in the cache on a Mac too; this script locates that mule-server in the cache, not a bundled bin/.
# The published 0.1.1 server fully supports the standalone-jar deploy the `deploy` subcommand sends
# ({name,path:<jar>}): start -> deploy -> run is green against it. One gotcha: the runtime opens the
# artifact with openat(O_DIRECTORY|O_NOFOLLOW) on every path component and refuses symlinked ones, so
# the jar path must be physical (e.g. /private/tmp, not /tmp, on macOS) — `deploy` resolves it with pwd -P.
TOOLS_CACHE="${XDG_CACHE_HOME:-$HOME/.cache}/mule-versionless/build-run-tools"
SERVER="$(find "${TOOLS_CACHE}" -type f -name mule-server 2>/dev/null | head -1 || true)"
# The runtime resolves a declared connector at deploy time as <dir>/<groupId>/<artifactId>/, so
# MULE_CONNECTOR_DIR must be the cache's top-level connectors/ dir that holds that GAV tree — it is
# a sibling of bin/, NOT bin/connectors. Honor a caller-provided MULE_CONNECTOR_DIR; otherwise find
# the resolved connectors/ dir in the tools cache.
CONNECTOR_DIR="${MULE_CONNECTOR_DIR:-}"
if [ -z "${CONNECTOR_DIR}" ]; then
  CONNECTOR_DIR="$(find "${TOOLS_CACHE}" -type d -name connectors 2>/dev/null | head -1 || true)"
fi
CONTROL_PORT="${MULE_CONTROL_PORT:-9090}"
APP_PORT="${MULE_APP_PORT:-8081}"
CONTROL="http://127.0.0.1:${CONTROL_PORT}"
PIDFILE="${TMPDIR:-/tmp}/mule-server-${CONTROL_PORT}.pid"
LOGFILE="${TMPDIR:-/tmp}/mule-server-${CONTROL_PORT}.log"

cmd="${1:-}"; shift || true

case "${cmd}" in
  start)
    if [ -f "${PIDFILE}" ] && kill -0 "$(cat "${PIDFILE}")" 2>/dev/null; then
      echo "mule-server already running (pid $(cat "${PIDFILE}"))."; exit 0
    fi
    if [ -z "${SERVER}" ] || [ ! -x "${SERVER}" ]; then
      echo "ERROR: no mule-server in ${TOOLS_CACHE}." >&2
      echo "       Run setup.sh first — it resolves this host's versionless-runtime-tools ZIP," >&2
      echo "       which ships mule-server + connectors for linux and darwin. Or set" >&2
      echo "       RUNTIME_TOOLS_ZIP to a local runtime-tools ZIP / a locally built mule-server." >&2
      exit 1
    fi
    MULE_CONTROL_PORT="${CONTROL_PORT}" MULE_APP_PORT="${APP_PORT}" MULE_CONNECTOR_DIR="${CONNECTOR_DIR}" \
      MULE_MAX_PAYLOAD_BYTES="${MULE_MAX_PAYLOAD_BYTES:-1048576}" \
      "${SERVER}" >"${LOGFILE}" 2>&1 &
    echo $! > "${PIDFILE}"
    # Poll /health rather than sleep — the server binds in well under a second, but be robust.
    for _ in $(seq 1 20); do
      if curl -fsS "${CONTROL}/health" >/dev/null 2>&1; then
        echo "mule-server up (pid $(cat "${PIDFILE}"))  control :${CONTROL_PORT}  app :${APP_PORT}"
        echo "connectors: ${CONNECTOR_DIR}"
        echo "log: ${LOGFILE}"; exit 0
      fi
      sleep 0.25
    done
    echo "ERROR: mule-server did not become healthy; see ${LOGFILE}" >&2
    cat "${LOGFILE}" >&2; exit 1
    ;;
  stop)
    if [ -f "${PIDFILE}" ]; then
      kill "$(cat "${PIDFILE}")" 2>/dev/null || true; rm -f "${PIDFILE}"; echo "stopped."
    else
      echo "no pidfile; nothing to stop."
    fi
    ;;
  deploy)
    # Resolve to a PHYSICAL absolute path (pwd -P): the runtime opens the artifact with
    # openat(O_DIRECTORY|O_NOFOLLOW) per component and rejects symlinks, so a jar reached through a
    # symlinked directory (e.g. /tmp -> private/tmp on macOS) would 400 with ENOTDIR.
    jar="$(cd "$(dirname "${1:?usage: deploy <jar>}")" && pwd -P)/$(basename "${1}")"
    # The control API requires a name (serde has no default); derive it from the jar. It names the
    # app for GET/DELETE /apps/<name>, independent of routing (routes come from http:listener paths).
    app="$(basename "${jar}")"; app="${app%.*}"
    curl -fsS -XPOST "${CONTROL}/apps" -H 'content-type: application/json' \
      -d "{\"name\":\"${app}\",\"path\":\"${jar}\"}"
    echo
    ;;
  run)
    route="${1:?usage: run <app>/<path> [body]}"; body="${2:-{\}}"
    # The app server (runtime/server/src/server/app.rs) picks the app from the
    # x-muleversionless-appname header and the route from the listener PATH within
    # that app — the path carries no app prefix. Split "<app>/<path>": the first
    # segment names the app (the header), the rest is the listener path.
    appname="${route%%/*}"
    listener_path="${route#*/}"
    curl -fsS -XPOST "http://127.0.0.1:${APP_PORT}/${listener_path}" \
      -H 'content-type: application/json' \
      -H "x-muleversionless-appname: ${appname}" \
      -d "${body}"
    echo
    ;;
  list)
    curl -fsS "${CONTROL}/apps"; echo
    ;;
  undeploy)
    curl -fsS -XDELETE "${CONTROL}/apps/${1:?usage: undeploy <app>}"; echo
    ;;
  *)
    echo "usage: deploy-run.sh {start|stop|deploy <jar>|run <app>/<path> [body]|list|undeploy <app>}" >&2
    exit 1
    ;;
esac
