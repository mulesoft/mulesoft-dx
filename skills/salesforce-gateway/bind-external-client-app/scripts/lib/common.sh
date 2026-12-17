# shellcheck shell=bash
# Shared helpers: logging (stderr), JSON result (stdout), flags, HTTP to Anypoint / Omni.
# Secrets (password, access token, client secret) never go to argv, stdout or logs.
set -euo pipefail

# Exit codes (same for every step).
readonly EX_OK=0 EX_NOT_READY=1 EX_USAGE=2 EX_PREREQ=3 EX_AUTH=4 EX_API=5
STEP=${STEP:-step}
MODE=check

# Credential Injection - OAuth2 policy (Exchange asset) — from the UI capture.
readonly POLICY_NAME="Credential Injection - OAuth2"
readonly POLICY_GROUP_ID=395574f5-75a1-4860-b448-11dbd7c6378a
readonly POLICY_ASSET_ID=credential-injection-oauth2
readonly POLICY_ASSET_VERSION=1.3.0
readonly POLICY_TEMPLATE_ID=397
readonly MIN_GATEWAY_VERSION=1.14.0

# Keys written by create-external-client-app (credentials.sh).
readonly ENV_CLIENT_ID=SALESFORCE_GATEWAY_CLIENT_ID ENV_CLIENT_SECRET=SALESFORCE_GATEWAY_CLIENT_SECRET ENV_TOKEN_ENDPOINT=SALESFORCE_GATEWAY_TOKEN_ENDPOINT

# ---------- logging (stderr; never pass secrets) ----------
LOG_LEVEL_NUM=1
log_debug() { ((LOG_LEVEL_NUM <= 0)) && printf '[DEBUG] %s\n' "$*" >&2 || true; }
log_info() { printf '%s\n' "$*" >&2; }
log_step() { printf '==> %s\n' "$*" >&2; }
log_ok() { printf '    ✔ %s\n' "$*" >&2; }
log_warn() { printf '[WARN] %s\n' "$*" >&2; }
log_error() { printf '[ERROR] %s\n' "$*" >&2; }

command -v jq >/dev/null 2>&1 || { log_error "jq not found (brew install jq)"; exit "$EX_PREREQ"; }
command -v curl >/dev/null 2>&1 || { log_error "curl not found"; exit "$EX_PREREQ"; }

# ---------- JSON result (stdout, exactly one object per run) ----------
# emit <status> [jq-args...] [jq-object-expr]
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

# fail <exit-code> <status> <message>
fail() {
  log_error "$3"
  emit "$2" --arg m "$3" '{error: $m}'
  exit "$1"
}

# ---------- flags ----------
MS_ORG_ID="" MS_ENV_ID="" MS_INSTANCE_ID="" MS_API_ASSET_ID="" MS_UPSTREAM_IDS=() MS_POLICY_ID=""
MS_TOKEN_FILE=./.mulesoft-token TF_ENV_FILE=./salesforce-gateway.env
CFG_CREDENTIAL_LOCATION=body CFG_REQUEST_FORMAT=urlEncoded CFG_SCOPE="" CFG_CACHING_TTL=300 CFG_FETCH_TIMEOUT=15
CFG_SET=() # config flags given explicitly (update-policy.sh only overrides these)

readonly COMMON_FLAGS_HELP="Common: --token-file (default ./.mulesoft-token), -v/--verbose, -h/--help.
Env: MULESOFT_URL (login host), MULESOFT_OMNI_URL (Omni API host), MULESOFT_USER, MULESOFT_PASSWORD.
Output: one JSON object on stdout; logs on stderr.
Exit: 0 ok · 1 not in desired state · 2 usage · 3 prerequisite/unsupported · 4 auth · 5 API error"

