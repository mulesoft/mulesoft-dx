# Using the published schemas

The JSON schemas ship in the `com.mulesoft.agents:agent-fabric-schema` Maven artifact. `scripts/fetch-schemas.sh` downloads the latest release (resolved from `maven-metadata.xml`) into `~/.cache/model-router-schemas/<version>/` and prints that directory. Override with `--version`, `--force`, or the env vars `MODEL_ROUTER_SCHEMA_CACHE` and `AGENT_FABRIC_SCHEMA_REPO`.

```bash
SCHEMAS=$(<skill-dir>/scripts/fetch-schemas.sh)
```

## What is in the cache

| Path | Use |
|------|-----|
| `agent_network_v2.json` | the document schema (`agentNetwork: "2.0.0"`); references the files below |
| `model_routers.json` | every `modelRouters` definition (`ModelRouterEntity`, `ModelRouterInterface`, `ModelRouterService`, `ModelRouterClassifier`, `ModelRouterCostRule`, `ModelRouterGuardrail`, `IdentityGroup`, `ModelWallet`, ...) |
| `references.json`, `authentications.json`, `llm_metadata.json` | `ref` shapes, authentication kinds, provider asset shape |
| `bundled/*.json` | self-contained versions (no cross-file `$ref`), easiest for validators and for grepping |
| `examples/model-router-*.yaml` | working documents: minimal, multi-provider, identity-access, guardrails, llm-routing, cost-rules, virtual-model, control, anthropic-native, apikey-auth, multi-format, ... |
| `index.json` | list of spec versions |

## Answer "what fields exist"

```bash
# all definitions
jq -r '.definitions | keys[]' "$SCHEMAS/model_routers.json"

# properties and required fields of a definition
jq '.definitions.ModelRouterInterface | {required, properties: (.properties | keys)}' "$SCHEMAS/model_routers.json"

# enum values (for example classifier kinds)
jq '.definitions.ModelRouterClassifierKind' "$SCHEMAS/model_routers.json"

# find every place a field name appears
rg -n '"costRules"' "$SCHEMAS/model_routers.json"
```

Descriptions inside the schema often state the semantics and gotchas. Read them before guessing.

## Validate a document against the schema

The CLI `project build` is the real validator (schema plus compiler rules). For a quick schema-only check without the CLI, validate against `bundled/agent_network_v2.json` with any JSON Schema 2019-09/2020-12 validator; convert YAML to JSON first. Schema validation does **not** run the compiler checks (model without a route, unknown classifier category, cost-rule candidate resolution), so a clean schema result is not a pass. Say so when you can only do this.

## Staleness

The script fetches the latest release each time it runs and only re-downloads when the version changed. If you are offline it uses the newest cached version and prints a warning. Mention the version in use when you cite a field.
