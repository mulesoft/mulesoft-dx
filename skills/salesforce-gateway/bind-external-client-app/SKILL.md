---
name: bind-external-client-app
description: >-
  Bind the Salesforce Gateway External Client Application credentials (salesforce-gateway.env
  from create-external-client-app) to a MuleSoft LLM Proxy by applying or
  updating the "Credential Injection - OAuth2" outbound policy on its
  upstream. TRIGGER when: the user asks to inject/bind/configure the
  Salesforce Gateway or External Client App credentials in MuleSoft, an LLM Proxy,
  Omni or Flex Gateway. DO NOT TRIGGER when: the External Client Application
  doesn't exist yet in Salesforce (skill create-external-client-app), or for
  generic policies on non-LLM API instances (skill apply-policy-to-api-instance).
license: Apache-2.0
compatibility: Requires bash, jq, curl, Anypoint Platform credentials in env vars, and an LLM Proxy on Flex Gateway 1.14.0+.
allowed-tools: Bash Read AskUserQuestion
metadata:
  author: nschejtman
  version: "0.1.0"
---

# Bind External Client App credentials to a MuleSoft LLM Proxy

One script per API request in `scripts/`. **You** orchestrate them: run them in order, read each JSON result, ask the user to choose where there's more than one option, get approval, then apply.

## When to Use This Skill

**Use this skill when the user asks to:**

- "Inject the Salesforce Gateway credentials into my LLM Proxy"
- "Bind the External Client App to MuleSoft"
- "Rotate / update the Salesforce Gateway client secret on the gateway"

**Trigger keywords:** inject · bind · configure · update · Salesforce Gateway · External Client App · LLM Proxy · Omni Gateway · Flex Gateway · Credential Injection OAuth2.

**Do NOT use this skill when:** there is no `salesforce-gateway.env` yet — run skill create-external-client-app first.

## Prerequisites

```bash
jq --version
curl --version
test -f ./salesforce-gateway.env && echo ok   # written by create-external-client-app (don't read it)
```

The user sets `MULESOFT_URL`, `MULESOFT_OMNI_URL`, `MULESOFT_USER`, `MULESOFT_PASSWORD` in the command environment (see Inputs). The target LLM Proxy must run on `flexGateway` ≥ 1.14.0 (checked by `scripts/runtime.sh`).

## Bundled scripts

One script per API request; the full table with requests and outputs is under **Steps** below.

| Script | Purpose | Output |
| --- | --- | --- |
| `scripts/login.sh` | Anypoint login | `./.mulesoft-token` (chmod 600) |
| `scripts/profile.sh` | Org id/name | stdout |
| `scripts/environments.sh` | LLM proxy environments | stdout |
| `scripts/instances.sh` | LLM proxy instances | stdout |
| `scripts/upstreams.sh` | Upstreams of an instance | stdout |
| `scripts/runtime.sh` | Gateway runtime/version check | stdout |
| `scripts/policies.sh` | Outbound policy present/missing | stdout |
| `scripts/apply-policy.sh` | Create the outbound policy | stdout |
| `scripts/update-policy.sh` | Update an existing policy | stdout |

## Workflow

`<S>` = the absolute path to the `scripts/` directory next to this `SKILL.md`. Resolve it from the loaded skill's file path and substitute it literally. Run from the **user's working directory** (where `salesforce-gateway.env` is); the access token is written to `./.mulesoft-token` (chmod 600).

### Inputs
- Env vars (the user sets them; never ask for the password in chat): `MULESOFT_URL` (Anypoint control plane that Omni trusts, e.g. `https://anypoint.mulesoft.com` — it is `anypointUrl` in `$MULESOFT_OMNI_URL/.well-known/omni-configuration`; a token from another control plane gets 401), `MULESOFT_OMNI_URL` (Omni API host, e.g. `https://omni.mulesoft.com`), `MULESOFT_USER`, `MULESOFT_PASSWORD`. If any are missing, tell the user to set them in the command environment and stop.
- `./salesforce-gateway.env` (or `--env-file`) with `SALESFORCE_GATEWAY_CLIENT_ID`, `SALESFORCE_GATEWAY_TOKEN_ENDPOINT`, `SALESFORCE_GATEWAY_CLIENT_SECRET`. The secret is only there if create-external-client-app ran with `-x` (or it was copied in manually).

### Contract (all scripts)
- stdout = one JSON object `{step, mode, status, ...}`; stderr = logs. Run with `2>&1`; `-v` adds debug.
- Exit: 0 ok · 1 not in desired state (`missing`/`exists`) · 2 bad input · 3 prerequisite/unsupported · 4 auth (`unauthorized` → re-run `login.sh`) · 5 API error.
- Write flags out literally in every command; don't put them in a shell variable.