parse_flags() {
  local need
  while (($#)); do
    need=1
    case $1 in
      --check) MODE=check need=0 ;;
      --validate) MODE=validate need=0 ;;
      --apply) MODE=apply need=0 ;;
      --org-id) MS_ORG_ID=${2-} ;;
      --env-id) MS_ENV_ID=${2-} ;;
      --instance-id) MS_INSTANCE_ID=${2-} ;;
      --api-asset-id) MS_API_ASSET_ID=${2-} ;;
      --upstream-id) MS_UPSTREAM_IDS+=("${2-}") ;;
      --policy-id) MS_POLICY_ID=${2-} ;;
      --token-file) MS_TOKEN_FILE=${2-} ;;
      --env-file) TF_ENV_FILE=${2-} ;;
      --credential-location) CFG_CREDENTIAL_LOCATION=${2-} CFG_SET+=(credentialLocation) ;;
      --request-format) CFG_REQUEST_FORMAT=${2-} CFG_SET+=(tokenRequestBodyFormat) ;;
      --scope) CFG_SCOPE=${2-} CFG_SET+=(scope) ;;
      --caching-ttl) CFG_CACHING_TTL=${2-} CFG_SET+=(cachingTtl) ;;
      --token-fetch-timeout) CFG_FETCH_TIMEOUT=${2-} CFG_SET+=(tokenFetchTimeout) ;;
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
}

allow_modes() {
  local m
  for m in "$@"; do [[ $m == "$MODE" ]] && return 0; done
  fail "$EX_USAGE" error "--$MODE not supported by $STEP (supported: $*)"
}

# validate_key <VAR>  — prints an error line and returns 1 if invalid
validate_key() {
  local k=$1 v=${!1-}
  case $k in
    MULESOFT_URL | MULESOFT_OMNI_URL) [[ $v =~ ^https://[^[:space:]/]+/?$ ]] || { echo "env $k must be an https base URL like https://host: '$v'"; return 1; } ;;
    MULESOFT_USER | MULESOFT_PASSWORD) [[ -n $v ]] || { echo "env $k is not set"; return 1; } ;;
    MS_ORG_ID) [[ -n $v ]] || { echo "--org-id is required"; return 1; } ;;
    MS_ENV_ID) [[ -n $v ]] || { echo "--env-id is required"; return 1; } ;;
    MS_INSTANCE_ID) [[ $v =~ ^[0-9]+$ ]] || { echo "--instance-id must be numeric: '$v'"; return 1; } ;;
    MS_POLICY_ID) [[ -z $v || $v =~ ^[0-9]+$ ]] || { echo "--policy-id must be numeric: '$v'"; return 1; } ;;
    MS_API_ASSET_ID) [[ -n $v ]] || { echo "--api-asset-id is required"; return 1; } ;;
    MS_UPSTREAM_IDS) ((${#MS_UPSTREAM_IDS[@]})) || { echo "--upstream-id is required (repeatable)"; return 1; } ;;
    CFG_CREDENTIAL_LOCATION) [[ $v == body || $v == header ]] || { echo "--credential-location must be body|header: '$v'"; return 1; } ;;
    CFG_REQUEST_FORMAT) [[ $v == urlEncoded || $v == json ]] || { echo "--request-format must be urlEncoded|json: '$v'"; return 1; } ;;
    CFG_CACHING_TTL | CFG_FETCH_TIMEOUT) [[ $v =~ ^[0-9]+$ ]] || { echo "$k must be an integer: '$v'"; return 1; } ;;
    *) [[ -n $v ]] || { echo "$k is required"; return 1; } ;;
  esac
}

