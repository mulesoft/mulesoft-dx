# Agent card normalization

Read this before writing agent card and MCP metadata artifacts. Use the approved mapping for source fields, defaults, invoke URLs, external IDs, and serving endpoints. Validate the completed payload against the [push scanner schemas](./push-scanner-payload-schemas.md).

## Order

1. **Drop nulls** recursively, from objects and from arrays.
2. **Pick the card.**
   - If the provider returned no card, or the card is not a JSON object, build one from provider fields only when the approved mapping defines its source fields.
   - With no synthesized card, report the missing card and skip the upload.
   - **Defaults and overrides.** Use values from the approved mapping:
     - `defaults` fill top-level keys the card does not have, such as a documented provider name.
     - `overrides` replace top-level keys, such as a display name from the detail response.
     - Apply both before detecting the card version.
3. **Detect the version.**
   - **v1:** `supportedInterfaces` or `supported_interfaces` is present and there is no top-level `url`.
   - **v0.3:** anything else.
   - **Other card:** when the approved mapping builds the card for a provider-native protocol, write `other-card.json`.
     - For a provider-native card mapped to the v0.3 shape, preserve `protocolVersion` and `capabilities` in `other-card.json`.
     - For a slim provider-native card, omit `protocolVersion` and `capabilities`.
4. **Stamp the endpoint** when the approved mapping supplies a documented invoke URL. On v0.3 and other cards, replace `url`. On v1, replace `supportedInterfaces[0].url` and retain its other fields. If there are no interfaces, create `{url, protocolBinding: "JSONRPC"}`.
5. **Rebuild** the card through the allowlist for its schema (tables below). Keep only the keys the schema defines. Fix values by type, and fill the defaults.
6. **Endpoint fallback.** This step runs only when there was no stamp and the rebuilt card has no http or https endpoint. It applies to every provider, and the script uses the first rule that yields an http or https URL. It never invents a host or a scheme.
   1. **Relative `url`.** A card `url` that starts with `/` (not `//`) is resolved against `base_url`. `base_url` is the http or https URL the script fetched the card from, for example the well-known card URL, or a base URL the customer named in the mapping. On v1 this applies to each interface `url`.
   2. **`additionalInterfaces`** (v0.3 and other). The first item whose `url` is http or https becomes `url`.
   3. **Named endpoint field.** `endpoint_url` is the value of the field the customer named in the Step 5 mapping row "Endpoint when the card has no http(s) URL". It can come from the registry list or detail record, or from the card, for example `endpoint`, `serviceUrl` or `invokeUrl`. When it is http or https, it becomes `url` on v0.3 and other cards. On v1 it is added as the first interface, `{url, protocolBinding: "JSONRPC"}`.
   - A scheme-less value (`host/path`), a `grpc://` only card, an empty `url`, or no `url` with no named field all stay without an endpoint. The server rejects those as `422 ARTIFACT_SCHEMA_INVALID`, so the script must not upload them.
7. **Endpoint check.**
   - v0.3 and other: `url` must be http or https.
   - v1: at least one interface `url` must be http or https.
   - Otherwise set `url` to `""` (v0.3 and other; v1 keeps its interfaces). The script then:
     - prints the missing-endpoint warning on stderr with the external id and display name, as `WARNING step=shape zips http=n/a`. This is a warning, not FAILED;
     - writes the zip with the shaped card, with no `instances/` folder, so the customer can inspect it;
     - does not upload that zip. The push scanner refuses a card with no http or https URL with `422 ARTIFACT_SCHEMA_INVALID`;
     - counts it in `counts.notUploaded` and lists it in `warnings` in the JSON result;
     - treats the scan as partial: it commits with `complete: false` and does not ask, so an agent already in Exchange is not removed because its URL is missing this time.
8. **Instances.** For an uploadable agent, write `{id}/instances/external.json` as `{"instances":{"<instance name>":{"consumerUrl":"<endpoint>"}}}`. Include one entry per documented serving endpoint.
9. **`config.json`.** Use the rebuilt card name, truncated to 255 characters. For a nonempty description over 250 characters, keep the first 247 and append `...`. Keep the full description on the card.
10. **External ID.** Use the stable ID agreed in the mapping as the ZIP directory name. Preserve an existing ID when the customer is updating a previously pushed asset.

## Defaults

