---
name: push-inventory-collector
description: >-
  Generate one customer-hosted collector script that lists agents, MCP servers,
  or REST APIs, uploads each asset ZIP with POST /push, then finishes with POST
  /commit. TRIGGER when: the user asks to push inventory, generate a push
  script, How to Push, self-managed scanner, or download the collector skill.
  Trigger phrases include "push inventory", "generate a push script", "How to
  Push", "self-managed scanner", "collector skill", "POST /push", "POST /commit".
  DO NOT TRIGGER when: creating a pull scanner (skill setup-service-scanner) or
  running a hosted scan (skill run-service-scan-and-view-results).
license: Apache-2.0
compatibility: Requires a coding agent that can write files, plus the language the customer names at runtime.
allowed-tools: Bash Read Write Edit AskUserQuestion
metadata:
  author: MuleSoft
  version: "1.0.0"
---

# Push inventory collector

Generate one collector script for one self-managed scanner configuration. In the requested language, read the documented provider APIs, build one ZIP per asset, upload each ZIP, and commit the scan.

There is no universal provider credential set. There is no schedule on this scanner. Do not add a schedule, a last-run time, or a "run discovery" step.

## When to Use This Skill

**Use this skill when the user asks to:**

- Generate a collector script for a self-managed scanner
- How to Push, download the collector skill, or push inventory
- Write a script that calls POST /push then POST /commit

**Trigger keywords:** push inventory, push script, How to Push, self-managed scanner, collector skill, POST /push, POST /commit.

**Do NOT use this skill when:** creating a pull scanner that discovers from a connected cloud platform — use skill setup-service-scanner. Running a hosted scan and reviewing staging assets — use skill run-service-scan-and-view-results.

## Prerequisites

- Organization id and scanner configuration id copied from the self-managed scanner page
- A Connected App with client-credentials grant and `manage:exchange` on that organization
- The provider API specification they can paste or attach (OpenAPI, Postman, or a redacted request and response)
- Authentication documentation for those APIs, without secret values
- A language they can run on their machine

## Reference files

- **`references/scanner-contract.md`** — ZIP layout, POST /push multipart, POST /commit body. Read it before writing the upload and commit functions.
- **`references/generated-script-standard.md`** — runtime inputs, stderr stages, JSON stdout, mapping fingerprint. Read it when writing the script.
- **`references/provider-auth-resolution.md`** — inventory and authentication evidence, runtime credential inputs, and the mapping contract.
- **`references/agent-card-normalization.md`** — normalize agent cards and MCP metadata before writing the ZIP.
- **[Push scanner payload schemas](./references/push-scanner-payload-schemas.md)** — use the eight bundled schema files for offline validation.

## Workflow

### Rules that always apply

1. **Customer-facing words** — use the table below in every question, in `--help`, in the FAILED block, and in **Ways to run the script**. A wrong verb here is a generation failure.
2. **One question per response** — never combine asset type, inventory, auth, or language.
3. **Never ask for a provider name** — infer the provider from a usable spec. On an unreadable or incomplete spec, ask only the missing list, fetch, handshake, export, or auth piece.
4. **Never reorder** — skip a step only when this chat already answered it with usable data. Ask a step again when the previous answer was unreadable, the wrong kind of file, or missing a required piece.
5. **Do not create a scanner during generation** — do not log in, do not call Anypoint CLI, do not mint a token to discover an organization. Organization id and configuration id are values copied from the scanner page into the inputs file or the parameters.

Use these words. Do not hard-code a vendor, a non-production host, or a loopback address into a question or an example host. The example host is `https://anypoint.mulesoft.com`.

| Say | Do not say |
|---|---|
| script | adapter, collector, product command |
| input file, parameters, or prompts | three CLIs, CLI mode |
| self-managed scanner | self-serve, self-service, build your own |
| commit the scan | seal, seal the zip, complete and publish, publish to Exchange |

The upload call is `POST .../push`. The finish call is `POST .../commit`. The question is exactly: "Commit this scan? [y/N]". A generated script that calls `POST .../seal`, `POST .../complete`, or `POST .../push-assets` is a generation failure. The JSON body still has a boolean field named `complete`. That field is not the customer sentence.

Examples of an inventory (OpenAPI, a Postman collection, a redacted request and response) show the shape. They are not a menu and not a default. Language examples are not a fixed list. Do not default to one language.

A script that creates a configuration, calls `anypoint-cli`, or calls `GET /accounts/api/me` in order to invent an organization id is a generation failure. That auto-fill is later work. It is not this script.

The only customer questions in this chat are the quoted sentences in Steps 1–5, the missing-piece follow-ups, "Does this look fine?", and the generated script's "Commit this scan? [y/N]". Do not ask which provider.

### Step 1: Ask asset type

When the asset type is not already explicit, the whole message is:

"What asset type does this scanner configuration accept? Reply with one of: agent, mcp, or rest-api.

agent is one agent card. mcp is one MCP server card. rest-api is one API description. One script commits one of these, to one configuration."

Then stop.

Explicit means they wrote `agent`, `mcp`, or `rest-api`, or a harmless alias (`agents` → `agent`, `api` / `REST APIs` / `APIs` → `rest-api`, `MCP` / `MCP servers` → `mcp`). A provider name, a file name, or an operation name is not an asset type. Do not infer the asset type from a single-type contract. Inferring the type so generation can jump ahead is a generation failure.