require() {
  local k errs=() msg
  for k in "$@"; do msg=$(validate_key "$k") || errs+=("$msg"); done
  ((${#errs[@]} == 0)) && return 0
  for msg in "${errs[@]}"; do log_error "$msg"; done
  emit invalid_input --argjson e "$(json_array "${errs[@]}")" '{errors: $e}'
  exit "$EX_USAGE"
}

# ---------- HTTP ----------
WORK_DIR=$(umask 077; mktemp -d "${TMPDIR:-/tmp}/mulesoft-bind.XXXXXX")
trap 'rm -rf "$WORK_DIR"' EXIT
TOKEN=""
HTTP_STATUS="" HTTP_BODY=""

# qs k=v...  — URL-encoded query string
qs() {
  local kv args=()
  for kv in "$@"; do args+=(--arg "${kv%%=*}" "${kv#*=}"); done
  jq -rn "${args[@]}" '$ARGS.named | to_entries | map("\(.key)=\(.value | tostring | @uri)") | join("&")'
}

# http <METHOD> <url> [json-body-file]  — sets HTTP_STATUS and HTTP_BODY (path to response file).
# URL, token and body go through curl's stdin config (-K -), never argv.
http() {
  local method=$1 url=$2 body=${3:-} cfg
  HTTP_BODY=$(mktemp "$WORK_DIR/resp.XXXXXX")
  cfg=$(printf 'url = "%s"\nrequest = "%s"\nheader = "Accept: application/json"' "$url" "$method")
  [[ -n $TOKEN ]] && cfg+=$'\n'"header = \"Authorization: Bearer $TOKEN\""
  [[ -n $body ]] && cfg+=$'\nheader = "Content-Type: application/json"\n'"data-binary = \"@$body\""
  log_debug "$method ${url%%\?*}"
  HTTP_STATUS=$(printf '%s\n' "$cfg" | curl -sS --max-time 60 -o "$HTTP_BODY" -w '%{http_code}' -K -) || HTTP_STATUS=000
  log_debug "-> $HTTP_STATUS"
}

# ---------- redaction (error bodies may echo the request, e.g. the policy config with clientSecret) ----------
SECRET_VALUES=()
# redact_add <value>  — register a secret value to mask in error messages
redact_add() { [[ -n ${1-} ]] && SECRET_VALUES+=("$1"); return 0; }
# redact <string>  — print <string> with every registered secret value replaced by ***
redact() {
  local s=$1 v
  for v in "${SECRET_VALUES[@]+"${SECRET_VALUES[@]}"}"; do s=${s//"$v"/***}; done
  printf '%s' "$s"
}
# Mask values of secret-looking keys anywhere in a JSON body.
readonly JQ_REDACT_KEYS='walk(if type == "object" then with_entries(
  if (.key | test("secret|password|token|authorization"; "i")) and (.value | type) == "string" then .value = "***" else . end)
  else . end)'

# http_ok <what>  — fail unless the last response was 2xx JSON. Error text is redacted before it is logged/emitted.
http_ok() {
  local msg
  [[ $HTTP_STATUS == 2* ]] && jq -e . "$HTTP_BODY" >/dev/null 2>&1 && return 0
  msg=$(jq -rc "$JQ_REDACT_KEYS | .message // .error.message? // .error // empty" "$HTTP_BODY" 2>/dev/null || true)
  [[ -n $msg ]] || msg=$(head -c 200 "$HTTP_BODY" 2>/dev/null | tr -d '\n' || true)
  msg=$(redact "$msg")
  case $HTTP_STATUS in
    000) fail "$EX_API" failed "$1: no response (network/DNS/timeout)" ;;
    401 | 403) fail "$EX_AUTH" unauthorized "$1: HTTP $HTTP_STATUS ${msg:-} (token missing/expired? re-run login.sh)" ;;
    *) fail "$EX_API" failed "$1: HTTP $HTTP_STATUS ${msg:-}" ;;
  esac
}

# omni_session  — load MULESOFT_OMNI_URL and the access token written by login.sh
omni_session() {
  require MULESOFT_OMNI_URL
  OMNI_URL=${MULESOFT_OMNI_URL%/}
  [[ -s $MS_TOKEN_FILE ]] || fail "$EX_AUTH" unauthorized "no access token in $MS_TOKEN_FILE (run login.sh)"
  TOKEN=$(<"$MS_TOKEN_FILE")
  redact_add "$TOKEN"
}

# omni_get <path> [k=v...]  — GET $OMNI_URL<path>?<query>, fail on error; response in $HTTP_BODY
omni_get() {
  local path=$1 q=""
  shift
  (($#)) && q="?$(qs "$@")"
  http GET "$OMNI_URL$path$q"
  http_ok "GET $path"
}

version_ge() { [[ $(printf '%s\n%s\n' "$2" "$1" | sort -V | head -n1) == "$2" ]]; }

# ---------- credentials env file (values never logged) ----------
env_get() {
  [[ -r $1 ]] || return 0
  sed -n "s/^$2=//p" "$1" | tail -n1 | sed -e "s/^'\(.*\)'\$/\1/" -e 's/^"\(.*\)"$/\1/'
}
env_has() { [[ -r $1 ]] && grep -Eq "^$2=.+" "$1"; }

# json_array <str...>  — JSON array of strings (safe for values starting with "-")
json_array() { (($#)) && printf '%s\n' "$@" | jq -Rnc '[inputs]' || echo '[]'; }
