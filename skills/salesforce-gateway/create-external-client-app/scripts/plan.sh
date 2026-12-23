#!/usr/bin/env bash
# plan.sh — validate all inputs and print the Configuration + Plan as plain text (no org access, no changes).
# Exception to the JSON contract: stdout is human-readable text meant to be shown to the user verbatim.
# Invalid input: errors on stderr + JSON on stdout, exit 2.
STEP=plan
source "$(dirname "${BASH_SOURCE[0]}")/lib/common.sh"
USAGE="Usage: plan.sh -o <org> -u <service-user> -e <admin-email> [-x|--no-secret-rest] [--app-name ..] [--app-label ..]
       [--permset-name ..] [--permset-label ..] [--scopes ..] [--callback-url ..] [--profile ..] [--user-alias ..]
       [--first-name ..] [--last-name ..] [--api-version ..] [--env-file ..]
Takes the same values the step scripts will be given; pass them identically to every step."
parse_flags "$@"
require TF_ORG TF_SERVICE_USER TF_ADMIN_EMAIL TF_APP_NAME TF_PERMSET_NAME TF_API_VERSION TF_CALLBACK_URL TF_USER_ALIAS

secret_flag="" secret_off_step=""
secret_title="Leave secret REST access unchanged"
secret_desc="The org-wide setting is not touched; the client secret must be copied from Setup UI."
if is_true "$TF_ENABLE_SECRET_REST"; then
  secret_flag="  ⚠️"
  secret_title="⚠️  Enable REST access to consumer secrets (org-wide)"
  secret_desc="Turns on 'Allow REST API access to consumer secrets' so the client secret can be fetched.
     Stays on unless you turn it off in optional step 7."
  secret_off_step=$'\n\n  7. Turn secret REST access back off (optional, asked at the end)\n     Disables the org-wide setting again; the already fetched secret stays valid.'
fi
cat <<TEXT
Configuration:
  org                         : $TF_ORG
  integration user            : $TF_SERVICE_USER   (NEW run-as user attached to the External Client Application)
  admin / contact             : $TF_ADMIN_EMAIL   (External Client Application contact owner; also the integration user's email)
  integration user name       : $TF_USER_FIRST_NAME $TF_USER_LAST_NAME (alias: $TF_USER_ALIAS)
  profile                     : $TF_PROFILE_NAME
  External Client Application : $TF_APP_NAME ($TF_APP_LABEL)
  permission set              : $TF_PERMSET_NAME ($TF_PERMSET_LABEL)
  scopes                      : $TF_OAUTH_SCOPES
  callback URL                : $TF_CALLBACK_URL
  API version                 : $TF_API_VERSION
  enable secret REST          : $TF_ENABLE_SECRET_REST$secret_flag   (-x; org-wide setting, needed to fetch the client secret)
  credentials file            : $TF_ENV_FILE  (SALESFORCE_GATEWAY_CLIENT_ID, SALESFORCE_GATEWAY_TOKEN_ENDPOINT, SALESFORCE_GATEWAY_CLIENT_SECRET; chmod 600)

Plan (each step is checked before and after; nothing changes until you approve):
  1. Create the integration user
     Creates $TF_SERVICE_USER with profile '$TF_PROFILE_NAME'. Reused if it already exists.

  2. Grant API access to the integration user
     Deploys permission set '$TF_PERMSET_NAME' (API Enabled) and assigns it to $TF_SERVICE_USER.

  3. $secret_title
     $secret_desc

  4. Create the External Client Application
     Deploys '$TF_APP_NAME' with its OAuth settings and policies: contact $TF_ADMIN_EMAIL,
     scopes $TF_OAUTH_SCOPES, client credentials flow running as $TF_SERVICE_USER,
     access via permission set $TF_PERMSET_NAME.

  5. Save the client credentials
     Fetches the Client ID (and the client secret, if allowed) and writes them to $TF_ENV_FILE (owner-only).

  6. Test that a token can be issued
     Requests an access token with the client credentials flow (needs the client secret).$secret_off_step
TEXT
