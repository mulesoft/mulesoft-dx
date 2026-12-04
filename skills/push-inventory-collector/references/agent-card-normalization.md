# Agent card normalization

Read this before you write `shape_zip`. The agent rules come first. The MCP rules are in **MCP card** near the end. The id helpers (`sanitize` and its variants) and `abbreviate` apply to every asset type. For the per-provider id, name, card and instance rules, read `references/managed-parity.md`.

For `ASSET_TYPE = "agent"`, every generated script implements `normalize_agent_card` with the same behaviour, in the language they named. The Python below is the reference implementation. Translate it; do not invent a second set of rules.

## Why

The managed scanner and the self-managed scanner publish through the same pipeline once an asset is staged. Before that point they differ:

- **Managed scanner.** It cleans every card before staging:
  - drops nulls (`A2aCardCodec` serializes `NON_NULL`);
  - fills v1 defaults (`A2aCardCodec.parseV1`);
  - overwrites the endpoint with the runtime invoke URL (`VersionedA2aCard.withUrl`);
  - builds a v0.3 card from runtime data when no card can be read.
  - It never runs a schema check.
- **Self-managed scanner.** It validates the uploaded artifact as-is against the agent-fabric schemas (Draft 7, tag `1.2609.1`). JSON `null` is rejected everywhere, and a v1 card rejects every key its schema does not define. The only server-side rewrite moves a top-level v1 `url` into `supportedInterfaces`.

So the script does the clean-up the managed scanner does. When an upload is refused with `ARTIFACT_SCHEMA_INVALID`, the cause is a rule missing from this file. It is not the customer's card.

## Order

`normalize_agent_card(card, display_name, description, invoke_url, synthesized, a2a, defaults, overrides, other_shape, base_url, endpoint_url)` returns `(artifact_file, card, endpoint)`. It raises `CardRejected` when there is no card, and `EndpointMissing` (a `CardRejected` that carries the shaped card) when no http or https endpoint was identified.

1. **Drop nulls** recursively, from objects and from arrays.
2. **Pick the card.**
   - If the provider returned no card, or the card is not a JSON object, use `synthesized`. The catalog entry for that provider defines it.
   - With no synthesized card, raise `CardRejected("no agent card")`.
   - **Provider defaults and overrides.** The provider's entry in `references/managed-parity.md` may define them:
     - `defaults` fill top-level keys the card does not have, for example a provider the managed scanner backfills.
     - `overrides` replace top-level keys, for example a name the managed scanner always takes from the provider.
     - Both apply before the version is detected. That way the generic defaults below fill only what the managed scanner would also fill.
3. **Detect the version.**
   - **v1:** `supportedInterfaces` or `supported_interfaces` is present and there is no top-level `url`.
   - **v0.3:** anything else.
   - **other card:** set `a2a=False` only when the mapping builds the card from provider-native fields instead of fetching an A2A card. In that case write `other-card.json`.
     - With `other_shape="other"` (Bedrock), the card is rebuilt with the `other` column below.
     - With `other_shape="v03"`, it is rebuilt with the v0.3 column and still written as `other-card.json`. Use this for Databricks, Snowflake and Claude. Their managed scanners label the card `OTHER` but publish a full v0.3 card, and `other_card` accepts the extra keys.