### Step 2: Collect inventory

Once the type is known, the whole next message is:

"Please provide the API specification or documentation for the provider APIs that list and fetch these assets. OpenAPI or Swagger, a Postman or Insomnia collection, RAML, an API Blueprint, a GraphQL schema, an SDK reference, or a redacted request and response are examples, not required formats."

Then stop. Infer the provider from the supplied inventory. Use only the operations and inputs documented there, and ask for any missing piece.

Read what they attached. Then stop if it is not yet usable. Ask only the missing piece. One question per response.

- Unreadable, empty, unrelated, or not a spec or redacted request and response. Whole message: "This attachment is not a usable specification for listing and fetching these assets. Please attach or paste a valid API spec or a redacted request and response that includes those APIs."
- No list API for the type they named. Whole message: "This specification does not include an API that lists {agent|mcp|rest-api} assets. Please attach or paste that list API."
- Agent list without enough card fields. Whole message: "This specification lists agents but lacks the fields needed to build a card. Please attach the card or detail API, or a redacted response with those fields."
- MCP list without enough server metadata. Whole message: "Please attach the MCP server metadata API or the documented initialize and tools/list calls that provide those fields."
- REST list without an OpenAPI export or operation definitions. Whole message: "Please attach the OpenAPI export call or the operation definitions needed to build the API description."

A usable inventory describes the list operation and supplies the selected asset type's required source fields, directly in the list response or through documented detail, card, handshake, or export calls. Ask for authentication once those sources are known.

### Step 3: Collect authentication

Once the inventory is usable, the whole next message is:

"Please provide the authentication documentation needed to call those APIs. Include the token or signing request, the response, which field is a secret, and how a call is proven to be the right account. Do not paste secret values."

Then stop. A long-lived secret, a session token, and a private key are never typed into this chat. They belong in the inputs file or in the environment when the script runs.

If that document is missing a piece, ask only that piece. Whole message, fill one gap: "The authentication documentation is missing {the token or signing request|the response|which field is a secret|how a call is proven to be the right account}. Please add that piece. Do not paste secret values." Do not proceed to language until those four are present.

Use an authentication flow that the customer can run from their script environment. If the documentation depends on a service-side credential or session unavailable there, ask for an executable authentication flow before writing files.

### Step 4: Ask script language

Once auth is known, the whole next message is:

"Which script language should I use? Project conventions are optional. Any language you can run is acceptable. Named languages are examples, not a fixed list."

Then stop. Do not default to a language. Writing a file before they answer is a failure. If they name a language and omit conventions, write a plain script in that language.

Default script stderr the customer sees: the numbered step banner only when that step runs; after a successful list `listed N, matching M, skipped K`; then one line per **matching** asset (`type`, external id, display name); `No matching {ASSET_TYPE} assets found.` when M is 0; FAILED for real failures. Do not print skip ids, `skipping MCP`, or `not MCP` unless `--verbose`.

### Step 5: Show the mapping

**[GATE] WAIT for an explicit yes to "Does this look fine?" before writing files.**

When type, inventory, auth, and language are known, do not write files in that turn. Show the mapping in this order, then stop. Do not treat dumping the script as having shown the mapping.

1. What was collected, in plain English: the list and detail calls, the auth field names (not values), the language, and the one asset type.
2. One row per inventory call. Columns: Call, Request, Response field, Zip path.
3. One row per field the ZIP will contain. Columns: Source, Sent as, Required. Cite the operation and response path, or identify the approved constant or default. Resolve every required source before asking for approval. For agents, include the documented invoke endpoint or the endpoint field, the card fetch URL for resolving a relative URL when available, and the `instances/external.json` `consumerUrl`. If no documented field holds the endpoint, ask: "Some agent cards may have no http or https URL. Which field in the list or detail response holds the agent's endpoint URL? Reply with the field path, or none." Use the existing external ID when supplied for a previously pushed asset. Otherwise map a stable unique ID from the inventory.
4. Show one representative asset using the approved source fields and defaults. For agents, show the normalized card and, when it has an HTTP(S) endpoint, `instances/external.json`. For MCP, show `mcp-metadata.json`, including the full HTTP(S) endpoint for a remote transport. For REST APIs, show the OpenAPI or Swagger artifact. Use the artifact rules in **ZIP and push**.
5. How the zip is uploaded after they run the script: `POST {ANYPOINT_BASE}/agent-scanner/api/v1/organizations/{org}/scanner-configurations/{config}/push` is the zip as multipart part `file`, filename `{externalId}.zip`. Not JSON. Finish is a separate `POST .../commit`. The customer question is "Commit this scan? [y/N]". Do not name `/push-assets`, `/complete`, or `/seal`.
6. Script architecture: the function names to write (provider login, list, shape zip, token, upload, optional commit, print status) and the numbered stderr steps below.
7. Flags, environment variables, prompts, and which of those are secret. Same names as **The script**. `--help` three columns: Prompt label, Parameter flag, Input file key.
8. Ask exactly: "Does this look fine?"

Do not show Prerequisites or Ways to run the script in this turn. Those come after the files exist. Showing them before they say yes is a generation failure.