### Steps
| # | Script | Request | Output |
|---|---|---|---|
| 0 | `login.sh` | `POST $MULESOFT_URL/accounts/login` | token in `./.mulesoft-token` |
| 1 | `profile.sh` | `GET /api/auth/profile` | `org_id`, `org_name`, `username` |
| 2 | `environments.sh --org-id <O>` | `GET /api/llm-proxies/environments` | `environments[]` (`id`, `name`, `type`) |
| 3 | `instances.sh --org-id <O> [--env-id <E>]` | `GET /api/llm-proxies/instances` | `instances[]` (`id`, `api_asset_id`, `label`, `environment_id`, `status`, `upstream_ids`) |
| 4 | `upstreams.sh <P> --api-asset-id <A>` | `GET /api/policies/upstreams` | `upstreams[]` (`id`, `name`, `target`) |
| 5 | `runtime.sh <P>` | `GET /api/policies/instance-runtime` | must be `flexGateway` ≥ 1.14.0, else exit 3 |
| 6 | `policies.sh <P> --upstream-id <U>` | `GET /api/policies/list` (outbound) | `present` (exit 0) / `missing` (exit 1), `existing[]` |
| 7 | `apply-policy.sh [--validate\|--apply] <P> --api-asset-id <A> --upstream-id <U>` | `POST /api/policies/apply-outbound` | `ready` / `created` (`created[].id`) / `exists` (exit 1) |
| 7b | `update-policy.sh [--validate\|--apply] <P> --api-asset-id <A> --upstream-id <U> [--policy-id <id>]` | `POST /api/policies/update` | `ready` / `updated` (`updated[]`) / `missing` (exit 1); `policies[]` has `current`, `configuration`, `changed` |

`<P>` = `--org-id <O> --env-id <E> --instance-id <I>`. All `/api/*` requests go to `$MULESOFT_OMNI_URL`. `--upstream-id` is repeatable.

### Flow
1. Run steps 0–2 chained in one shell call (`&&`). If there's one environment, use it; otherwise ask with the host's interactive question tool when available, or in chat.
2. Step 3 with `--env-id`. Ask which LLM proxy (label = `label`, description = `id`, `status`, `api_asset_id`). Never guess.
3. Steps 4, 5 and 6 in one call. If several upstreams, ask which (default: all). If step 5 fails, stop and report. If step 6 says `present`, go to **Update** below instead of steps 4–5.
4. `apply-policy.sh --validate …` → show the `configuration` (secret is `***`) and target in one short message, then ask for explicit **Proceed / Cancel** approval. A suggested or preselected answer does not count as approval. Optional overrides only if the user asks: `--scope a,b`, `--credential-location body|header`, `--request-format urlEncoded|json`, `--caching-ttl`, `--token-fetch-timeout`.
5. `apply-policy.sh --apply …`, then `policies.sh … --upstream-id <U>` to confirm `present`.
6. Report: org, environment, LLM proxy (label + id), upstream (name + id), policy id, token endpoint, client ID.

#### Update (policy already present)
1. `update-policy.sh --validate …` (same flags as apply). It keeps the policy's other settings (e.g. `cachingTtl`, `scope`) and replaces `oauthService`, `clientId`, `clientSecret` with `salesforce-gateway.env`; config flags override only when passed.
2. Show, per policy: id, upstream, `changed` keys, and current → new for each changed key (`clientSecret` is always replaced; shown as `***`). If only `clientSecret` changed, say the policy already points at this app and the update only re-sets the secret. Ask for explicit **Update / Cancel** approval.
3. `update-policy.sh --apply …`, then `policies.sh … --upstream-id <U>` to confirm `present`. Report as in step 6 (status: updated).

### Policy defaults (from the UI)
`grantType: clientCredentials`, `credentialLocation: body`, `tokenRequestBodyFormat: urlEncoded`, `overwrite: true`, `tokenFetchTimeout: 15`, `allowRequestWithoutCredential: false`, `cachingTtl: 300`. Asset `credential-injection-oauth2` 1.3.0 (template 397).

## Secrets
Never read, cat, source or paste `salesforce-gateway.env` or `.mulesoft-token`, and never echo `MULESOFT_PASSWORD`. Scripts pass the password, token and client secret via stdin/env/temp files (chmod 600, deleted on exit), never argv or stdout. API error messages are redacted (known secret values and secret-looking JSON keys → `***`) before they're logged or emitted. The client ID and token endpoint are not secret.

## Known gaps
- No delete. Update re-uses the existing policy's `assetVersion`.
- Steps 2–7b not yet verified against a real environment (0–1 verified on a non-production environment only; 7b request shape from a UI capture).

## Troubleshooting

**Any script exits 4 (`unauthorized`):** the token in `./.mulesoft-token` expired or came from the wrong control plane. Check `MULESOFT_URL` equals `anypointUrl` in `$MULESOFT_OMNI_URL/.well-known/omni-configuration`, then re-run `login.sh`.

**`runtime.sh` exits 3:** the LLM Proxy isn't on `flexGateway` ≥ 1.14.0, which the outbound policy requires. Stop and report; upgrade the gateway first.

**`apply-policy.sh` returns `exists` (exit 1):** the policy is already on that upstream. Follow the **Update** flow instead.

**`SALESFORCE_GATEWAY_CLIENT_SECRET` missing from `salesforce-gateway.env`:** create-external-client-app ran without `-x`. Re-run it with `-x`, or have the user copy the secret in from Setup UI.

## Related Skills

- **skill create-external-client-app**: creates the Salesforce External Client Application and writes the `salesforce-gateway.env` this skill consumes. Run it first.
- **skill apply-policy-to-api-instance**: generic policy application for API instances that aren't LLM Proxies.