4. **Stamp the endpoint** when the provider catalog defines an invoke URL (AgentCore). On v0.3 this replaces `url`. On v1 it replaces `supportedInterfaces[0].url`, keeping that interface's other fields. If there are no interfaces, it adds `{url, protocolBinding: "JSONRPC"}`.
5. **Rebuild** the card through the allowlist for its schema (tables below). Keep only the keys the schema defines. Fix values by type, and fill the defaults.
6. **Endpoint fallback.** This step runs only when there was no stamp and the rebuilt card has no http or https endpoint. It applies to every provider, and the script uses the first rule that yields an http or https URL. It never invents a host or a scheme.
   1. **Relative `url`.** A card `url` that starts with `/` (not `//`) is resolved against `base_url` with `urllib.parse.urljoin`. `base_url` is the http or https URL the script fetched the card from, for example the well-known card URL, or a base URL the customer named in the mapping. On v1 this applies to each interface `url`.
   2. **`additionalInterfaces`** (v0.3 and other). The first item whose `url` is http or https becomes `url`.
   3. **Named endpoint field.** `endpoint_url` is the value of the field the customer named in the Step 5 mapping row "Endpoint when the card has no http(s) URL". It can come from the registry list or detail record, or from the card, for example `endpoint`, `serviceUrl` or `invokeUrl`. When it is http or https, it becomes `url` on v0.3 and other cards. On v1 it is added as the first interface, `{url, protocolBinding: "JSONRPC"}`.
   - A scheme-less value (`host/path`), a `grpc://` only card, an empty `url`, or no `url` with no named field all stay without an endpoint. The server rejects those as `422 ARTIFACT_SCHEMA_INVALID` (`PushAssetParser.validateAgentHttpEndpoint`), so the script must not upload them.
7. **Endpoint check.**
   - v0.3 and other: `url` must be http or https.
   - v1: at least one interface `url` must be http or https.
   - Otherwise set `url` to `""` (v0.3 and other; v1 keeps its interfaces) and raise `EndpointMissing(artifact, card)`. The script then:
     - prints `ENDPOINT_WARNING` on stderr with the external id and display name, as `WARNING step=shape zips http=n/a`. This is a warning, not FAILED;
     - writes the zip from `error.artifact` and `error.card`, with no `instances/` folder, so the customer can inspect it;
     - does not upload that zip. The push scanner refuses a card with no http or https URL with `422 ARTIFACT_SCHEMA_INVALID` (`PushAssetParser.validateAgentHttpEndpoint`);
     - counts it in `counts.notUploaded` and lists it in `warnings` in the JSON result;
     - treats the scan as partial: it commits with `complete: false` and does not ask, so an agent already in Exchange is not removed because its URL is missing this time.
8. **Instances.** Write `{id}/instances/external.json` as `{"instances": {"<card name>": {"consumerUrl": "<endpoint>"}}}`. Without this file, a pushed agent publishes no instance on Exchange: the push path always sends an `instances` payload, and an empty one means "publish none" (`AgenticProjectBundler.createUnmanagedInstanceContent`). When the provider lists more than one serving endpoint for the asset, write one entry per endpoint, as described in the catalog entry.
9. **`config.json`.**
   - `name` is the rebuilt card `name`, cut to 255 characters. This is the name managed publishes.
   - `description` is `abbreviate(card description)`, and is omitted when it is empty. Over 250 characters, keep the first 247 and append `...`. That is the managed cut, `StringUtils.abbreviate(description, 250)` in `ProjectBundler`. The card keeps the full text.
10. **External id.** The zip's top-level directory is the managed asset id from the provider's entry in `references/managed-parity.md`. Build it with `sanitize`, `sanitize_without_hash` or `sanitize_dots_only` below, as that entry says. They are ports of `AssetIdSanitizer`.

## Defaults

