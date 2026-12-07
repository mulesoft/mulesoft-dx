# Generated script standard

Apply this standard in the customer's requested language and project style.

## Contents

- Runtime inputs
- Provider authentication
- Authentication-family completeness
- Human-readable execution
- Mapping review
- Structured final result
- Customer guide
- Validation and approval gates
- Language parity
- Identical customer UX

## Runtime inputs

Generate an input manifest in the customer guide with one row per value:

| Input | Side | Purpose | Required when | Secret | Accepted runtime sources | Prompt label | Validation | Obtained from | Evidence |
|---|---|---|---|---|---|---|---|---|---|

Derive provider rows from the customer's approved inventory and authentication documentation. Include only fields required for the selected operations and auth method. Preserve the documented field names, required conditions, validation, and scope. Document where to get each input and the least-privilege access required.

One run uses one input mode. The modes are OR. Do not cascade.

1. File, when `--input-file` / `PUSH_INPUT_FILE` is set. Read every required value, including secrets, from that file (KEY=VALUE, `#` comments ignored, or a JSON object). Do not prompt. The skill shows this format. The guide repeats it with secrets empty.
2. Parameters, when the file is absent and value flags or environment variables are set. Flags and env are one mode. Secrets in this mode are environment variables, never process arguments. Do not prompt.
3. Prompts, when neither the file nor parameter values were supplied and stdin is a TTY. Prompt once for each missing required value permitted interactively. Hide secrets and report missing values that the authentication documentation says must be supplied through the runtime environment.

Do not accept secrets in process arguments. Hidden prompts must not echo.
Help examples use placeholders, never real-looking keys such as `AKIA…`.
Help/usage must name every runtime input from the guide, including **Connected App Client Secret** (`ANYPOINT_CLIENT_SECRET` or hidden prompt, never a process argument). A help page that lists `--client-id` but not the secret is a generation failure.
Python argparse dests use underscores (`args.anypoint_base`). `args.approve-mapping` is a generation failure. After mapping approval, live must reach the Connected App secret prompt in the same process.
Non-interactive execution must report all missing inputs at once before making a
provider request.

## Provider authentication

1. Implement the approved provider API operations and asset type.
2. Resolve the credentials through the selected method, including any temporary token or SDK session it requires.
3. Validate the values and scope before the first provider request. If the selected method is unavailable to a customer-hosted script, request a documented method that can run in that environment.
4. Cite the approved provider API and authentication documentation when explaining inputs and safe identity checks.

The generated script performs the entire adapter run in one process:

```text
provider auth -> identity/read test -> list and fetch selected asset type
-> map and validate -> show JSON and field provenance -> MuleSoft auth
-> POST /push -> ask "Commit this scan? [y/N]" (non-TTY uses `--commit` / `PUSH_COMMIT`) -> redacted final result
```

Dry-run stops before MuleSoft authentication and writes inspectable ZIPs. The
chat yes is the only mapping approval. `MAPPING_FINGERPRINT` is a record of
that yes. A run does not refuse live because a fingerprint is pending.

## Authentication-family completeness

Generate inputs only for the customer-selected scheme from the approved documentation. Complete that scheme using authoritative protocol
documentation when the API description omits a required companion value.

| Selected scheme | Completeness checks |
|---|---|
| Signed cloud request | Documented SDK/default-chain sources, identity/key, secret, region or scope, temporary session token when applicable, request signing, and an identity test |
| OAuth or OIDC | Exact grant or workload flow, token URL, client/workload identity, secret or certificate only when selected, required scopes/audience, form encoding, expiry/refresh behavior |
| API key, PAT, or bearer token | Exact header/query location and name, base URL, tenant/workspace selectors, expiry behavior, and a safe identity/read test |
| Basic authentication | Documented username/password or token-as-username semantics, transport requirements, and a safe identity/read test |
| mTLS | Client certificate, private-key and CA/trust references, formats, hostname verification, and rotation expectations |
| Managed/workload identity | Runtime identity source, tenant/project/account selectors, audience/scopes, token acquisition library, and identity test |
| Service-account/JWT | Account identity, private key or key reference, issuer/audience, scopes, token URL, algorithm, and lifetime |

Use the completeness checks for the selected method from the approved documentation. Never switch
schemes automatically after an authentication failure. Secret values never
appear in process arguments or output.

Preserve the authentication method and credential names when values are supplied by CI or a secret store.

If several documented methods must be supported in one generated script, add an
explicit non-secret authentication-mode selector. Validate all inputs for the
selected mode before the first request. Do not probe modes, infer a mode from
which secrets happen to be present, or silently fall back after failure.

