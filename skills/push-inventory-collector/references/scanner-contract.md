# Agent Scanner push contract

Use this contract unchanged for every generated provider adapter. Provider
discovery and field mapping are dynamic; these scanner semantics are not.

## Contents

- Configuration and asset type
- ZIP contract
- Authentication directions
- Push and commit
- Ownership boundary

## Configuration and asset type

- Publish one invocation to one scanner configuration id.
- The configuration accepts exactly one type: `agent`, `mcp`, or `rest-api`.
- That type is chosen in the skill chat and written into the script as a
  source constant. The script does not accept `--asset-type` or
  `SCANNER_ASSET_TYPE`.
- Classify with that type's inventory probe (handshake, protocol, export), not
  the display name and not "every row from a shared list".
- Customer UX (flags, missing-value prompts, stderr steps, FAILED block, JSON
  stdout) is identical across providers and languages. Only provider auth fields
  and inventory calls change.
- Do not ask for separate configuration ids by asset subtype.
- Do not add a Java scanner, provider credential model, or provider request to
  Agent Scanner for a customer-hosted adapter.

## ZIP contract

Create one ZIP per asset with one top-level directory named by a stable provider
external id of at most 255 characters.

Required entries:

```text
<externalId>/specification/config.json
<externalId>/specification/<artifact-file>
```

Optional entries:

```text
<externalId>/instances/external.json      required in practice for agent, see below
<externalId>/instances/unmanaged.json
<externalId>/documentation/home.md
```

`instances/external.json` is `{"instances": {"<instance name>": {"consumerUrl": "<http or https URL>"}}}`. Each entry may also carry `tags`, `policies`, and `metadata`. `consumerUrl` is required and must be http or https. A zip with no `instances/` file publishes the asset with **no** instance. The scanner always sends an instances list on the push path, and an empty one means "publish none". For `agent`, always write one entry per serving endpoint.

`config.json`:

```json
{
  "name": "<display name>",
  "type": "<agent|mcp|rest-api>",
  "description": "<optional, at most 250 characters>",
  "properties": {}
}
```

`name` is required, at most 255 characters. `description` is optional. Publication keeps at most 250 characters, so write `abbreviate(description)`: over 250 characters, the first 247 plus `...`, as the managed `ProjectBundler` does. Do not put custom metadata in `description`.

`properties` is optional. The scanner stores it and uses it when deciding whether the asset changed. Publication does not copy it onto the Exchange asset. The published properties are `platform` and `provenance` only.

Artifact file by type:

| Type | Artifact | Validation |
|---|---|---|
| `agent` | `a2a-card.json`, `a2a-v1-card.json`, or `other-card.json` | Exchange agent-fabric `agent_card` / `agent_card_v1` / `other_card` (1.2609.1), then a callable HTTP URL via `url` or `supportedInterfaces` |
| `mcp` | `mcp-metadata.json` | Exchange `mcp_metadata` 1.2609.1. `transport.kind` is `streamableHttp`, `sse`, or `stdio`. `sse` needs `ssePath` (copy `path` into it when that is all the provider sent). The endpoint in `path` / `ssePath` must be a full http(s) URL: it is the only source of the MCP instance, and `instances/external.json` is ignored for MCP. `capabilities` is the four booleans `tools`, `resources`, `prompts`, `logging`, as managed writes them. Omit `platform`. Keep `protocolVersion` only for `2024-11-05`, `2025-03-26`, `2025-06-18`, or `2025-11-25`. Omit `serverInfo`. |
| `rest-api` | `oas.json` or `oas.yaml` | OpenAPI `3.x.y` or Swagger `2.0`, plus `info.title`, `info.version`, and `paths`. Preserve the provider export. |

The scanner validates the artifact exactly as uploaded (Draft 7). Its only rewrite moves a top-level `url` on a v1 card into `supportedInterfaces`. So:

- JSON `null` is rejected in every agent card field. Drop nulls before writing.
- `agent_card_v1` sets `additionalProperties: false` on every object. A v1 card with any key the schema does not define is rejected, for example a top-level `protocolVersion` or an interface `transport`.
- `agent_card` requires `name`, `description`, `version`, `protocolVersion`, `url`, `capabilities`, `defaultInputModes`, `defaultOutputModes`, and `skills`. Each skill requires `id`, `name`, `description`, and `tags`. `provider` requires `organization` and `url`.

