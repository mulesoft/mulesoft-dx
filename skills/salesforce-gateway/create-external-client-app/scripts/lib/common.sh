# shellcheck shell=bash
# Shared helpers for the step scripts: logging (stderr), JSON result (stdout), flag parsing,
# validation, sf/REST wrappers. Values are passed as flags only; nothing is prompted or read from .env.
set -euo pipefail

readonly MIN_SF_VERSION=2.0.0
# Exit codes (same for every step).
readonly EX_OK=0 EX_NOT_READY=1 EX_USAGE=2 EX_PREREQ=3 EX_DEPLOY=4 EX_CREDS=5 EX_SMOKE=6
STEP=${STEP:-step}
MODE=check

# ---------- logging (stderr; never pass secrets) ----------
LOG_LEVEL_NUM=1
log_debug() { ((LOG_LEVEL_NUM <= 0)) && printf '[DEBUG] %s\n' "$*" >&2 || true; }
log_info() { printf '%s\n' "$*" >&2; }
log_step() { printf '==> %s\n' "$*" >&2; }
log_ok() { printf '    ✔ %s\n' "$*" >&2; }
log_warn() { printf '[WARN] %s\n' "$*" >&2; }
log_error() { printf '[ERROR] %s\n' "$*" >&2; }

# ---------- JSON result (stdout, exactly one object per run) ----------
# emit <status> [jq-args...] [jq-object-expr]
#   emit ok --arg id "$id" '{user_id: $id}'
emit() {
  local status=$1 expr='{}'
  shift
  if (($#)); then
    expr=${!#}
    set -- "${@:1:$#-1}"
  fi
  jq -nc --arg step "$STEP" --arg mode "$MODE" --arg status "$status" "$@" \
    "{step: \$step, mode: \$mode, status: \$status} + ($expr)"
}

# fail <exit-code> <status> <message>  — log, emit a result with the message, exit
fail() {
  local code=$1 status=$2 msg=$3
  log_error "$msg"
  emit "$status" --arg m "$msg" '{error: $m}'
  exit "$code"
}

# ---------- flags ----------
# Every script shares this parser; each script then calls `require` for what it needs.
# Defaults match the original installer.
TF_ORG="" TF_SERVICE_USER="" TF_ADMIN_EMAIL="" TF_LOGIN_URL="" TF_CLIENT_ID=""
TF_APP_NAME=Salesforce_Gateway_LLM_Service TF_APP_LABEL="" TF_PERMSET_NAME=Salesforce_Gateway_LLM_Service_Access TF_PERMSET_LABEL=""
TF_OAUTH_SCOPES=SFApiPlatform TF_CALLBACK_URL=https://login.salesforce.com/services/oauth2/success
TF_PROFILE_NAME="Minimum Access - API Only Integrations" TF_USER_ALIAS=tfsvc
TF_USER_FIRST_NAME=Salesforce TF_USER_LAST_NAME="Gateway Service"
TF_API_VERSION=65.0 TF_DEPLOY_WAIT_MIN=20 TF_ENV_FILE=./salesforce-gateway.env TF_ENABLE_SECRET_REST=false
ASSUME_YES=false DISABLE=false KEEP_DIR=""

readonly COMMON_FLAGS_HELP="Common: -v/--verbose (debug logs to stderr), -h/--help.
Output: one JSON object on stdout; logs on stderr.
Exit: 0 ok · 1 not in desired state (check) · 2 usage · 3 prerequisite/org · 4 deploy/validate failed · 5 credentials · 6 smoke test rejected"

parse_flags() {
  local need
  while (($#)); do
    need=1
    case $1 in
      --check) MODE=check need=0 ;;
      --validate) MODE=validate need=0 ;;
      --apply) MODE=apply need=0 ;;
      -o | --org) TF_ORG=${2-} ;;
      -u | --service-user) TF_SERVICE_USER=${2-} ;;
      -e | --email) TF_ADMIN_EMAIL=${2-} ;;
      --instance-url) TF_LOGIN_URL=${2-} ;;
      --app-name) TF_APP_NAME=${2-} ;;
      --app-label) TF_APP_LABEL=${2-} ;;
      --permset-name) TF_PERMSET_NAME=${2-} ;;
      --permset-label) TF_PERMSET_LABEL=${2-} ;;
      --scopes) TF_OAUTH_SCOPES=${2-} ;;
      --callback-url) TF_CALLBACK_URL=${2-} ;;
      --profile) TF_PROFILE_NAME=${2-} ;;
      --user-alias) TF_USER_ALIAS=${2-} ;;
      --first-name) TF_USER_FIRST_NAME=${2-} ;;
      --last-name) TF_USER_LAST_NAME=${2-} ;;
      --api-version) TF_API_VERSION=${2-} ;;
      --deploy-wait) TF_DEPLOY_WAIT_MIN=${2-} ;;
      --env-file | --secret-file) TF_ENV_FILE=${2-} ;;
      --client-id) TF_CLIENT_ID=${2-} ;;
      --keep-dir) KEEP_DIR=${2-} ;;
      -x | --enable-secret-rest) TF_ENABLE_SECRET_REST=true need=0 ;;
      --no-secret-rest) TF_ENABLE_SECRET_REST=false need=0 ;;
      -y | --yes) ASSUME_YES=true need=0 ;;
      --disable) DISABLE=true need=0 ;;
      -v | --verbose) LOG_LEVEL_NUM=0 need=0 ;;
      -h | --help) printf '%s\n\n%s\n' "$USAGE" "$COMMON_FLAGS_HELP"; exit 0 ;;
      *) printf 'Unknown option: %s\n\n%s\n' "$1" "$USAGE" >&2; exit "$EX_USAGE" ;;
    esac
    if ((need)); then
      [[ $# -ge 2 && -n ${2-} ]] || { printf 'Option %s requires a value\n' "$1" >&2; exit "$EX_USAGE"; }
      shift 2
    else
      shift
    fi
  done
  : "${TF_APP_LABEL:=${TF_APP_NAME//_/ }}"
  : "${TF_PERMSET_LABEL:=${TF_PERMSET_NAME//_/ }}"
}

# allow_modes <mode...>  — reject modes the script doesn't implement
allow_modes() {
  local m
  for m in "$@"; do [[ $m == "$MODE" ]] && return 0; done
  fail "$EX_USAGE" error "--$MODE not supported by $STEP (supported: $*)"
}

# ---------- validation ----------
_EMAIL_RE='^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$'
_API_NAME_RE='^[A-Za-z][A-Za-z0-9_]*$'

# validate_key <VAR>  — prints an error line and returns 1 if the value is invalid
validate_key() {
  local k=$1 v=${!1}
  case $k in
    TF_ORG) [[ -n $v ]] || { echo "org is required (-o)"; return 1; } ;;
    TF_SERVICE_USER) [[ $v =~ $_EMAIL_RE ]] || { echo "integration user must look like user@domain (-u): '$v'"; return 1; } ;;
    TF_ADMIN_EMAIL) [[ $v =~ $_EMAIL_RE ]] || { echo "admin email invalid (-e): '$v'"; return 1; } ;;
    TF_APP_NAME | TF_PERMSET_NAME)
      [[ $v =~ $_API_NAME_RE && $v != *__* && $v != *_ ]] ||
        { echo "$k must be an API name (letters/digits/_, start with letter, no '__', no trailing '_'): '$v'"; return 1; } ;;
    TF_API_VERSION) [[ $v =~ ^[0-9]{2}\.0$ ]] || { echo "API version must look like 65.0: '$v'"; return 1; } ;;
    TF_CALLBACK_URL) [[ $v =~ ^https://[^[:space:]]+$ ]] || { echo "callback URL must be https: '$v'"; return 1; } ;;
    TF_DEPLOY_WAIT_MIN) [[ $v =~ ^[0-9]+$ ]] || { echo "deploy wait must be an integer: '$v'"; return 1; } ;;
    TF_USER_ALIAS) [[ -n $v && ${#v} -le 8 ]] || { echo "user alias must be 1-8 chars: '$v'"; return 1; } ;;
    TF_LOGIN_URL)
      [[ $v =~ ^https://[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*\.my\.([A-Za-z0-9-]+\.)*salesforce\.com/?$ ]] ||
        { echo "instance URL must be a My Domain URL like https://mydomain.my.salesforce.com: '$v'"; return 1; } ;;
    TF_CLIENT_ID) [[ -n $v ]] || { echo "client id is required (--client-id)"; return 1; } ;;
    *) [[ -n $v ]] || { echo "$k is required"; return 1; } ;;
  esac
}

# require <VAR...>  — validate all, report every problem at once, exit 2 on any failure
require() {
  local k errs=() msg
  for k in "$@"; do msg=$(validate_key "$k") || errs+=("$msg"); done
  ((${#errs[@]} == 0)) && return 0
  for msg in "${errs[@]}"; do log_error "$msg"; done
  emit invalid_input --argjson e "$(jq -nc '$ARGS.positional' --args "${errs[@]}")" '{errors: $e}'
  exit "$EX_USAGE"
}

is_true() { case "$(printf '%s' "${1:-}" | tr '[:upper:]' '[:lower:]')" in 1 | true | yes | y | on) return 0 ;; *) return 1 ;; esac; }

# ---------- escaping ----------
soql_escape() { local s=${1//\\/\\\\}; printf '%s' "${s//\'/\\\'}"; }
xml_escape() {
  local s=$1
  s=${s//&/&amp;}; s=${s//</&lt;}; s=${s//>/&gt;}; s=${s//\"/&quot;}; s=${s//\'/&apos;}
  printf '%s' "$s"
}

# ---------- sf / REST ----------
WORK_DIR=$(mktemp -d "${TMPDIR:-/tmp}/salesforce-gateway.XXXXXX")
SF_STDERR_LOG="$WORK_DIR/sf-stderr.log"
_cleanup() {
  if [[ -n $KEEP_DIR ]]; then
    mkdir -p "$KEEP_DIR" && cp -R "$WORK_DIR"/. "$KEEP_DIR"/ && log_info "work files kept in $KEEP_DIR"
  fi
  rm -rf "$WORK_DIR"
}
trap _cleanup EXIT

sf_run() { SF_SKIP_NEW_VERSION_CHECK=true SF_DISABLE_TELEMETRY=true SF_DISABLE_LOG_FILE=true NO_COLOR=1 sf "$@"; }

# sf_query <soql>  — print the records JSON array. Non-zero on query failure.
sf_query() {
  local out
  log_debug "SOQL: $1"
  out=$(sf_run data query -o "$TF_ORG" --json -q "$1" 2>>"$SF_STDERR_LOG") || {
    log_debug "query failed: $(jq -r '.message // empty' <<<"$out" 2>/dev/null)"
    return 1
  }
  jq -c '.result.records // []' <<<"$out"
}

# org_session  — sets ORG_BASE_URL, ORG_TOKEN, ORG_USERNAME, ORG_API_VERSION; exits 3 if not authenticated
org_session() {
  local out
  out=$(sf_run org display -o "$TF_ORG" --json 2>>"$SF_STDERR_LOG") || out=""
  ORG_BASE_URL=$(jq -r '.result.instanceUrl // empty' <<<"${out:-{\}}" 2>/dev/null || true)
  [[ -n $ORG_BASE_URL ]] ||
    fail "$EX_PREREQ" org_unavailable "org '$TF_ORG' is not authenticated or unreachable (run login.sh)"
  ORG_TOKEN=$(jq -r '.result.accessToken // empty' <<<"$out")
  ORG_USERNAME=$(jq -r '.result.username // empty' <<<"$out")
  ORG_API_VERSION=$(jq -r '.result.apiVersion // empty' <<<"$out")
}

# sf_rest_get <path>  — authenticated GET; token via stdin (curl -K), never argv. Needs org_session.
sf_rest_get() {
  printf 'header = "Authorization: Bearer %s"\nurl = "%s%s"\n' "$ORG_TOKEN" "$ORG_BASE_URL" "$1" |
    curl -sfS --max-time 60 -K -
}

# sf_deploy <metadata-dir> <label> [--dry-run]  — returns 0 on success; on failure logs component
# failures and sets DEPLOY_ERRORS (JSON array of strings).
DEPLOY_ERRORS='[]'
sf_deploy() {
  local dir=$1 label=$2 out="$WORK_DIR/deploy-$2.json" extra=()
  [[ ${3:-} == --dry-run ]] && extra=(--dry-run)
  log_debug "deploying $label from $dir ${extra[*]:-}"
  if sf_run project deploy start -o "$TF_ORG" --metadata-dir "$dir" --wait "$TF_DEPLOY_WAIT_MIN" \
    --json ${extra[@]+"${extra[@]}"} >"$out" 2>>"$SF_STDERR_LOG"; then
    return 0
  fi
  DEPLOY_ERRORS=$(jq -c '[([.result.details.componentFailures // empty] | flatten | .[]?
      | "\(.componentType // "?") \(.fullName // "?"): \(.problem // "unknown")"), (.message // empty)]' "$out" 2>/dev/null ||
    echo '["deploy failed (no JSON output; re-run with -v)"]')
  jq -r '.[]' <<<"$DEPLOY_ERRORS" | while IFS= read -r l; do log_error "  $l"; done
  return 1
}

# sf_retrieve <out-dir> <Type:Name...>  — retrieve metadata (read-only) and unzip into <out-dir>.
# Prints the directory containing the unpacked components.
sf_retrieve() {
  local dir=$1 args=()
  shift
  local m
  for m in "$@"; do args+=(-m "$m"); done
  sf_run project retrieve start -o "$TF_ORG" --json --target-metadata-dir "$dir" --unzip \
    --wait "$TF_DEPLOY_WAIT_MIN" "${args[@]}" >"$WORK_DIR/retrieve.json" 2>>"$SF_STDERR_LOG" || return 1
  # Retrieved OAuth settings may carry the consumer secret: strip it so it never reaches disk copies (--keep-dir).
  find "$dir" -type f -exec perl -ni -e 'print unless /<consumerSecret>/' {} +
  local pkg
  pkg=$(find "$dir" -name package.xml -print -quit)
  [[ -n $pkg ]] || return 1
  dirname "$pkg"
}

# xml_value <file> <tag>  — first value of a simple <tag>value</tag> element
xml_value() { sed -n "s:.*<$2>\(.*\)</$2>.*:\1:p" "$1" 2>/dev/null | head -n1; }

# ---------- check helpers ----------
# Collect mismatches as JSON array; `drift_add "what" "expected" "actual"`
DRIFT='[]'
drift_add() { DRIFT=$(jq -c --arg w "$1" --arg e "$2" --arg a "$3" '. + [{field: $w, expected: $e, actual: $a}]' <<<"$DRIFT"); }
expect_eq() { [[ $2 == "$3" ]] || drift_add "$1" "$2" "$3"; }

# ---------- credentials env file (KEY=VALUE, chmod 600; values never logged) ----------
readonly ENV_CLIENT_ID=SALESFORCE_GATEWAY_CLIENT_ID ENV_CLIENT_SECRET=SALESFORCE_GATEWAY_CLIENT_SECRET ENV_TOKEN_ENDPOINT=SALESFORCE_GATEWAY_TOKEN_ENDPOINT

# env_get <file> <KEY>  — value of the last KEY=... line (surrounding quotes stripped); empty if absent
env_get() {
  [[ -r $1 ]] || return 0
  sed -n "s/^$2=//p" "$1" | tail -n1 | sed -e "s/^'\(.*\)'\$/\1/" -e 's/^"\(.*\)"$/\1/'
}

# env_has <file> <KEY>  — true if KEY has a non-empty value (doesn't read the value into the shell)
env_has() { [[ -r $1 ]] && grep -Eq "^$2=.+" "$1"; }

# env_write <file> KEY=VALUE...  — upsert keys, keep other lines; atomic, file is owner-only (600)
env_write() {
  local file=$1 tmp kv pat keys=()
  shift
  for kv in "$@"; do keys+=("${kv%%=*}"); done
  pat=$(IFS='|'; echo "${keys[*]}")
  tmp=$(umask 077; mktemp "$(dirname "$file")/.salesforce-gateway.env.XXXXXX") || return 1
  if [[ -f $file ]]; then grep -Ev "^($pat)=" "$file" >"$tmp" || true; fi
  printf '%s\n' "$@" >>"$tmp"
  chmod 600 "$tmp" && mv -f "$tmp" "$file" || { rm -f "$tmp"; return 1; }
}