MuleSoft rows include Anypoint host, organization id, scanner configuration id,
Connected App client id, and Connected App secret. Asset type is a source
constant from skill generation, not a runtime row. Token and
scanner share that host: `{ANYPOINT_BASE}/agent-scanner`. Do not ask for another
URL, do not add `--scanner-base` / `SCANNER_BASE`, and do not hard-code an
Anypoint environment or a laptop URL. The secret has no process-argument form.

## Human-readable execution

Write detailed progress to stderr and one structured result to stdout. Use
stable numbered stages adapted to the provider. Print a stage banner only
when that stage runs. `--verbose` and `--debug` add per-id skip lines and
per-page detail; they are not required to see that discovery happened.
Zero matching assets after shaping zips: print `No matching {ASSET_TYPE}
assets found.`, print JSON, exit 0, and do not print MuleSoft / publish /
commit stages. `PUSH_ALLOW_EMPTY=yes` on a live run is the only empty-commit
hatch.

Do not describe the generated program as a product command. Usage/help must be
idiomatic for the selected language and must list every runtime input from the
guide (parameters, environment variables, prompts, secrets-as-env-only). A
Python stub of only `--region`, `--dry-run`, `--verbose`, and `--anypoint-host`
is a generation failure.

```text
Step 1: resolve and validate inputs
Step 2: authenticate and test provider access
Step 3: discover assets
Step 4: map and validate artifacts
Step 5: review and write ZIPs
Step 6: authenticate to MuleSoft
Step 7: upload
Step 8: partial workspace (any failure, or any agent held back by the URL warning) POSTs /commit with complete false and does not ask. A full success asks "Commit this scan? [y/N]"
```

Dry-run executes steps 1–5, writes inspectable ZIPs, then logs that upload and
commit were skipped. That message is expected. The mapping was approved in chat,
so live is not refused for a pending fingerprint. A partial workspace still
calls `POST /commit` with `complete: false` and does not ask. A full success
asks "Commit this scan? [y/N]". The default is no. `--commit` or
`PUSH_COMMIT` matches `yes` without regard to case (`yes`, `Yes`, `YES`). Empty, `no`, and `No` are no. That yes sends
`complete: true`. Live without `--commit` on a full success uploads and stops.

Before discovery, explain:

- what the script reads from the provider
- what leaves the customer environment
- what remains local
- selected operations and target asset type
- selected provider authentication scheme and how each missing value is
  supplied without exposing secrets
- input precedence and secret handling
- dry-run versus live behavior

For every page, log operation name, page number, records received, continuation
presence, cumulative count, skipped count, and completeness. For every asset,
log type, stable external id, display name, validation result, ZIP path,
artifact file, instance count, and upload result. Do not print raw provider bodies by default.

Default output is detailed operator guidance: numbered stages, identity-test
result, per-page counts, per-asset id/name/ZIP path, fingerprint and approval
state, and a plain-English next action. Add verbose and debug modes when
idiomatic for the selected runtime. Use a run id and timestamps or a structured
equivalent. On failure, print one actionable block containing severity, stage,
operation, redacted method/URL, status or provider error code, provider request
id when available, affected non-secret asset id, retry count, retryability,
completeness impact, whether upload or commit ran, a redacted response excerpt,
plain-English explanation, and next action. Avoid raw tracebacks for expected
provider or HTTP failures. Debug output may include a redacted stack trace and
response metadata, never authorization material or an unfiltered payload.

Use bounded retries only for documented transient failures such as throttling,
timeouts, and selected 5xx responses. Respect `Retry-After` when supplied, add
jitter, and log every attempt. Do not retry invalid credentials, authorization
denials, contract violations, or validation failures as though they were
transient.

## Support folder

For every asset type and runtime, create a fresh `scanner-support-<run-id>/` in the working directory at the start of each live or dry run, before input validation or login. Use a collision-resistant run ID, create the directory exclusively with user-only access where supported, and print its resolved path on stderr. Help alone creates no folder. Keep the folder local for the customer to review and share.

Put exactly two files in it:

- A byte-for-byte copy of the generated script being executed, under its original filename. Resolve the entry point independently of the working directory. For compiled runtimes, make the corresponding generated source available with the runnable program. Generate source that reads credentials at runtime.
- `output.txt`, a UTF-8 chronological phase log. Start it immediately, serialize writes from concurrent workers and flush each event so earlier phases survive a later failure. Keep stdout available for the single JSON result.

Record UTC timestamps, phase, operation, outcome and relevant counts. Capture input and login errors as well as these phases:

| Phase | Events to record |
|---|---|
| Scanning | Provider authentication, pages and batches processed, asset type, matched/skipped/failed counts, and discovery or validation failures. |
| Pushing | Anypoint authentication, ZIP upload attempts and outcomes, retry counts, HTTP status, safe error code and workspace run ID when available. |
| Publishing | Whether commit was attempted, inventory completeness, response status and scan run ID. HTTP 202 means accepted for processing. Final Exchange publication status is unknown at this point. |