| Field | v0.3 (`a2a-card.json`) | v1 (`a2a-v1-card.json`) | other (`other-card.json`) |
|---|---|---|---|
| `name` | Non-blank string. Otherwise `display_name` (the provider's display name), else the external id. | same | same |
| `description` | Non-blank string. Otherwise the provider description, else `""`. | same | same, omitted when empty |
| `version` | A string is kept. A number becomes a string. Anything else becomes `"1.0.0"`. | same | same |
| `protocolVersion` | String, else `"0.3.0"`. | dropped (not in the v1 schema) | dropped |
| `url` | The stamped invoke URL, else the card `url`, else the endpoint fallback (Order step 6). | dropped (it lives in interfaces) | same as v0.3 |
| interfaces | `additionalInterfaces` items need string `transport` and `url`. | `supportedInterfaces`, built from either spelling. Each item needs a string `url`. `protocolBinding` defaults to `"JSONRPC"`. `protocolVersion` and `tenant` are kept only when they are strings. `transport` is dropped. | dropped |
| `capabilities` | Object, else `{}`. Keeps boolean `streaming`, `pushNotifications`, `stateTransitionHistory`, plus `extensions` items with a string `uri`. | Object, else `{}`. Keeps boolean `streaming`, `pushNotifications`, `extendedAgentCard` (camelCase or snake_case in). | dropped |
| `defaultInputModes` / `defaultOutputModes` | String items only. If empty, `["text/plain"]`. | same (camelCase or snake_case in) | string items only, omitted when empty |
| `skills` | Array, else `[]`. Items that are not objects are dropped. `id` is a non-blank string, else the slug of `name` (`[^a-z0-9-]+` → `-`), else `skill-<index>`. `name` defaults to `id` and `description` to `""`. `tags` keeps strings only (default `[]`). `examples`, `inputModes`, `outputModes` keep strings only, when present. | same keys | same keys |
| `provider` | Object, else dropped. `organization` is a non-blank string, else `"Unknown"`. `url` is a string, else `""`. | same, but a missing provider becomes `{"organization":"Unknown","url":""}`, as managed `A2aCardCodec.parseProvider` does | same as v0.3 |
| `documentationUrl`, `iconUrl` | String, else dropped. | same (camelCase or snake_case in) | same |
| `preferredTransport` | String, else dropped. | dropped | dropped |
| `supportsAuthenticatedExtendedCard` | Boolean, else dropped. | dropped | dropped |
| `securitySchemes` | Object. Each scheme is kept only when it has the fields its `type` requires: `apiKey` needs `in` and `name`; `http` needs `scheme`; `oauth2` needs `flows`; `openIdConnect` needs `openIdConnectUrl`; `mutualTLS` needs nothing more. Dropped when empty. | dropped (as managed does) | same as v0.3 |
| `security` | Array of objects whose values are arrays of strings. Dropped when empty. | dropped | same as v0.3 |
| `signatures` | Items need string `protected` and `signature`. | dropped | dropped |
| any other key | dropped | dropped | dropped |

Two deliberate differences from managed. Both keep more of the customer's card, and both still pass the schema:

- **Card with both `url` and interfaces.** Managed treats it as unknown and replaces it with a synthesized card. The script repairs it as v0.3 and keeps its skills.
- **Card whose `protocolVersion` does not start with `0.3`.** Same treatment as above.

## Reference implementation (Python)

```python
import hashlib
import re
import urllib.parse

HTTP_URL = re.compile(r"^https?://\S+$", re.I)
_UNSAFE_ID = re.compile(r"[^a-z0-9-]")
_HYPHENS = re.compile(r"-+")


def _hash8(identifier):
    return hashlib.sha256(identifier.encode("utf-8")).hexdigest()[:8]


def sanitize_without_hash(identifier):
    """AssetIdSanitizer.sanitizeWithoutHash: lowercase, [^a-z0-9-] to -, collapse, strip -."""
    return _HYPHENS.sub("-", _UNSAFE_ID.sub("-", identifier.lower())).strip("-")


def sanitize(identifier):
    """AssetIdSanitizer.sanitize: as above, cut to 200, then - and 8 hex of SHA-256(original)."""
    cleaned = sanitize_without_hash(identifier)
    if len(cleaned) > 200:
        cleaned = cleaned[:200].rstrip("-")
    return cleaned + "-" + _hash8(identifier)


def sanitize_dots_only(identifier):
    """AssetIdSanitizer.sanitizeDotsOnly: remove dots only, keep case, then - and the hash."""
    return identifier.replace(".", "") + "-" + _hash8(identifier)


def abbreviate(text, limit=250):
    """StringUtils.abbreviate: over the limit, keep limit - 3 characters and append '...'."""
    if not isinstance(text, str) or len(text) <= limit:
        return text
    return text[:limit - 3] + "..."
SLUG = re.compile(r"[^a-z0-9-]+")
SCHEME_REQUIRES = {"apiKey": ("in", "name"), "http": ("scheme",), "oauth2": ("flows",),
                   "openIdConnect": ("openIdConnectUrl",), "mutualTLS": ()}


class CardRejected(ValueError):
    pass


class EndpointMissing(CardRejected):
    """The card was shaped, but no http(s) endpoint was identified. The url is set to "".
    The script prints ENDPOINT_WARNING, writes the zip for inspection, and does not upload it:
    the push scanner refuses such a card with 422 ARTIFACT_SCHEMA_INVALID."""

    def __init__(self, artifact, card):
        super().__init__("no http or https URL")
        self.artifact = artifact
        self.card = card


ENDPOINT_WARNING = ("WARNING: the URL for this agent was not identified correctly. Provide the correct http or https URL for this agent in the provider, or name the field that holds it in the mapping row 'Endpoint when the card has no http(s) URL'. The url is set to empty and this agent is not uploaded.")


def drop_nulls(value):
    if isinstance(value, dict):
        return {key: drop_nulls(item) for key, item in value.items() if item is not None}
    if isinstance(value, list):
        return [drop_nulls(item) for item in value if item is not None]
    return value


def is_http_url(value):
    return isinstance(value, str) and bool(HTTP_URL.match(value.strip()))


def _text(value, default=""):
    return value if isinstance(value, str) and value.strip() else default


def _pick(source, camel, snake=None):
    return source[camel] if camel in source else source.get(snake) if snake else None


def _strings(value):
    return [item for item in value if isinstance(item, str)] if isinstance(value, list) else []


def _version(value):
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        return str(value)
    return _text(value, "1.0.0")


def _provider(value):
    if not isinstance(value, dict):
        return None
    return {"organization": _text(value.get("organization"), "Unknown"),
            "url": value["url"] if isinstance(value.get("url"), str) else ""}


def _skills(value):
    skills = []
    for index, skill in enumerate(value if isinstance(value, list) else []):
        if not isinstance(skill, dict):
            continue
        name = _text(skill.get("name"))
        skill_id = (_text(skill.get("id")) or SLUG.sub("-", name.lower()).strip("-")
                    or "skill-%d" % index)
        item = {"id": skill_id, "name": name or skill_id,
                "description": _text(skill.get("description")), "tags": _strings(skill.get("tags"))}
        for camel, snake in (("examples", None), ("inputModes", "input_modes"),
                             ("outputModes", "output_modes")):
            if isinstance(_pick(skill, camel, snake), list):
                item[camel] = _strings(_pick(skill, camel, snake))
        skills.append(item)
    return skills


def _common(card, display_name, description):
    shaped = {"name": _text(card.get("name"), display_name),
              "description": _text(card.get("description"), description or ""),
              "version": _version(card.get("version"))}
    for camel, snake in (("documentationUrl", "documentation_url"), ("iconUrl", "icon_url")):
        if isinstance(_pick(card, camel, snake), str):
            shaped[camel] = _pick(card, camel, snake)
    provider = _provider(card.get("provider"))
    if provider:
        shaped["provider"] = provider
    return shaped


def _security(card, shaped):
    schemes = card.get("securitySchemes")
    if isinstance(schemes, dict):
        kept = {name: scheme for name, scheme in schemes.items()
                if isinstance(scheme, dict) and scheme.get("type") in SCHEME_REQUIRES
                and all(key in scheme for key in SCHEME_REQUIRES[scheme["type"]])}
        if kept:
            shaped["securitySchemes"] = kept
    security = [item for item in card.get("security") or [] if isinstance(item, dict) and all(
        isinstance(scopes, list) and all(isinstance(s, str) for s in scopes)
        for scopes in item.values())] if isinstance(card.get("security"), list) else []
    if security:
        shaped["security"] = security


def _v03(card, display_name, description, invoke_url):
    shaped = _common(card, display_name, description)
    shaped["protocolVersion"] = _text(card.get("protocolVersion"), "0.3.0")
    shaped["url"] = invoke_url or (card["url"].strip() if isinstance(card.get("url"), str) else "")
    raw = card.get("capabilities") if isinstance(card.get("capabilities"), dict) else {}
    capabilities = {key: raw[key] for key in ("streaming", "pushNotifications",
                                              "stateTransitionHistory")
                    if isinstance(raw.get(key), bool)}
    extensions = [item for item in raw.get("extensions") or [] if isinstance(item, dict)
                  and isinstance(item.get("uri"), str)] if isinstance(raw.get("extensions"), list) else []
    if extensions:
        capabilities["extensions"] = extensions
    shaped["capabilities"] = capabilities
    shaped["defaultInputModes"] = _strings(card.get("defaultInputModes")) or ["text/plain"]
    shaped["defaultOutputModes"] = _strings(card.get("defaultOutputModes")) or ["text/plain"]
    shaped["skills"] = _skills(card.get("skills"))
    if isinstance(card.get("preferredTransport"), str):
        shaped["preferredTransport"] = card["preferredTransport"]
    if isinstance(card.get("supportsAuthenticatedExtendedCard"), bool):
        shaped["supportsAuthenticatedExtendedCard"] = card["supportsAuthenticatedExtendedCard"]
    interfaces = [{"transport": item["transport"], "url": item["url"]}
                  for item in card.get("additionalInterfaces") or [] if isinstance(item, dict)
                  and isinstance(item.get("transport"), str) and isinstance(item.get("url"), str)] \
        if isinstance(card.get("additionalInterfaces"), list) else []
    if interfaces:
        shaped["additionalInterfaces"] = interfaces
    signatures = [{key: item[key] for key in ("protected", "signature", "header") if key in item}
                  for item in card.get("signatures") or [] if isinstance(item, dict)
                  and isinstance(item.get("protected"), str) and isinstance(item.get("signature"), str)] \
        if isinstance(card.get("signatures"), list) else []
    if signatures:
        shaped["signatures"] = signatures
    _security(card, shaped)
    return shaped


def _v1(card, display_name, description, invoke_url):
    shaped = _common(card, display_name, description)
    shaped.setdefault("provider", {"organization": "Unknown", "url": ""})
    interfaces = []
    for item in _pick(card, "supportedInterfaces", "supported_interfaces") or []:
        if not isinstance(item, dict) or not isinstance(item.get("url"), str):
            continue
        interface = {"url": item["url"].strip(),
                     "protocolBinding": _text(_pick(item, "protocolBinding", "protocol_binding"),
                                              "JSONRPC")}
        for camel, snake in (("protocolVersion", "protocol_version"), ("tenant", None)):
            if isinstance(_pick(item, camel, snake), str):
                interface[camel] = _pick(item, camel, snake)
        interfaces.append(interface)
    if invoke_url:
        if interfaces:
            interfaces[0]["url"] = invoke_url
        else:
            interfaces = [{"url": invoke_url, "protocolBinding": "JSONRPC"}]
    shaped["supportedInterfaces"] = interfaces
    raw = card.get("capabilities") if isinstance(card.get("capabilities"), dict) else {}
    capabilities = {}
    for camel, snake in (("streaming", None), ("pushNotifications", "push_notifications"),
                         ("extendedAgentCard", "extended_agent_card")):
        if isinstance(_pick(raw, camel, snake), bool):
            capabilities[camel] = _pick(raw, camel, snake)
    shaped["capabilities"] = capabilities
    shaped["defaultInputModes"] = (_strings(_pick(card, "defaultInputModes", "default_input_modes"))
                                   or ["text/plain"])
    shaped["defaultOutputModes"] = (_strings(_pick(card, "defaultOutputModes", "default_output_modes"))
                                    or ["text/plain"])
    shaped["skills"] = _skills(card.get("skills"))
    return shaped


def _other(card, display_name, description, invoke_url):
    shaped = _common(card, display_name, description)
    if not shaped["description"]:
        del shaped["description"]
    shaped["url"] = invoke_url or (card["url"].strip() if isinstance(card.get("url"), str) else "")
    for key in ("defaultInputModes", "defaultOutputModes"):
        if _strings(card.get(key)):
            shaped[key] = _strings(card.get(key))
    if isinstance(card.get("skills"), list):
        shaped["skills"] = _skills(card.get("skills"))
    _security(card, shaped)
    return shaped


def _resolve(value, base_url):
    """A relative path ('/a2a') resolved against the URL the card was fetched from. Never adds
    a scheme or a host of its own: a scheme-less 'host/path' is not resolved."""
    if not isinstance(value, str) or not value.strip().startswith("/") or value.strip().startswith("//"):
        return None
    if not is_http_url(base_url):
        return None
    resolved = urllib.parse.urljoin(base_url.strip(), value.strip())
    return resolved if is_http_url(resolved) else None


def _fallback_endpoint(card, base_url, endpoint_url):
    """First http(s) endpoint when the card's own one is missing or unusable, in this order:
    the card url resolved against base_url, the first http(s) additionalInterfaces url, then
    endpoint_url (the field the customer named in the mapping). None when there is no such URL."""
    resolved = _resolve(card.get("url"), base_url)
    if resolved:
        return resolved
    interfaces = card.get("additionalInterfaces") if isinstance(card.get("additionalInterfaces"), list) else []
    for item in interfaces:
        if isinstance(item, dict) and is_http_url(item.get("url")):
            return item["url"].strip()
    return endpoint_url.strip() if is_http_url(endpoint_url) else None


def normalize_agent_card(card, display_name, description="", invoke_url=None, synthesized=None,
                         a2a=True, defaults=None, overrides=None, other_shape="other",
                         base_url=None, endpoint_url=None):
    """Return (artifact file, card, endpoint). Raise CardRejected when there is no card, and
    EndpointMissing (url set to "") when no http(s) endpoint was identified.

    invoke_url: the provider's invoke URL (catalog stamp). It always replaces the card's URL.
    base_url: the URL the card was fetched from, used only to resolve a relative card url.
    endpoint_url: the value of the endpoint field the customer named in the mapping (record
    or card), used only when the card has no http(s) URL of its own."""
    card = drop_nulls(card) if isinstance(card, dict) else None
    if card is None:
        if synthesized is None:
            raise CardRejected("no agent card")
        card = drop_nulls(synthesized)
    card = {**drop_nulls(defaults or {}), **card, **drop_nulls(overrides or {})}
    if not a2a:
        rebuild = _v03 if other_shape == "v03" else _other
        artifact, shaped = "other-card.json", rebuild(card, display_name, description, invoke_url)
    elif ("supportedInterfaces" in card or "supported_interfaces" in card) and "url" not in card:
        artifact, shaped = "a2a-v1-card.json", _v1(card, display_name, description, invoke_url)
    else:
        artifact, shaped = "a2a-card.json", _v03(card, display_name, description, invoke_url)
    if artifact == "a2a-v1-card.json":
        interfaces = shaped["supportedInterfaces"]
        endpoint = next((i["url"] for i in interfaces if is_http_url(i["url"])), None)
        if endpoint is None:
            for item in interfaces:
                item["url"] = _resolve(item["url"], base_url) or item["url"]
            endpoint = next((i["url"] for i in interfaces if is_http_url(i["url"])), None)
        if endpoint is None and is_http_url(endpoint_url):
            endpoint = endpoint_url.strip()
            interfaces.insert(0, {"url": endpoint, "protocolBinding": "JSONRPC"})
    else:
        endpoint = shaped["url"] if is_http_url(shaped["url"]) else None
        if endpoint is None:
            endpoint = _fallback_endpoint(card, base_url, endpoint_url)
            if endpoint is not None:
                shaped["url"] = endpoint
    if endpoint is None:
        if artifact != "a2a-v1-card.json":
            shaped["url"] = ""
        raise EndpointMissing(artifact, shaped)
    return artifact, shaped, endpoint


def instances_file(card_name, endpoints):
    """Body of {id}/instances/external.json. One endpoint: named after the card. Several: one each."""
    if len(endpoints) == 1:
        return {"instances": {card_name: {"consumerUrl": endpoints[0][1]}}}
    return {"instances": {"%s (%s)" % (card_name, label): {"consumerUrl": url}
                          for label, url in endpoints}}
```

`endpoints` is a list of `(label, url)` pairs. With no invoke URL, it is `[("", endpoint)]`, using the endpoint that `normalize_agent_card` returned.

## MCP card (`mcp-metadata.json`)

Every managed MCP scanner shapes its card through `McpCardUtils`. The push scanner publishes the MCP instance only from `transport.path`, or from `ssePath` when there is no `path`, and only when that value is http or https (`McpProjectBundler.createUnmanagedInstanceContent`). It ignores `instances/external.json` for MCP. The rules:

- **`transport.path`.** It is the full http or https endpoint URL, never a bare `/mcp`. With a relative path the asset publishes with no instance. For `sse`, the URL goes in `ssePath`.
- **`capabilities`.** Always the four booleans `tools`, `resources`, `prompts` and `logging`. Each is true when the server's `initialize` result has that key. With no handshake, all four are false.
- **Tools.** Each tool needs a `name`.
  - Default (`McpCardUtils.normalizeTools`): keep `name`, `description`, `inputSchema` and `outputSchema`. Each schema keeps `type` (default `"object"`), `properties` and `required`.
  - With `keep_all_tool_keys` (AgentCore MCP): keep every key, and add `type: "object"` to a schema that lacks one.
  - A tool with no `inputSchema` gets `{"type": "object"}`. The managed card keeps the tool, and the push schema requires `inputSchema`.
  - Omit `tools` when it is empty.
- **`protocolVersion`.** Keep it only when it is one of the four values the schema allows.
- **`provider`.** Optional. When set, it has exactly `organization` and `url`.
- **No `platform`.** Managed writes a platform display name there. Push publishes every asset under the platform `Customer Upload` (`ScannerType.PUSH_MCP`), so the script must not write one.
- **No `serverInfo`.**

```python
MCP_PROTOCOL_VERSIONS = ("2024-11-05", "2025-03-26", "2025-06-18", "2025-11-25")


def mcp_capabilities(returned):
    """McpCardUtils.normalizeCapabilities: four booleans, true when the server returned the key."""
    returned = returned if isinstance(returned, dict) else {}
    return {key: key in returned for key in ("tools", "resources", "prompts", "logging")}


def _mcp_schema(schema, keep_all):
    if keep_all:
        return {"type": "object", **schema}
    clean = {"type": schema.get("type", "object")}
    for key in ("properties", "required"):
        if key in schema:
            clean[key] = schema[key]
    return clean


def mcp_tools(tools, keep_all=False):
    shaped = []
    for tool in tools if isinstance(tools, list) else []:
        if not isinstance(tool, dict) or not isinstance(tool.get("name"), str):
            continue
        item = dict(tool) if keep_all else {key: tool[key] for key in ("name", "description")
                                            if key in tool}
        for key in ("inputSchema", "outputSchema"):
            if isinstance(tool.get(key), dict):
                item[key] = _mcp_schema(tool[key], keep_all)
            else:
                item.pop(key, None)
        item.setdefault("inputSchema", {"type": "object"})
        shaped.append(item)
    return shaped


def mcp_metadata(endpoint, returned_capabilities=None, tools=None, provider=None,
                 protocol_version=None, kind="streamableHttp", keep_all_tool_keys=False):
    """Body of specification/mcp-metadata.json. Raise CardRejected without an http(s) endpoint."""
    if not is_http_url(endpoint):
        raise CardRejected("no http or https URL")
    card = {}
    if protocol_version in MCP_PROTOCOL_VERSIONS:
        card["protocolVersion"] = protocol_version
    card["transport"] = {"kind": kind, ("ssePath" if kind == "sse" else "path"): endpoint.strip()}
    if provider:
        card["provider"] = {"organization": provider["organization"], "url": provider["url"]}
    card["capabilities"] = mcp_capabilities(returned_capabilities)
    shaped_tools = mcp_tools(tools, keep_all_tool_keys)
    if shaped_tools:
        card["tools"] = shaped_tools
    return drop_nulls(card)
```

## Expected results

These are the cases the generated script must reproduce. "Stamped" means a provider with an invoke URL (AgentCore). Every other provider uses the card's own URL, then the endpoint fallback.

| Input | Artifact | Result |
|---|---|---|
| complete v0.3 card | a2a-card | unchanged apart from null drop and allowlist |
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
