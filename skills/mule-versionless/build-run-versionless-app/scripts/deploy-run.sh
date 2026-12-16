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
#   deploy <jar>                  POST /apps {"path": <abs jar>} — registers one route per flow
#   run <app-name> <route-path> [body]  POST http://:8081<route-path> with the required
#                                 x-muleversionless-appname: <app-name> header + optional JSON body
#   list                          GET /apps
#   undeploy <app>                DELETE /apps/<app>
#
# Env: MULE_CONTROL_PORT (9090), MULE_APP_PORT (8081) are honored by both this script and the server.
#      MULE_CONNECTOR_DIR — where the runtime dlopens connector libraries from. If unset, this
#      script points the server at the connectors/ dir inside the runtime-tools ZIP setup.sh
#      unpacked (packed GAV-nested under connectors/), so a versionless app that declares
#      connectors (e.g. http) deploys from the one pulled ZIP. The runtime's own default is
#      /opt/mule/connectors, which the skill does not populate — hence this override.
#      MULE_MAX_PAYLOAD_BYTES — the container image sets this; running the binary straight from
#      the ZIP it is unset and the server panics at startup (config.rs requires it). Default 10 MiB.
set -euo pipefail

SKILL_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# mule-server + the runtime connector libraries are NOT checked in: they ride in the SAME
# per-classifier runtime-tools ZIP that setup.sh pulls from the public Nexus (every classifier
# carries them except windows-amd64, which defers mule-server). So on this host deploy/run works
# from that one unpacked ZIP. This script locates mule-server and the connectors/ dir in the cache.
TOOLS_CACHE="${XDG_CACHE_HOME:-$HOME/.cache}/mule-versionless/build-run-tools"
SERVER="$(find "${TOOLS_CACHE}" -type f -name mule-server 2>/dev/null | head -1 || true)"
# The runtime dlopens connectors from this dir at deploy time. Honor a caller-provided
# MULE_CONNECTOR_DIR; otherwise use the connectors/ dir the ZIP unpacked — it is packed at the
# archive TOP LEVEL, not beside the bin/ that holds mule-server, so search the whole cache.
CONNECTOR_DIR="${MULE_CONNECTOR_DIR:-}"
if [ -z "${CONNECTOR_DIR}" ]; then
  CONNECTOR_DIR="$(find "${TOOLS_CACHE}" -type d -name connectors 2>/dev/null | head -1 || true)"
fi
CONTROL_PORT="${MULE_CONTROL_PORT:-9090}"
APP_PORT="${MULE_APP_PORT:-8081}"
# The server panics at startup without this (config.rs: "must be set; the runtime image supplies
# its default"). The image sets it; from a raw ZIP we must. 10 MiB covers benchmark payloads.
MAX_PAYLOAD_BYTES="${MULE_MAX_PAYLOAD_BYTES:-10485760}"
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
      echo "ERROR: no mule-server under ${TOOLS_CACHE}." >&2
      echo "       This classifier's runtime-tools ZIP should contain bin/mule-server (every" >&2
      echo "       classifier except windows-amd64, which defers the server). Re-run" >&2
      echo "       scripts/setup.sh, or point at a locally built mule-server + MULE_CONNECTOR_DIR." >&2
      exit 1
    fi
    MULE_CONTROL_PORT="${CONTROL_PORT}" MULE_APP_PORT="${APP_PORT}" MULE_CONNECTOR_DIR="${CONNECTOR_DIR}" \
      MULE_MAX_PAYLOAD_BYTES="${MAX_PAYLOAD_BYTES}" \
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
    jar_in="${1:?usage: deploy <jar> [app-name]}"
    # Resolve the PHYSICAL absolute path (pwd -P): the hardened app_fs rejects a jar reached
    # through a symlinked dir (e.g. macOS /tmp -> /private/tmp) with ENOTDIR.
    jar="$(cd "$(dirname "${jar_in}")" && pwd -P)/$(basename "${jar_in}")"
    # The control plane requires BOTH name and path; omitting name 400s ("missing field 'name'").
    # app-name defaults to the jar basename sans extension; it is the route prefix `run` uses.
    app="${2:-}"
    if [ -z "${app}" ]; then
      app="$(basename "${jar}")"; app="${app%.jar}"; app="${app%-mule-application-versionless}"
    fi
    curl -fsS -XPOST "${CONTROL}/apps" -H 'content-type: application/json' \
      -d "{\"name\":\"${app}\",\"path\":\"${jar}\"}"
    echo
    ;;
  run)
    # The app port routes by the x-muleversionless-appname header (the deployed app `name`)
    # PLUS the registered route path — BOTH are required, and a path-only POST 400s. The two
    # are independent: an explicit <http:listener path="/hello"> registers `/hello` regardless
    # of the app name, so derive neither from the other — take both from the deploy response.
    #   usage: run <app-name> <route-path> [body]
    app="${1:?usage: run <app-name> <route-path> [body]   (both from the deploy response)}"
    path="${2:?usage: run <app-name> <route-path> [body]   (both from the deploy response)}"
    body="${3:-{\}}"
    case "${path}" in /*) ;; *) path="/${path}" ;; esac
    curl -fsS -XPOST "http://127.0.0.1:${APP_PORT}${path}" \
      -H 'content-type: application/json' \
      -H "x-muleversionless-appname: ${app}" \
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
    echo "usage: deploy-run.sh {start|stop|deploy <jar> [app-name]|run <app-name> <route-path> [body]|list|undeploy <app>}" >&2
    exit 1
    ;;
esac
