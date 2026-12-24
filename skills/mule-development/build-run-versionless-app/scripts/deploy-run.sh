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
#   deploy <jar> [name]           POST /apps {"name","path"} — registers one route per flow. name defaults
#                                 to the jar's file stem, sanitized to A-Za-z0-9._- (max 128)
#   run <app> <path> [body]       POST http://:8081<path> with an optional JSON body and the
#                                 x-muleversionless-appname: <app> header. <app> is the deployed name
#                                 (the "name" in the deploy response); <path> is the route to hit — the
#                                 HTTP listener path (e.g. /hello, /api/books), as in classic Mule,
#                                 NOT /<app>/<flow>. Take it from the deploy response's routes[].
#   list                          GET /apps
#   undeploy <app>                DELETE /apps/<app>
#
# Env: MULE_CONTROL_PORT (9090), MULE_APP_PORT (8081) are honored by both this script and the server.
#      MULE_CONNECTOR_DIR — where the runtime dlopens connector libraries from. If unset, this
#      script uses the connectors/ dir next to the mule-server it found in the tools cache. The
#      runtime's own default is /opt/mule/connectors, which the skill does not populate.
#      MULE_MAX_PAYLOAD_BYTES (1048576) defaults to the runtime image's value; the bare binary refuses
#      to start without it. MULE_RESTRICT_LOOPBACK defaults to false locally, so apps can call a local
#      mock or their own listener on localhost as in classic Mule; export MULE_RESTRICT_LOOPBACK=true
#      to block outbound HTTP/CPS calls to loopback addresses, as the runtime image does.
set -euo pipefail

SKILL_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# mule-server + the runtime connector libraries are NOT checked in; they come in the
# runtime-tools ZIP that setup.sh pulls (linux-amd64, and darwin-arm64 since 0.1.1; other
# classifiers may carry only descriptor-gen + mule-ast). This script therefore locates
# mule-server in the Nexus-tools cache, not a bundled bin/.
TOOLS_CACHE="${XDG_CACHE_HOME:-$HOME/.cache}/mule-versionless/build-run-tools"
SERVER="$(find "${TOOLS_CACHE}" -type f -name mule-server 2>/dev/null | head -1 || true)"
# The runtime dlopens connectors from this dir at deploy time. Honor a caller-provided
# MULE_CONNECTOR_DIR; otherwise use the connectors/ dir alongside the resolved server, if any.
CONNECTOR_DIR="${MULE_CONNECTOR_DIR:-}"
if [ -z "${CONNECTOR_DIR}" ] && [ -n "${SERVER}" ]; then
  # The runtime-tools ZIP puts connectors/ next to bin/ (bin/mule-server, connectors/...).
  for d in "$(dirname "${SERVER}")/../connectors" "$(dirname "${SERVER}")/connectors"; do
    if [ -d "${d}" ]; then CONNECTOR_DIR="$(cd "${d}" && pwd)"; break; fi
  done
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
      echo "       deploy/run needs runtime-tools that ship mule-server + connector libs" >&2
      echo "       (linux-amd64, darwin-arm64); this host's classifier ships only the build tools." >&2
      echo "       Run on one of those, or point MULE_CONNECTOR_DIR + a locally built mule-server." >&2
      echo "       The 'until the build' path (setup.sh -> build.sh) does not need this." >&2
      exit 1
    fi
    MULE_CONTROL_PORT="${CONTROL_PORT}" MULE_APP_PORT="${APP_PORT}" MULE_CONNECTOR_DIR="${CONNECTOR_DIR}" \
      MULE_MAX_PAYLOAD_BYTES="${MULE_MAX_PAYLOAD_BYTES:-1048576}" \
      MULE_RESTRICT_LOOPBACK="${MULE_RESTRICT_LOOPBACK:-false}" \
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
      pid="$(cat "${PIDFILE}")"; kill "${pid}" 2>/dev/null || true
      # Wait for it to exit (shutdown flushes telemetry for a few seconds) so a following
      # `start` does not hit "Address already in use".
      for _ in $(seq 1 60); do kill -0 "${pid}" 2>/dev/null || break; sleep 0.25; done
      if kill -0 "${pid}" 2>/dev/null; then
        echo "WARNING: mule-server (pid ${pid}) is still running after 15s; pidfile kept. Re-run stop, or kill ${pid}." >&2
        exit 1
      fi
      rm -f "${PIDFILE}"; echo "stopped."
    else
      echo "no pidfile; nothing to stop."
    fi
    ;;
  deploy)
    jar="$(cd "$(dirname "${1:?usage: deploy <jar> [name]}")" && pwd)/$(basename "${1}")"
    name="${2:-$(basename "${jar}" .jar | tr -c 'A-Za-z0-9._\n-' '_' | cut -c1-128)}"
    case "${name}" in *[!A-Za-z0-9._-]*|"") echo "ERROR: app name must be 1-128 chars of A-Za-z0-9._-" >&2; exit 2 ;; esac
    jar_json="$(printf '%s' "${jar}" | sed 's/\\/\\\\/g; s/"/\\"/g')"   # JSON-escape \ and "
    curl -fsS -XPOST "${CONTROL}/apps" -H 'content-type: application/json' \
      -d "{\"name\":\"${name}\",\"path\":\"${jar_json}\"}"
    echo
    ;;
  run)
    app="${1:?usage: run <app> <path> [body]}"
    route="${2:?usage: run <app> <path> [body]}"
    body="${3:-{\}}"   # literal {} (a \{ here would keep the backslash)
    route="/${route#/}"
    curl -fsS -XPOST "http://127.0.0.1:${APP_PORT}${route}" \
      -H "x-muleversionless-appname: ${app}" \
      -H 'content-type: application/json' -d "${body}"
    echo
    ;;
  list)
    curl -fsS "${CONTROL}/apps"; echo
    ;;
  undeploy)
    curl -fsS -XDELETE "${CONTROL}/apps/${1:?usage: undeploy <app>}"; echo
    ;;
  *)
    echo "usage: deploy-run.sh {start|stop|deploy <jar> [name]|run <app> <path> [body]|list|undeploy <app>}" >&2
    exit 1
    ;;
esac