If they say no, ask which row is wrong, fix the table, and ask again. Still do not write files. If they say yes, write the two files. After the files exist, show Prerequisites, then Ways to run the script in this order: interactive, parameters, input file, and the full `inputs.env` as a fenced block named `inputs.env` so they can download it. Do not ask "Does this look fine?" after writing.

That yes is the only approval. The script is not written until they say yes, so a run does not ask them to approve the mapping again and does not refuse live because a fingerprint is pending. Record the approved rows as `MAPPING_FINGERPRINT`: canonical JSON, UTF-8, keys sorted, `{"assetType":"...","rows":[{"source":"...","sentAs":"...","required":true}]}`, rows in the order shown, SHA-256 hex. That value is a record of the chat yes. It is not a second question.

Classify each asset by the documented type field or protocol probe. Skip other types from a shared list. Count skips and print their details only under `--verbose`. Treat authentication, listing, and upload failures as errors. For agents without an HTTP(S) endpoint, follow the inspect-only path in **ZIP and push**.

### Step 6: Write the two files

Two files, in the language they named. No markdown guide. The chat already showed the mapping. Prerequisites and Ways to run come after these files exist.

1. The script. One run lists the assets, checks each matching object, uploads each matching one, and then either commits the scan or stops. Zero matching assets stop after list/shape: no MuleSoft login. The asset type is a source constant (`ASSET_TYPE`). The script does not accept `--asset-type`, `SCANNER_ASSET_TYPE`, or an environment variable that switches type.
2. An inputs file, `inputs.env`, written to disk beside the script and shown again as a fenced block named `inputs.env` so the customer can download it. The block contains the whole file. A chat that only prints the command `--input-file inputs.env` is a generation failure. Every secret value is empty. Non-secret placeholders are obvious fakes, never a real id from this chat. Mark each line `(required)` or `(optional)` in a comment.

Do not write a pipeline, a container, a schedule, or a second library.

`inputs.env` always contains these MuleSoft lines, then the provider keys from the auth they described:

```
# (required) Anypoint host. Example: https://anypoint.mulesoft.com
ANYPOINT_BASE=
# (required) Organization id, copied from the scanner page
ANYPOINT_ORG_ID=
# (required) Scanner configuration id, copied from the scanner page
SCANNER_CONFIGURATION_ID=
# (required) Connected App client id
ANYPOINT_CLIENT_ID=
# (required) Connected App client secret. Leave empty in chat. Fill this on the machine that runs the script.
ANYPOINT_CLIENT_SECRET=
# (optional) Commit the scan without a prompt. yes or no, any case. Default no.
PUSH_COMMIT=
```

Append one line per provider credential the script will actually ask for, with `(required)` or `(optional)`. Do not copy a credential set from a different provider. A session token, a private key, or any other long secret is `(required)` only when their auth document says the call fails without it.

When the authentication documentation offers more than one credential source, ask which source to use before the mapping. Use the selected named profile, runtime identity, or direct credentials as documented. Record the selection in unattended inputs and use only that source at runtime.

Read **The script**, **One input mode**, **ZIP and push**, and `references/scanner-contract.md` before writing. Read `references/generated-script-standard.md` for output and `references/provider-auth-resolution.md` for provider authentication.

### Step 7: Verify generation and show how to run

After the two files exist, show Prerequisites, then **Ways to run the script** in this order: interactive, parameters, input file, and the full `inputs.env` as a fenced block named `inputs.env` so they can download it. Do not ask "Does this look fine?" after writing.

Run the language checker in **Same job, any language** on the generated file. Search for forbidden patterns (`json=` or `"Content-Type": "application/json"` on `/push`, `POST .../seal`, `POST .../complete`, `--client-secret`, `args.[a-z]+-`). If the checker cannot run here, search the file for those patterns. For `agent`, also check that the artifact follows the normalization rules, omits nulls, writes `{id}/instances/external.json` for every agent with an http(s) endpoint, and writes no `instances/` and no upload for an agent without an HTTP(S) endpoint. Do not declare completion until the file parses in the named language and those searches are clean.

## Connected App

The script logs in to Anypoint with one Connected App: client id and client secret, grant `client_credentials`. It never asks for an Anypoint username or password.

An Organization Administrator creates the app once, in Access Management, before they run the script. The script cannot create it.

1. Access Management → Connected Apps → Create App.
2. Type: App acts on its own behalf (client credentials).
3. Add scope `manage:exchange` and apply it to this organization. A token without that scope is rejected.
4. Save. Copy the client id. Store the client secret as `ANYPOINT_CLIENT_SECRET`. Do not paste it into this chat.

If the configured scanner rejects the asset type, report the response and have the customer confirm the configuration ID and type.

Token request, in every language: `POST {ANYPOINT_BASE}/accounts/api/v2/oauth2/token` with `Content-Type: application/x-www-form-urlencoded` and body `grant_type=client_credentials&client_id=...&client_secret=...`. Never JSON. The body is that one line and then ends. No trailing newline, no blank line, and no space after the secret. A trailing newline is sent as part of the secret, and the token request returns 401.

## What the script does

For every live or dry run, the generated script creates a local support folder before validating inputs. Save a copy of the script being run and a redacted `output.txt` covering scanning, pushing and publishing. Follow **Support folder** in `references/generated-script-standard.md` for contents, phase outcomes and failure handling.