Record a concise, redacted failure message and next action for each failed operation, including failures in a partially successful batch. End with the overall outcome and mark phases that did not run as skipped with the reason. If a commit response was lost, record the outcome as unknown. Print the folder path again on failure. If a support file cannot be created, copied or written, report that on stderr, identify any files actually available and preserve the original scan outcome.

Build the shareable log from an allowlist of diagnostic fields in every verbosity mode. Use sanitized operation names, status codes, request IDs and explanations. Exclude credentials, headers, query strings, raw responses, asset payloads, environment dumps and command-line arguments. Keep inputs files and inventory ZIPs outside the support folder.

## Mapping review

Print the mapping before writing ZIPs and repeat it in the final result. Build a
deterministic SHA-256 fingerprint over the canonical authentication plan,
operations, field rows, transformations, validations, and target ZIP layout.
The skill shows the mapping in chat and asks exactly "Does this look fine?"
before any files exist. After yes, write the script. Do not ask them to approve
the mapping again when the script runs. Do not refuse live because a fingerprint
is pending or missing. The chat yes is the approval.

Each row contains:

```json
{
  "targetPath": "<externalId>/specification/a2a-card.json",
  "targetField": "url",
  "required": true,
  "sourceOperation": "getAgent",
  "sourcePath": "$.agent.endpoint",
  "transformation": "parse and require public HTTPS",
  "validation": "absolute HTTPS URL",
  "evidence": "OpenAPI components.schemas.Agent.properties.endpoint"
}
```

That `targetPath` is an example for a complete A2A v0.3 card. A non-A2A agent uses `other-card.json` and does not mark `skills` or `protocolVersion` required. Missing `skills` or `protocolVersion` is not a reason to skip an agent that has an HTTP URL. Choose the artifact with the rule in `SKILL.md` under **ZIP and push** and in `scanner-contract.md`.

Include representative generated `config.json` and artifact JSON. Redact secret
or unrelated response values. Mark large-artifact previews as truncated and
identify the local full ZIP.

## Structured final result

Include at least:

```json
{
  "ok": true,
  "discoveryComplete": true,
  "provider": "customer-approved identifier",
  "assetType": "agent",
  "mode": "dry-run",
  "inputs": {},
  "operations": [],
  "mappingReview": {
    "approved": false,
    "approvalState": "pending",
    "fingerprint": "sha256:<hex>",
    "authentication": {},
    "credentialManifest": [],
    "fields": [],
    "zipLayout": [],
    "sample": {}
  },
  "counts": {
    "discovered": 0,
    "mapped": 0,
    "skipped": 0,
    "failed": 0,
    "notUploaded": 0,
    "uploaded": 0
  },
  "truncated": false,
  "failures": [],
  "warnings": [],
  "publish": {
    "workspaceRunId": null,
    "scanRunId": null,
    "committed": false,
    "complete": null
  }
}
```

Never include secret values, bearer tokens, authorization headers, private keys,
session tokens, full credential-bearing URLs, or unfiltered provider responses.

Every failure result also includes `error.stage`, `error.operation`,
`error.code`, `error.retryable`, `error.completenessImpact`, `error.nextAction`,
and the non-secret run id. Keep human-readable stderr and structured stdout
consistent.

## Customer guide

Start with the operation table, credential/input manifest, complete field-level
provenance table, ZIP paths, and representative JSON. Then document:

- source specification and exact operations used
- selected provider authentication scheme, why it was selected, contract
  evidence, credential-source choice, complete credential manifest, safe
  acquisition, validation, refresh/expiry behavior, and input precedence
- language/runtime and dependency rationale
- prerequisites and least-privilege provider permissions
- preliminary validation, mapping/authentication approval, final validation,
  help, dry-run, verbose/debug, live, and non-interactive execution examples
- expected logs, final result fields, and ZIP inspection
- secret-store integration appropriate to the selected environment
- CI/scheduler integration without generating that infrastructure
- safe reruns and the effect of committing a partial or complete inventory
- symptom-driven debugging for auth, permissions, pagination, empty inventory,
  invalid source data, mapping failure, ZIP rejection, token failure, push
  failure, partial upload, and commit failure

Use placeholders rather than real credentials in every example.

## Concurrent asset discovery

Read the provider’s list in its documented page order. As records for the configured asset type arrive, group them into batches of up to 50 and process the final short batch. Use fields from the list response directly when they satisfy the mapping.

For each batch, overlap independent assets’ provider calls using the requested runtime’s bounded concurrency mechanism.

- For `agent`, fetch the documented details and cards for different agents concurrently.
- For `mcp`, fetch metadata or run the documented handshake for different servers concurrently. Keep each server’s session separate and finish its initialization before listing tools or other capabilities.
- For `rest-api`, fetch the documented details, specification exports, or operation definitions for different APIs concurrently.

