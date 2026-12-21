# The `modelRouters` language

Source of truth: the fetched `model_routers.json` (see `schemas.md`) and, for rationale, the ADR and compiler rules in `agent-fabric-specification/spec/modelRouters/` (`adr.md`, `compiler-rules.md`, `policy-mapping.md`). This file is a working summary; if it disagrees with the schema, the schema wins.

A router is a declarative description of an LLM gateway. You write YAML; the compiler lowers it to Flex Gateway resources (`ApiInstance`, `Service`, `PolicyBinding`) of the llm-gw-v2 policy chain. Same input gives the same output.

## Where it lives

```yaml
agentNetwork: "2.0.0"
info: {label: My gateway, version: 1.0.0}
context:
  identityGroups: { <id>: <identity group> }     # shared, reusable caller matchers
  wallets: { <id>: <wallet> }                    # spend caps; enforced by the platform, NOT compiled
modelRouters:
  <router-id>:
    interface:   { format, basePath, authentication, identity, models, access }
    services:    { <id>: <service> }             # per router; never context.connections
    classifiers: { <name>: <classifier> }
    overrides:   { mappingRules: [], costRules: [], defaultModelId, caching: {minTokens} }
    routing:     { routes: [], defaultRoute: {service} }
    guardrails:  [ <guardrail> ]
```

One document can hold several routers. Each gets its own listener.

## The six stages (evaluation order)

Every request passes these in order, and the YAML sections mirror them.

| # | Stage | Section | Decides |
|---|-------|---------|---------|
| 1 | Authenticate | `interface.authentication` | who is calling |
| 2 | Identify | `interface.identity` | client id, end user, claims |
| 3 | Authorize | `interface.access` | whether the **requested** model is allowed |
| 4 | Override | `classifiers` + `overrides` | whether the model is **rewritten**, the only place a name changes |
| 5 | Guard | `guardrails` | block, log or pass, in list order |
| 6 | Route | `routing` | which service serves the final model |

Access is checked on the name the caller asked for, so an override can never grant a model the caller could not request.

## `interface`: the consumer contract

- `format`: `openai` | `anthropic` | `gemini` (the wire protocol callers speak). `formats` serves several at once, one path prefix each.
- `basePath`: URL prefix. It is part of the URL a harness must use.
- `authentication`: **one** object `{kind, configuration}`; kinds `apikey`, `oauth`, `jwtValidation`. A single object, not a list, because Flex chains policies as AND. Omit it for an unauthenticated interface (then identity groups are an error).
  - `oauth`: `introspectionURL`, `authorizationValue` (must be a `${...}` reference, never a literal), `scopes`.
  - `jwtValidation`: `jwksUrl`.
- `identity`: `clientIdExpression`, `userIdExpression`, `claimsExpression`; defaults come from the authentication kind.
- `models`: the allow-list of requestable models. Objects only (no strings). **Models that exist in a provider's llm-metadata asset are exposed by reference**, so the router inherits their limits, pricing and capabilities:
  ```yaml
  models:
    - ref: {name: openai/gpt-5-mini, namespace: <asset groupId>}   # <provider asset id>/<model id>
    - {id: auto}                                                    # inline {id} is for virtual models only
  ```
  `name` is `<assetId>/<model id>` (the first `/` splits them); `namespace` is the asset's `groupId` for Exchange mode and is omitted for an inline `registry` asset. Callers still request the bare model id (`gpt-5-mini`). Declaring `models` makes the router **deny-by-default**.
- `access`: rules `{modelIds: [...], identityGroups?: [{ref: {name}}]}`. No groups means everyone; several groups are ORed. Every `modelIds` entry must be in `interface.models`.

## Identity groups (`context.identityGroups`)

```yaml
identityGroups:
  premium:
    claims:
      - {name: tier, in: [gold]}                 # claims are ANDed, `in` values ORed
      - {name: sub, in: [alice@acme.com]}
```

Only `claims` matching is implemented. `userIds` and `clientIds` are rejected (R18); express them as claims (`sub`, `client_id`). Groups do not nest and are not conditions in `overrides` or `routing`; they only gate model access.

## `services`: where traffic can go

```yaml
services:
  anthropic:
    kind: llm
    ref: {name: anthropic}                        # an llm-metadata asset
    url: https://...                              # optional, only when the asset has no default
    authentication: {kind: apiKey, headerName: x-api-key, apiKey: "${env.ANTHROPIC_API_KEY}"}
```