Inside that one run the script prints a numbered step banner on stderr only when that step runs, then stops. Do not split them across programs. Do not print a later banner after the run has stopped.

```
── Step 1: provider login
── Step 2: list assets
── Step 3: shape zips
── Step 4: MuleSoft login
── Step 5: publish
── Step 6: commit
```

`--dry-run` stops after step 3. There is no MuleSoft login and no secret prompt. That skip is success.

After step 3, if discovery succeeded and zero assets matched `ASSET_TYPE`:
- Print `No matching {ASSET_TYPE} assets found.` on stderr (`agent`, `mcp`, or `rest-api`).
- Print the JSON object on stdout (`ok` true, that type's count `0`, `skipped` for classified-away and handshake skips, empty publish ids).
- Exit 0.
- Do not print Step 4, 5, or 6. Do not prompt for the Connected App secret. Do not call `/push` or `/commit`.
- `--dry-run` uses this same stop.
- Live exception only: `PUSH_ALLOW_EMPTY=yes` continues to `GET .../workspace` and the empty-commit path in step 5.

1. Read inputs. See **One input mode**.
2. Call the documented provider APIs with the selected credentials. Follow list pages in cursor order until the list ends or a page cap is hit. For each supported asset type (`agent`, `mcp`, or `rest-api`), generate bounded concurrent discovery in the requested language. Process records in batches of up to 50 and overlap independent provider calls across assets as described in **Concurrent asset discovery** in `references/generated-script-standard.md`. Use the same discovery path in live and dry-run modes. If the list call itself fails, exit 2 and do not commit. After a successful list, print one summary line: `listed N, matching M, skipped K`. Do not print one line per skipped id unless `--verbose`.
3. For each matching asset, build the object from the mapping they accepted. For `agent`, follow `references/agent-card-normalization.md`. The script drops nulls, stamps the provider's invoke URL, fills the defaults, keeps only the keys the schema allows, applies the endpoint fallback (relative `url` against `base_url`, then the first http(s) `additionalInterfaces` url, then the endpoint field named in the mapping), and picks the artifact. Do not print FAILED because `skills` or `protocolVersion` is missing. When an agent has no http or https URL after the stamp and the endpoint fallback, print the missing-endpoint warning, set its url to empty, write its zip, and do not upload it; the scan then commits with `complete: false`. Print FAILED and do not upload that object when an `mcp` or `rest-api` required field is missing. An invalid object is the script's fault. Print each matching asset on its own line: type, external id, display name. Print the zip path `{id}/specification/config.json` plus the artifact. A zip that uses `{id}/config.json` (no `specification/`) is a generation failure.
4. Upload each valid ZIP with `POST {ANYPOINT_BASE}/agent-scanner/api/v1/organizations/{org}/scanner-configurations/{config}/push`. The body is the zip bytes, not JSON. `Content-Type` is `multipart/form-data` with exactly one part named `file`, filename `{externalId}.zip`, part `Content-Type: application/zip`. HTTP 202 JSON is `{assetId, action, workspaceRunId}`. Keep that `workspaceRunId`. Every later upload in this run must return the same id. A refusal is FAILED, with the response body. The same provider id replaces the staged object. Publication begins after commit. An id uploaded earlier and absent from this list stays staged until `DELETE .../push/{externalId}`. Omission is not deletion. HTTP 415 means this POST was not a zip part named `file` (JSON body, `application/x-www-form-urlencoded`, `Content-Type: multipart/form-data` with no boundary, or a boundary that starts with `=`). A generated script that posts JSON to `/push`, uses `json=`, sets `Content-Type: application/json` on `/push`, or names the part anything other than `file` is a generation failure.
5. Close the workspace and declare completeness separately. `workspaceRunId` comes only from a 202 `/push` (or `GET .../workspace` when `PUSH_ALLOW_EMPTY=yes` and nothing was uploaded). Inventing `run-…` or posting `/commit` without that id is a generation failure. Zero accepted uploads: do not call `/commit`.
   - If at least one upload was accepted and a page cap, a failed per-asset discovery call, or a failed upload left the inventory incomplete: `POST .../commit` with `{"workspaceRunId":"<id from 202>","complete":false}`. Do not ask. `complete:false` is upsert only. It must not be `true`.
   - Discovery finished without omissions and every upload succeeded: ask on a TTY, "Commit this scan? [y/N]". The default is no. `--commit` or `PUSH_COMMIT` is the yes when there is no TTY. Match `yes` without regard to case: `yes`, `Yes`, and `YES` are yes. Empty, `no`, and `No` are no. Yes sends `POST .../commit` with `"complete":true`. No uploads and does not commit.
   - An empty successful list does not commit unless they also set `PUSH_ALLOW_EMPTY=yes`.
6. Print one JSON object on stdout: counts, `truncated`, `workspaceRunId`, `scanRunId`, and whether the scan was committed. Exit 0 when nothing failed. Exit 2 when listing, a required per-asset discovery call, an upload, or a requested commit failed.

`complete: true` means this list is the full inventory, so the scanner may retire assets that were not in the list. `complete: false` means upsert only.

The upload is one ZIP per asset because that is the API. The customer confirms the mapping and the sample JSON. Do not spend the chat on archive layout. The script still produces a valid ZIP: one directory whose name is the provider's stable id, `specification/config.json` with `name` and `type`, and the artifact next to it (`a2a-card.json`, `a2a-v1-card.json`, or `other-card.json`, `mcp-metadata.json`, or `oas.json` / `oas.yaml`). For `agent` with an http(s) endpoint, it also writes `instances/external.json` with the endpoint. Without it the agent is published with no instance. The one exception is an agent with no http or https endpoint (`references/agent-card-normalization.md` Order step 7): its inspect zip has no `instances/` folder and is never uploaded.

Live stderr after MuleSoft values resolve (non-secrets in full; secret presence only):

```
Anypoint host: https://anypoint.mulesoft.com
Anypoint Organization ID: …
Scanner Configuration ID: …
Connected App Client ID: …
Connected App Client Secret: set
```

Ask only the missing ones. `--dry-run` must not prompt for those Anypoint rows.

## One input mode

One run uses one value source. `--help`, `--dry-run`, `--verbose`, and `--commit` do not select an input mode. Derive provider inputs from the approved authentication documentation.

Inside the chosen source, every field uses this fill order. A variable already in the shell fills the value. It does not switch the source, and a blank prompt must not erase it.

1. Command flag already set → use it. Do not prompt.
2. Else the environment variable.
3. Else the `--input-file` / `PUSH_INPUT_FILE` key, when that source is the input file.
4. Else a TTY prompt in this same process. Hide a secret. An empty answer keeps step 2.
5. Else, not a TTY → `FAILED` naming the missing input.

Three ways to supply values. They are OR.

1. **Input file.** `--input-file` or `PUSH_INPUT_FILE` is set. Every required value, including secrets, is in that file. A missing required key is FAILED. `--dry-run` and `--commit` may be added. They do not switch the run to parameters mode.
2. **Parameters.** A value flag is on the command line, and no input file is set. Value flags are `--anypoint-base`, `--org`, `--config`, `--client-id`, and those required for the approved provider inputs. Read secrets from the environment. Report missing required values without prompting.
3. **Prompts.** No input file and no value flag, and stdin is a TTY. `--dry-run` alone is this mode. Ask only for a label that is still empty after the environment. A secret already in the environment is not asked again.

`--dry-run` does not call the scanner. It does not require the Anypoint host, organization id, configuration id, client id, or client secret. It still needs the provider credentials that list the assets.

No file, no value flag, and no TTY → FAILED naming the missing input.

## Provider authentication

Use the documented credential names and the customer-selected authentication flow. When they select a profile or runtime identity, use the provider SDK or CLI session. When they select direct credentials, resolve the required values for that mode, including a temporary token when applicable. Use a hidden prompt for secrets in interactive mode. Complete the documented identity or safe read check before fetching inventory. Provider credentials are used only with the provider.

## The script

Flags, same spelling in every language: `--dry-run`, `--input-file`, `--anypoint-base`, `--org`, `--config`, `--client-id`, `--commit`, `--verbose`, `--help`. The asset type is a source constant. Add value flags for non-secret provider inputs required by the approved authentication documentation.

`--help` exits 0 and lists the prompt label, parameter flag, and input file key for every input. List Connected App fields first, including the secret input through `ANYPOINT_CLIENT_SECRET`, the input file, or a hidden prompt. Then list the approved provider inputs. Explain `--dry-run` and `--commit`. Use this usage text for the Connected App fields:

```
Inputs and where to obtain them:
  --anypoint-base / ANYPOINT_BASE: Anypoint host. Scanner path is that host plus /agent-scanner.
    Example US production: https://anypoint.mulesoft.com
  --org / ANYPOINT_ORG_ID: organization id from the Exchange scanner page
  --config / SCANNER_CONFIGURATION_ID: configuration id from that same page
  --client-id / ANYPOINT_CLIENT_ID: Connected App Client ID
  Connected App Client Secret: ANYPOINT_CLIENT_SECRET, matching --input-file key, or hidden
    prompt labeled "Connected App Client Secret". Never a process argument. No --client-secret.
```

Python argparse dests use underscores (`args.anypoint_base`). `args.approve-mapping` is a generation failure. After writing, search the script for `args.[a-z]+-`. Any match is a failure.

`--dry-run` builds the objects on disk and does not call the scanner. It does not commit. It does not prove the server will accept the object. The server check happens on upload. Say that in the help text and in **Ways to run the script**.

A generated script that posts to `localhost`, `127.0.0.1`, a laptop port, or any URL other than `{ANYPOINT_BASE}/agent-scanner` is a generation failure. There is no `--scanner-base` and no `SCANNER_BASE`.

## Ways to run the script

After the two files exist, the chat shows this section in this order, then it stops: interactive, then parameters, then the input file. The command is whatever runs the file they asked for. Do not show a Python, Bash, Java, or Go command unless that is the language they named. The blocks below use `<run> <script>` as the shape. `--help` uses the same three columns: prompt label, parameter flag, input file key.

### Prerequisites

- The language runtime they named is installed, including any library their auth document requires.
- A Connected App client id and secret, as in **Connected App**.
- The organization id and the configuration id, copied from the self-managed scanner page. The script does not look these up and does not create them.
- The approved provider session or credentials, supplied through the documented profile, runtime identity, environment, input file, or hidden prompt.

### Prompts

```
<run> <script>
```

The script asks once for each required value that is still empty, then uploads. At the end it asks "Commit this scan? [y/N]". Pressing Enter means no.

### Parameters

```
export ANYPOINT_CLIENT_SECRET="..."
export PROVIDER_SECRET="..."
<run> <script> \
  --anypoint-base https://anypoint.mulesoft.com \
  --org YOUR_ORG_ID \
  --config YOUR_CONFIGURATION_ID \
  --client-id YOUR_CLIENT_ID \
  --commit
```

`--commit` answers yes. Without it, the script uploads and leaves the scan uncommitted. Replace `PROVIDER_SECRET` with the documented name when the chosen auth flow requires a secret.

### Input file

The file `inputs.env` is a downloadable file, written beside the script, and its full text is in the chat as a block named `inputs.env`. They fill the empty secrets on the machine that runs the script, then:

```
<run> <script> --input-file inputs.env
```

`PUSH_COMMIT` commits the scan when its value is `yes` in any case (`yes`, `Yes`, `YES`). Empty, `no`, and `No` do not.

### Dry-run and help

```
<run> <script> --help
<run> <script> --dry-run
<run> <script> --input-file inputs.env --dry-run
```

`--help` lists the inputs. `--dry-run` writes the objects locally and does not contact the scanner.

In **Ways to run the script** and `--help`, explain that each run prints the path to its support folder on stderr. If a run fails, the customer can review the script and `output.txt` in that folder and attach the folder to their Salesforce Support case.

## Failures

Every failure prints this on stderr and exits 2:

```
FAILED step=<name> http=<code>
where: <call>
request: <method and path, no secrets>
response fields: <names only>
why: <one sentence>
body: <response snippet with secrets removed>
next: <what to fix>
```

Do not print only `HTTP Error 503:` or a traceback.

| http | why | next |
|---|---|---|
| 0 / connection refused | Cannot reach that Anypoint host. | Confirm `--anypoint-base` / `ANYPOINT_BASE` is reachable. Token and push both use `{that host}/agent-scanner`. |
| 401 / 403 | Connected App rejected. Wrong secret, or missing `manage:exchange` on this organization. | Reset the secret on the same app as the client id. Scope it to this org. |
| 404 | Org id, configuration id, or `/agent-scanner` path is wrong on this Anypoint host. | Stay on `{ANYPOINT_BASE}/agent-scanner`. Copy both ids from the Exchange scanner page. |
| 400 / 422 | Zip refused. Read `reason` in the JSON body and use its row below. | Print `reason` and `message` from the body. |
| 400 `MISSING_FILE` / `MULTIPLE_FILES` | The POST did not carry exactly one zip part. | Send one part named `file` per request. |
| 400 `ARCHIVE_UNREADABLE` | The bytes are not a readable zip. | Write the zip with the language's zip library. Do not send a path or base64. |
| 400 `INVALID_ARCHIVE_LAYOUT` | The zip must hold one top-level directory with `specification/config.json`. | Path must be `{id}/specification/...`. Unzip and check. |
| 400 `INVALID_ARTIFACT` | No accepted artifact file name next to `config.json`, or more than one. | Write exactly one artifact from **ZIP and push**. |
| 400 `INVALID_COMMIT_REQUEST` | `/commit` needs `workspaceRunId` and `complete`. | Send both. Use the id from a 202 `/push`. Do not invent the workspace id. |
| 422 `INVALID_PROJECT_CONFIG` | `config.json` is missing `name` or `type`. | Write both. `name` is at most 255 characters. |
| 422 `CLASSIFIER_MISMATCH` | `type` does not match this configuration's asset type. | Use the configuration that accepts this `ASSET_TYPE`. |
| 422 `ARTIFACT_SCHEMA_INVALID` | The scanner refused the card: `<body.message>`. | Read the validation message and check the artifact against its schema. For `agent`, a rule in `references/agent-card-normalization.md` is missing from the script. Fix the script, not the customer's card. |
| 422 `ARCHIVE_LIMIT_EXCEEDED` / `ASSET_CAP_EXCEEDED` | The zip is too large, or this workspace already holds the maximum number of staged assets. | Shrink the artifact, or commit the scan and run again. |
| 422 `NOT_A_PUSH_CONFIGURATION` | This configuration id is a pull scanner. | Copy the id of the self-managed scanner. |
| 409 `STALE_WORKSPACE_RUN` | The workspace moved on since this run's first upload. | Run the script again. Do not reuse an old `workspaceRunId`. |
| 415 | `/push` did not receive a zip. The endpoint consumes `multipart/form-data` part `file`. | POST the zip bytes. Do not JSON. Boundary must not start with `=`. With `requests`, use `files=` and do not also set `Content-Type`. |
| 503 | Scanner or a proxy in front of it is down. | Retry when the operator says the scanner is healthy. |

JSON stdout must include `ok`, `truncated`, asset counts by type, `skipped`, `failures`, and `publish` with `uploaded`, `failed`, `completed`, `workspaceRunId`, `scanRunId`, `notes`.

Read configuration id from `--config`, `SCANNER_CONFIGURATION_ID`, then `SCANNER_CONFIG_ID`. One id. Zip `type` is the source constant `ASSET_TYPE`. A customer script that can emit more than one zip type is a generation failure.

## Consistent script interface

Keep common flags, numbered stderr stages, the FAILED block, and JSON output consistent across languages and providers. The customer-approved API and authentication documentation determine the provider operations and credential fields.

## Same job, any language

Whatever they named (Python, Bash, Node, Java, Go, PowerShell, or another runtime) the generated file must parse in that language and do the same job: documented provider authentication, list one zip type, MuleSoft token, `POST .../push`, optional commit, FAILED block, JSON stdout. Do not emit Python because Bash is hard.

Run these on the generated file before claiming it works. If the checker cannot run here, search the file for the forbidden patterns.

| They asked | Must pass |
|---|---|
| Python | `python3 -m py_compile FILE`. Search for `args.[a-z]+-`. Any match fails. |
| Node / `.mjs` | `node --check FILE`. |
| Bash | `bash -n FILE`, then search for `}}}}` and `--region ${`. Any match fails. |
| Java | project compile. |
| Go | `go build`. |
| Other | that project's syntax check. |

For Bash, resolve each input source in separate assignments and quote every expansion. Use the provider SDK or CLI when the inventory or authentication contract specifies one.

## ZIP and push

One asset is one zip. The zip has one top-level directory. That directory name is the external id, at most 255 characters, the provider id, not the display name.

`specification/config.json`:

```json
{ "name": "<display name>", "type": "agent", "description": "<optional, max 250 chars>" }
```

`type` is the baked `ASSET_TYPE` and must match that configuration.

`description` is optional. Publication keeps at most 250 characters, so the script shortens longer descriptions to the first 247 characters plus `...` and omits it when it is empty. The card keeps the full text. `name` is at most 255 characters. For `agent`, `name` and `description` come from the normalized card. Do not put custom metadata in `description`.

`config.json` may include a `properties` object. Custom properties in this object do not appear on the published Exchange asset. The published properties are `platform` and `provenance` only. There is no custom metadata field on the card.

Validate artifact JSON with the bundled version `1.2609.1` schemas listed in `references/push-scanner-payload-schemas.md`. Resolve each schema reference relative to its containing file. Drop JSON `null` values from agent cards. Remove keys the A2A v1 schema does not define.

Agent artifact: follow `references/agent-card-normalization.md`, in its order:

1. Drop nulls, recursively.
2. If no card is available, synthesize one only when the approved mapping defines the required source fields.
3. Write `a2a-v1-card.json` for an A2A card with `supportedInterfaces` or `supported_interfaces` and no top-level `url`. Write `a2a-card.json` for other A2A cards. Write `other-card.json` when the approved mapping builds the card for a provider-native protocol. When that mapping uses the v0.3 payload shape, preserve `protocolVersion` and `capabilities`.
4. Stamp the documented invoke URL when the approved mapping supplies one.
5. Rebuild through the schema allowlist and fill the defaults. A missing `skills`, `protocolVersion`, `version`, or mode array is filled. It is not FAILED.
6. With no stamp and no http or https endpoint, apply the endpoint fallback, for every provider: a relative `url` resolved against `base_url`, then the first http(s) `additionalInterfaces[].url`, then the endpoint field named in the mapping. Never invent a host or a scheme.
7. WARNING step=shape zips http=n/a when no http or https URL exists after the stamp and the fallback. The whole message: "WARNING: the URL for this agent was not identified correctly. Provide the correct http or https URL for this agent in the provider, or name the field that holds it in the mapping row 'Endpoint when the card has no http(s) URL'. The url is set to empty and this agent is not uploaded." Set the url to empty, write the zip without `instances/`, and do not upload it: the push scanner refuses it with 422. Count it in `notUploaded`, and commit with `complete: false`.

Missing `skills` or `protocolVersion` is not a reason to skip an agent that has an HTTP URL.

Agent instances: when the agent has an http(s) endpoint, write `{id}/instances/external.json` as `{"instances":{"<name>":{"consumerUrl":"<endpoint>"}}}`, with one entry per serving endpoint. The one exception is an agent with no http or https endpoint (`references/agent-card-normalization.md` Order step 7): its inspect zip has no `instances/` folder and is never uploaded. Without it, the agent is published with no instance. `consumerUrl` must be http or https. Optional `{id}/documentation/home.md` becomes the asset's home page.

MCP (`mcp-metadata.json`), from agent-fabric `mcp_metadata` 1.2609.1. Do not apply a stricter local subset.

- `transport` is required. `kind` is `streamableHttp`, `sse`, or `stdio`. `streamableHttp` needs only `kind`; `path` is optional. `stdio` needs only `kind`; `instructions` is optional. `sse` needs `kind` and `ssePath`. If the provider stored the endpoint in `path`, copy that value to `ssePath` and omit `path`. Do not fail that server.
- Follow the MCP card rules in `references/agent-card-normalization.md` (**MCP card**).
- `transport.path` (or `ssePath` for `sse`) is the full http(s) endpoint. The push scanner builds the MCP instance only from it and ignores `instances/external.json`. A relative path such as `/mcp` publishes the server with no instance.
- `capabilities` is the four booleans `tools`, `resources`, `prompts`, and `logging`, each true when the server returned that key. With no handshake, all four are false.
- Omit `platform`. A pushed asset is always `Customer Upload`.
- `protocolVersion` is optional. Keep it only when it is `2024-11-05`, `2025-03-26`, `2025-06-18`, or `2025-11-25`. Otherwise omit it. Do not fail the server.
- Omit `serverInfo` and any other top-level field outside `protocolVersion`, `transport`, `provider`, `capabilities`, `logging`, `tools`, `resources`, `resourceTemplates`, `prompts`, `platform`, `securitySchemes`, `connections`, and `provenance`. Omitting `serverInfo` is not a failure.
- A `tools` item needs `name`. A missing `inputSchema` becomes `{"type":"object"}`. Keep `name`, `description`, and the fields allowed by the MCP schema. A `resources` item needs `name` and `uri`. A `prompts` item needs `name`. A `resourceTemplates` item needs `name` and `uriTemplate`. Omit an item that lacks its required fields.
- Missing `transport`, or a `kind` other than those three, is FAILED. Do not upload that server.

REST (`oas.json` or `oas.yaml`). Preserve the provider's OpenAPI or Swagger export and apply only transformations in the approved mapping. If the inventory provides enough operations and metadata to build a description, show that mapping for approval before generating it.

- OpenAPI 3: `openapi` matches `3.x.y`, plus `info.title`, `info.version`, and `paths` (an object; it may be empty).
- Swagger 2: `swagger` is `2.0`, plus `info.title`, `info.version`, and `paths`.
- Do not require `servers`, security, or a non-empty `paths` object.
- Missing `info.title`, `info.version`, `paths`, or a spec version is FAILED. Do not upload that API.

Push, to that one configuration id. `/push` is the zip.

```http
POST {ANYPOINT_BASE}/agent-scanner/api/v1/organizations/{ANYPOINT_ORG_ID}/scanner-configurations/{configId}/push
Authorization: Bearer <token>
Content-Type: multipart/form-data; boundary=----pushcollector7b1c

------pushcollector7b1c
Content-Disposition: form-data; name="file"; filename="{externalId}.zip"
Content-Type: application/zip

<zip bytes>
------pushcollector7b1c--
```

Use the multipart support in the customer’s HTTP client. Let the client generate the boundary and its matching Content-Type header. Send the ZIP bytes as the single file part shown above.

HTTP 202 body has `workspaceRunId`. Read it. A generated script that calls `POST .../push-assets` is a generation failure.

2. Finish with `POST .../commit` `Content-Type: application/json` `{"workspaceRunId":"<id from 202>","complete":true|false}`. The customer question is "Commit this scan? [y/N]". A generated script that calls `POST .../complete` or `POST .../seal` is a generation failure. A generated script that POSTs `/commit` when every `/push` failed, or with a homemade `run-` id, is a generation failure.

The zip **must** contain `{externalId}/specification/config.json` and `{externalId}/specification/<artifact>`. For an uploaded `agent`, it also contains `{externalId}/instances/external.json`. The one exception is an agent with no http or https endpoint (`references/agent-card-normalization.md` Order step 7): its inspect zip has no `instances/` folder and is never uploaded. `{externalId}/config.json` at the top of the zip is invalid.

## Best Practices

- **One question per turn.** ✅ the quoted sentences in **Workflow**. ❌ combining asset type, inventory, auth, or language in one reply.
- **Infer the provider; never ask its name.** ✅ read the attached spec. ❌ "which provider?". On an invalid spec, ask for the missing list, fetch, handshake, export, or auth piece.
- **Mapping gate.** ✅ show the mapping, then wait for "Does this look fine?". ❌ writing files in the mapping turn. ❌ treating a script dump as the mapping.
- **Quiet skips.** ✅ `listed N, matching M, skipped K` plus matching asset lines. ❌ skip ids, `skipping MCP`, or `not MCP` unless `--verbose`.
- **Omission is not deletion.** ✅ `DELETE .../push/{externalId}` only when they ask to unstage. ❌ DELETE because a second run's list is shorter.
- **Baked asset type.** ✅ `ASSET_TYPE` constant. ❌ `--asset-type` or an environment variable that switches type.

## Troubleshooting

**HTTP 415 on POST /push:** the body was not a ZIP as multipart part `file`. JSON, `json=`, `Content-Type: application/json`, a missing boundary, or a boundary that starts with `=` all produce 415. Send one ZIP file part and let the HTTP client generate the multipart boundary.

**No inventory file in this skill:** this package does not ship provider OpenAPI files. If they ask which file to open, ask them to paste or attach their own specification.

**Invalid or incomplete spec:** do not invent calls and do not ask which provider. Ask for the missing list, fetch, handshake, export, or auth piece using the questions in **Workflow**.

**Provider authentication unavailable in the script environment:** ask for authentication documentation for a flow the customer can run there.

**Zero matching assets:** print `No matching {ASSET_TYPE} assets found.`, print JSON, exit 0. Do not call /push or /commit.

**HTTP 401/403 on /push or /commit:** Connected App missing `manage:exchange`, wrong organization, or the configuration is not a self-managed scanner they can write.

## Related Skills

- **skill setup-service-scanner**: Create a pull scanner configuration that discovers assets from a connected cloud platform.
- **skill run-service-scan-and-view-results**: Run a hosted scan and review discovered staging assets.