Agent artifact: run `normalize_agent_card` from `agent-card-normalization.md`. It drops nulls, stamps the provider's invoke URL, fills the defaults, keeps only the keys the schema defines, and picks the artifact:

1. `supportedInterfaces` or `supported_interfaces` and no top-level `url` → `a2a-v1-card.json`.
2. Any other A2A card → `a2a-card.json`, with the missing required keys filled.
3. A card the provider catalog builds from provider-native, non-A2A fields → `other-card.json`.
4. No http or https URL after the stamp and the endpoint fallback (`agent-card-normalization.md`, Order step 6) → print the WARNING, set url to empty, write the zip, do not upload that agent (the scanner returns 422 for it), and commit with `complete: false`.

Missing `skills` or `protocolVersion` is not a reason to skip an agent that has an HTTP URL.

## Refusals

A refused `/push` or `/commit` returns `{"reason": "<code>", "message": "<text>"}`. Print both.

| HTTP | `reason` | Meaning |
|---|---|---|
| 400 | `MISSING_FILE`, `MULTIPLE_FILES` | Not exactly one zip part. |
| 400 | `ARCHIVE_UNREADABLE` | Not a readable zip. |
| 400 | `INVALID_ARCHIVE_LAYOUT` | Not one directory with `specification/config.json`. |
| 400 | `INVALID_ARTIFACT` | Artifact missing, or not an accepted file name. |
| 400 | `INVALID_COMMIT_REQUEST` | `/commit` without `workspaceRunId` and `complete`. |
| 401 / 403 | `UNAUTHORIZED`, `FORBIDDEN` | Token missing, or not entitled to this configuration. |
| 404 | `CONFIGURATION_NOT_FOUND` | Wrong org or configuration id. |
| 409 | `STALE_WORKSPACE_RUN` | The workspace run is no longer current. |
| 422 | `INVALID_PROJECT_CONFIG` | `config.json` lacks `name` or `type`. |
| 422 | `CLASSIFIER_MISMATCH` | `type` is not this configuration's asset type. |
| 422 | `ARTIFACT_SCHEMA_INVALID` | Schema failure. `message` holds up to three errors, each cut to 180 characters, with `/` shown as `.` and URLs removed. |
| 422 | `ARCHIVE_LIMIT_EXCEEDED`, `ASSET_CAP_EXCEEDED` | Zip too large, or the workspace is at its staged-asset cap. |
| 422 | `NOT_A_PUSH_CONFIGURATION` | The id is a pull scanner configuration. |

Reject a ZIP whose files are directly under `<externalId>/` without the
`specification/` directory. Require `config.json.type` to match the scanner
configuration asset type.

## Authentication directions

Provider credentials are used only by the generated script to read the customer
system. They never enter the ZIP or MuleSoft request. For AWS SigV4, select
`default-chain`, `profile`, or `access-keys` explicitly. Temporary `ASIA` keys
in access-keys mode require `AWS_SESSION_TOKEN` in the selected file or
parameters source. Do not prompt for that token. Strip wrapping quotes before
ASIA detection; see `generated-script-standard.md`.

MuleSoft authentication uses a Connected App client id and client secret scoped
for the customer's organization. Mint the bearer token with:

```http
POST {ANYPOINT_BASE}/accounts/api/v2/oauth2/token
Content-Type: application/x-www-form-urlencoded

grant_type=client_credentials&client_id=...&client_secret=...

The body is that one line and then ends. No trailing newline, no blank line, and no space after the secret. A trailing newline is sent as part of the secret, and the token request returns 401.
```

Do not send that token request as JSON. Never log the secret or bearer token.

Token and scanner share the user-supplied Anypoint host:

```text
scannerBase = trimTrailingSlash(ANYPOINT_BASE) + "/agent-scanner"
```

Do not ask for a scanner URL. The host is whatever the customer provided.
Do not emit `--scanner-base`, `SCANNER_BASE`, `localhost`, or `127.0.0.1`.
`--anypoint-base` is not "token only": push and commit use the same host
plus `/agent-scanner`. A 404 on that path is a wrong org id, configuration id,
or environment — not permission to point the script at a laptop.

## Push and commit

For every ZIP:

```http
POST {ANYPOINT_BASE}/agent-scanner/api/v1/organizations/{organizationId}/scanner-configurations/{scannerConfigurationId}/push
Authorization: Bearer <token>
Content-Type: multipart/form-data
file=<zip bytes>
```

Success is HTTP 202 (`PushWorkspaceUploadResponse`) with `assetId` (the ZIP's
single top-level project dir name), `action` (`created` or `replaced`), and
`workspaceRunId`. Require every successful upload in one invocation to return
the same workspace id. The same ZIP directory name replaces the staged object.
Exchange is not called. An id left out of a later `POST /push` stays staged.
Remove it before commit with `DELETE .../push/{externalId}`.

When the script needs a `workspaceRunId` without having uploaded yet
(empty-inventory `--allow-empty`):

```http
GET {ANYPOINT_BASE}/agent-scanner/api/v1/organizations/{organizationId}/scanner-configurations/{scannerConfigurationId}/workspace
Authorization: Bearer <token>
```

Success is HTTP 200 (`PushWorkspaceStateResponse`) with `workspaceRunId`,
`generation` (always 0, deprecated), `stagedAssetCount`, `assetCap`,
`remainingCapacity`, `hitAssetCap`, `commitAcceptedNotStarted` (always false,
deprecated), and `scanRunId`. After uploads, use the `workspaceRunId` from the
202 instead of this call.

Optional unstage of one staged asset:

```http
DELETE {ANYPOINT_BASE}/agent-scanner/api/v1/organizations/{organizationId}/scanner-configurations/{scannerConfigurationId}/push/{externalId}
Authorization: Bearer <token>
```

Success is HTTP 200 (`PushWorkspaceUnstageResponse`).

A partial workspace still calls this. A page cap, a dropped asset, or a failed
upload after another upload succeeded sends `complete: false` and does not ask.
A full success asks "Commit this scan? [y/N]". The default is no. `--commit` or
`PUSH_COMMIT` is that yes when there is no prompt. Match `yes` without regard
to case (`yes`, `Yes`, `YES`). Empty, `no`, and `No` are no. That yes sends
`complete: true`.

```http
POST {ANYPOINT_BASE}/agent-scanner/api/v1/organizations/{organizationId}/scanner-configurations/{scannerConfigurationId}/commit
Authorization: Bearer <token>
Content-Type: application/json

{"workspaceRunId":"<id>","complete":true}
```

Both `workspaceRunId` and `complete` are required; there are no defaults.
Success is HTTP 202 (`PushCommitResponse`) with `scanRunId` equal to the
committed `workspaceRunId`. After uploads, use the `workspaceRunId` from the
202. For empty-inventory `--allow-empty`, `GET .../workspace` first.

A generated script that calls `POST /seal`, `POST /complete`, or
`POST /push-assets` is a generation failure. The upload path is `/push` only;
`/assets` is not an alias. The JSON field `complete` is inventory completeness,
not the path.

JSON field `complete` is inventory completeness, not the HTTP method name.
`PUSH_COMMIT` matches `yes` without regard to case (`yes`, `Yes`, `YES`). Empty, `no`, and `No` are no. `--commit` is the same yes. It does not
turn a partial inventory into `complete: true`.

| Discovery/upload state | Complete behavior |
|---|---|
| First list page failed before any upload/workspace | Do not complete |
| Later list page failed after uploads established a workspace | Automatically complete `false` |
| Page/inventory cap reached | Automatically complete `false` when at least one upload established a workspace |
| Detail/export failure omitted an asset | Automatically complete `false` when a workspace exists |
| Any upload failed after another upload succeeded | Automatically complete `false` |
| Empty successful list | Do not complete unless the customer explicitly enabled an approved empty-inventory policy |
| Full list and every upload succeeded | Complete `true` |

`complete: false` publishes the pushed assets and must not retire assets that
were absent. A partial run still exits 2. A full success does not call
`/commit` unless they answer yes or set `--commit` / `PUSH_COMMIT` to `yes` in any case.

## Ownership boundary

The generated script owns provider authentication, discovery, mapping, local
artifact validation, ZIP construction, upload, and commit request.

Agent Scanner owns ZIP validation, workspace/run persistence, reconciliation,
review, Exchange versioning, and Project API publication. Do not duplicate or
bypass those server-side stages.