| Field | v0.3 (`a2a-card.json`) | v1 (`a2a-v1-card.json`) | other (`other-card.json`) |
|---|---|---|---|
| `name` | Non-blank string. Otherwise `display_name` (the provider's display name), else the external id. | same | same |
| `description` | Non-blank string. Otherwise the provider description, else `""`. | same | same, omitted when empty |
| `version` | A string is kept. A number becomes a string. Anything else becomes `"1.0.0"`. | same | same |
| `protocolVersion` | String, else `"0.3.0"`. | dropped (not in the v1 schema) | dropped |
| `url` | The stamped invoke URL, else the card `url`, else the endpoint fallback (Order step 6). | dropped (it lives in interfaces) | same as v0.3 |
| interfaces | `additionalInterfaces` items need string `transport` and `url`. | `supportedInterfaces`, built from either spelling. Each item needs a string `url`. `protocolBinding` defaults to `"JSONRPC"`. `protocolVersion` and `tenant` are kept only when they are strings. `transport` is dropped. | dropped |
| `capabilities` | Object, else `{}`. Keeps boolean `streaming`, `pushNotifications`, `stateTransitionHistory`, plus `extensions` items with a string `uri`. | Object, else `{}`. Keeps boolean `streaming`, `pushNotifications`, `extendedAgentCard` (accept camelCase and snake_case). | dropped |
| `defaultInputModes` / `defaultOutputModes` | String items only. If empty, `["text/plain"]`. | same (accept camelCase and snake_case) | string items only, omitted when empty |
| `skills` | Array, else `[]`. Items that are not objects are dropped. `id` is a non-blank string, else the slug of `name` (`[^a-z0-9-]+` → `-`), else `skill-<index>`. `name` defaults to `id` and `description` to `""`. `tags` keeps strings only (default `[]`). `examples`, `inputModes`, `outputModes` keep strings only, when present. | same keys | same keys |
| `provider` | Object, else dropped. `organization` is a non-blank string, else `"Unknown"`. `url` is a string, else `""`. | same, but a missing provider becomes `{"organization":"Unknown","url":""}` | same as v0.3 |
| `documentationUrl`, `iconUrl` | String, else dropped. | same (accept camelCase and snake_case) | same |
| `preferredTransport` | String, else dropped. | dropped | dropped |
| `supportsAuthenticatedExtendedCard` | Boolean, else dropped. | dropped | dropped |
| `securitySchemes` | Object. Each scheme is kept only when it has the fields its `type` requires: `apiKey` needs `in` and `name`; `http` needs `scheme`; `oauth2` needs `flows`; `openIdConnect` needs `openIdConnectUrl`; `mutualTLS` needs nothing more. Dropped when empty. | dropped | same as v0.3 |
| `security` | Array of objects whose values are arrays of strings. Dropped when empty. | dropped | same as v0.3 |
| `signatures` | Items need string `protected` and `signature`. | dropped | dropped |
| any other key | dropped | dropped | dropped |

If an A2A card has both a top-level `url` and v1 interfaces, normalize it with the v0.3 rules and preserve the usable skills. For that shape, default `protocolVersion` to `"0.3.0"` when it is missing, blank, or a non-string value.

## MCP card (`mcp-metadata.json`)

A remote MCP instance gets its endpoint from a full HTTP(S) URL in `transport.path`, or from `ssePath` when there is no `path`. Follow the MCP payload schema and these normalization rules:

- **`transport.path`.** It is the full http or https endpoint URL, never a bare `/mcp`. With a relative path the asset publishes with no instance. For `sse`, the URL goes in `ssePath`.
- **`capabilities`.** Always the four booleans `tools`, `resources`, `prompts` and `logging`. Each is true when the server's `initialize` result has that key. With no handshake, all four are false.
- **Tools.** Each tool needs a `name`.
  - By default, keep `name`, `description`, `inputSchema` and `outputSchema`. Each schema keeps `type` (default `"object"`), `properties` and `required`.
  - When the approved mapping preserves additional schema-defined tool fields, include them. Add `type: "object"` to a schema that lacks one.
  - A tool with no `inputSchema` gets `{"type": "object"}`. The push schema requires `inputSchema`.
  - Omit `tools` when it is empty.
- **`protocolVersion`.** Keep it only when it is one of the four values the schema allows.
- **`provider`.** Optional. When set, it has exactly `organization` and `url`.
- **No `platform`.** The scanner publishes pushed assets under `Customer Upload`.
- **No `serverInfo`.**

## Expected results

"Stamped" means the approved mapping supplies a documented invoke URL. Otherwise use the card URL and the endpoint fallback.

| Input | Artifact | Result |
|---|---|---|
| complete v0.3 card | a2a-card | unchanged apart from null drop and allowlist |
| synthesized provider-native card using the v0.3 shape | other-card | retains `protocolVersion: "0.3.0"` and `capabilities`, including `streaming: true` |
| no `protocolVersion`, no `skills` | a2a-card | `protocolVersion "0.3.0"`, `skills []` |
| no `version`, vendor fields | a2a-card | `version "1.0.0"`, vendor fields dropped |
| skill without `tags` | a2a-card | `tags []` |
| v1 card (camelCase, snake_case, grpc first) | a2a-v1-card | camelCase interfaces with `protocolBinding`. With an invoke URL, `[0]` is replaced; without one, a gRPC `[0]` is kept and the first https interface is the endpoint |
| null fields | a2a-card | nulls dropped |
| `provider: null` | a2a-card | provider dropped |
| provider without `url` | a2a-card | `provider.url ""` |
| `version: null` | a2a-card | `version "1.0.0"` |
| no usable http URL, stamped provider | a2a-card | invoke URL, so uploaded |
| relative `url` (`/agents/x`), `base_url` known | a2a-card | `url` resolved against `base_url`, uploaded |
| no `url`, http(s) `additionalInterfaces[].url` | a2a-card | `url` = first http(s) interface url, uploaded |
| no usable `url`, named endpoint field is http(s) (card `endpoint`, registry record field) | a2a-card | `url` = that field, uploaded |
| v1 card with no http(s) interface, named endpoint field is http(s) | a2a-v1-card | `{url, protocolBinding "JSONRPC"}` added first, uploaded |
| no `url`, empty `url`, scheme-less `host/path`, or `grpc://` only, and no named field | a2a-card | WARNING, `url ""`, zip written, not uploaded, commit `complete: false` |
| v1 card without `provider` | a2a-v1-card | `provider {"organization":"Unknown","url":""}` |
| v1 card with top-level `protocolVersion` | a2a-v1-card | `protocolVersion` dropped |
| v1 interface with `transport` | a2a-v1-card | `transport` dropped, `protocolBinding "JSONRPC"` |
| `name: null` | a2a-card | `name` = display name |
| skills as strings | a2a-card | string skills dropped |