A service is a target (provider + credentials), not a model. The `ref` points at an llm-metadata asset, which supplies wire format, default URL, auth scheme, and model catalog (see `secrets-and-references.md`). Authentication kinds include `apiKey` (set `headerName` per provider) and `amazonSigv4` (Bedrock: region, access key id, secret). Credentials are always `${env.NAME}` placeholders.

## `classifiers`

An LLM call per request that turns a prompt into categories. `kind: decisions` uses the provider's Decisions API (`v1/decisions`); `kind: chat` uses chat-completions. Put at least one of:

- `choice: {instructions, minScore?, categories: [{label, description}]}`: pick one category.
- `predicates: [{label, instructions, minScore?}]`: independent yes/no questions.

`configuration: {service: {ref: {name}}, modelId, failClosed?}`. `failClosed: true` rejects the request if the classifier backend is down (default is fail open). Only LLM classifiers exist; header, model, and embedding classifiers were removed, so condition on `when.headers` or `when.model` directly.

## `overrides`: the only place a model name changes

Evaluation order: `mappingRules`, then `costRules`, then `defaultModelId`; the first that decides wins. At least one is required.

- `mappingRules: [{when?, withModelId}]`, ordered; no `when` always matches.
- `costRules: [{when?, tier, kind, configuration, targetModels}]`: an LLM scores the prompt and the router picks the **cheapest** candidate in `targetModels` whose benchmark score meets `tier` (`low|medium|high|max`, or a `#[...]` expression). Candidates are `{ref: {name: <provider>/<model>}, scores?, pricing?}` only (no inline models). Each candidate's service must be the named provider and must be routed; the llm-metadata entry must have `limits.maxInputTokens`, pricing, and `scores`.
- `defaultModelId` catches **every** request nothing else matched, not only a virtual model. To rewrite only `auto`, gate each rule on `when: {model: {ids: [auto]}}` and end with an explicit rule instead.
- `caching.minTokens`: after this many estimated tokens (default 1024; `0` pins from the first turn) the classifier-chosen model is pinned for the conversation so provider prompt caches stay warm. Cost-rule picks pin themselves (300 s idle TTL).

`when` shape: `model: {ids?, patterns?}`, `headers`, `classification: [{classifier, category, minScore?}]` (classification entries are ANDed).

## `routing`

`routes` is ordered; the first matching `when` wins; each targets exactly one `service: {ref: {name}}`. `defaultRoute: {service}` is the single fallback and compiles to the router's default upstream. Every model in `interface.models` needs a route or a default route. `when.model.ids` is exact; `patterns` is glob (`claude-*`).

## `guardrails`

Ordered list, run after model selection and before routing. Each: `{name, kind, action?, configuration}`. Today's only kind is `classifier`: it blocks or audits by categories the router's classifiers already assigned (no extra call).

```yaml
guardrails:
  - name: prompt-guard
    kind: classifier
    action: block                     # block (default) | passthrough (record but allow)
    configuration:
      rules:
        - name: jailbreak
          when: {classification: [{classifier: safety, category: jailbreak, minScore: 0.7}]}
        - name: card-number
          when: {regex: ["\\b(?:\\d[ -]?){13,16}\\b"]}
```

Rule names and guardrail names must be unique. A rule may override `action`; when rules match, `block` wins. One violation is recorded per matched request either way.

## Wallets (`context.wallets`)

Spend caps per identity group and target (`all`, a `provider`, or a `model`), `scope: shared | individual`. Enforced by the platform, not compiled into the gateway config. See the README of the spec for the shape.

## Compiler rules in practice

`project build` runs schema validation and then the compiler. The rule numbers you will see:

| Rule | Meaning |
|------|---------|
| R2 to R4 | authentication, identity expressions, access lowered to `modelAccessRules` |
| R5, R6, R20 | classifiers, overrides, cost rules lowered into the in-model policy |
| R7 to R9 | routing and per-service `route-weighted` bindings |
| R10 to R14 | outbound chain per service: telemetry/transcoding, adaptor, credentials, TLS |
| R15 | outcall services used by classifiers and cost rules |
| R16 | guardrails |
| R17 | every `${env.NAME}` becomes a Flex `${NAME}` placeholder and is listed in `.env.example` |
| R18 | static checks; errors fail the build (unknown or missing properties, model without a route, access `modelIds` outside `interface.models`, identity groups on an unauthenticated interface, unknown classifier or category, `userIds`/`clientIds`) |
| R19 | AMCL target (API Manager document) instead of Flex local-mode resources |

## Alternatives deliberately not in the language

Model aliases, weighted routing across services, `to: {service, model}` on routes, per-model services, failover lists, and a raw policy escape hatch were all considered and rejected or deferred. If a user asks for one, say it is not expressible today instead of inventing syntax.