Use the concurrency mechanism appropriate to the language. Examples include a thread pool for blocking Python or Java clients, async workers in Node.js, a Go worker pool, or a bounded set of shell jobs. Keep dependent requests for the same asset in order. Cap total in-flight provider reads at 50 or the provider’s documented lower limit. Apply provider rate quotas and Retry-After delays across workers sharing the quota.

Each worker returns its asset’s outcome. After the batch settles, process outcomes in list order, update counts once per asset, and use the existing ZIP and upload flow. A failed lookup marks the scan partial while successful peers remain eligible for upload. Decide completeness once after all discovery and uploads. A run with failed lookups exits 2, including when zero uploads succeeded.

## Validation and approval gates

Before presenting the approval package, perform preliminary engineering checks:

1. Run idiomatic syntax/static validation for the selected language.
2. Run unit tests for mapping and safety behavior.
3. Verify help or usage output when the language supports it.
4. Run a dry run and inspect every ZIP entry and JSON document.
5. Confirm no scanner network request occurs during dry-run.
6. Scan generated files and test fixtures for credentials.
7. Verify every emitted field has one provenance row.
8. Verify every required target field is populated and validated.
9. Verify all documented parameters, environment variables, prompts, and final
   result fields match the script.
10. Confirm a run does not ask for mapping approval again and does not exit
    with `MAPPING_APPROVAL_REQUIRED`. Files are written only after "Does this look fine? Yes".
11. Verify the normalized agent artifact in the dry-run ZIP. Every agent with an HTTP(S) endpoint has `{id}/instances/external.json`. An agent without an HTTP(S) endpoint has an inspection ZIP with no `instances/` folder, is counted in
    `notUploaded`, and is not uploaded. No artifact contains a JSON `null`. A v1
    artifact contains only keys `agent_card_v1` defines.

12. Test the generated script with 51 records of its configured asset type. When the mapping requires per-asset calls, delay those responses in a local provider stub and verify requests overlap within the provider limit and the final record is processed. Fail one required call and verify the other 50 succeed, the failed asset is counted once, and the run is partial. When the list supplies the full mapping, verify all 51 records are processed directly from the list.

13. Exercise failures during input validation, discovery, upload and commit using local stubs. Verify the reported directory contains only the executed script and `output.txt`, the script copy matches the original bytes, and the log includes earlier phases, the failure message and skipped phases. Seed dummy secrets in inputs and an error response and verify neither support file contains them, including in verbose mode. Check that each run gets its own folder and stdout still contains one JSON result.

After the customer says yes, write the files. Do not ask them to approve the
mapping again. Verify verbose/debug redaction, failure output for each major
stage, the actual mapping against every approved row, and the exact
customer-facing help and usage examples.

Keep generated, preliminarily tested, mapping approved, finally validated,
published, reconciled, and visible-in-Exchange status as separate claims.

## Language parity

The adapter job is identical in every language the customer named. Emit that
language. Do not switch to Python because it is easier. A file that parses but
passes a mangled region (`us-east-1}`), skips a filled flag, or omits mapping /
push / default-off commit is a generation failure. The upload call is POST /push with the ZIP as multipart part `file` (filename `{externalId}.zip`). JSON, `json=`, or `Content-Type: application/json` on `/push` is a generation failure (HTTP 415). A multipart boundary that starts with `=` is a generation failure. The finish call is POST /commit with the `workspaceRunId` from the 202. Inventing `run-…` or committing after zero accepted uploads is a generation failure. POST /seal, POST /complete, and POST /push-assets are generation failures.

Before claiming it works, run that language's syntax or static check on the
file you wrote. `bash -n` is not sufficient: do not nest
`${a:-${b:-x}}}}`; assign flag, then env, then prompt in separate statements;
quote every expansion. If you cannot run the checker, search the file for
those forbidden patterns and fail the generation.

## Identical customer UX

Keep common flags, environment variables, numbered stderr stages, the FAILED block, and JSON output consistent across providers and languages. Derive provider inputs and inventory calls from the approved documentation.

One run uses one mode. Input file, or parameters, or prompts. Do not fill a
gap from the next mode. A missing required value in file or parameters mode is
one FAILED block. Prompts mode asks once, in the same process, and does not
tell them to rerun. A session token or a private key is not a prompt.

`--verbose` adds per-page, per-asset, and per-skip detail on stderr. It does
not change JSON keys. Default stderr prints only the stages that ran, a
`listed N, matching M, skipped K` summary, and one line per **matching**
asset (`type`, external id, display name). Skip ids are counted in `skipped`.

Classify assets with the documented type or protocol check. Count assets of other types as skipped.
