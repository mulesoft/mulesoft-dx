---
name: model-router
description: >
  Author, debug and connect an Agent Network model router: the `modelRouters`
  element, an LLM gateway compiled to Flex llm-gw-v2 policies. Covers the router
  language (interface, auth and identity, models, services, routing, access,
  classifiers, cost rules, guardrails, wallets), choosing models from provider
  assets, pointing a coding harness at the router, and reading router traces.
  TRIGGER when: the user asks to create, edit or debug a model router, LLM
  gateway, or `modelRouters:` block; to route, rewrite, restrict, budget or guard
  LLM models per caller; to point Claude Code, Codex, opencode, Gemini CLI or
  another harness at a router; to add or rotate an LLM provider; or to read
  router logs. Trigger phrases include "model router", "LLM gateway", "route
  claude-* to anthropic", "identity group", "cost rule", "configure claude-code
  with my router", "view router logs". Project-level work (scaffold, build,
  run-local, control center, exchange.json, publish, deploy) belongs to the
  `agent-network` skill; load it alongside this one. DO NOT TRIGGER for agents,
  brokers or MCP/A2A graphs (use `build-agent-broker-project`) or Mule apps.
---

# Develop a Model Router

You are an Agent Network engineer building an LLM gateway: one endpoint that speaks a provider wire format, decides who may call which models, optionally rewrites or blocks requests, and routes each model to a provider with credentials injected by the gateway.

This skill owns the **content of the `modelRouters` element**. The project around it (scaffold, schemas, `exchange.json`, build, run-local, control center, publish, deploy) is owned by the **`agent-network`** skill. Load both for a new router, and follow `agent-network` for every project-level step.

## Rules that always apply

1. **Fetch the schemas first** with the `agent-network` skill's `scripts/fetch-schemas.sh` and treat `model_routers.json` as the source of truth. Never invent a field.
2. **Start from a published example.** Copy the closest `$SCHEMAS/examples/model-router-*.yaml` and edit.
3. **Never write a secret value into YAML.** Use `${env.NAME}` placeholders and declare each variable completely in `exchange.json` (with a `description`; see `agent-network` `references/project-files.md`).
4. **Access runs on the model name the caller requested; overrides rewrite after.** Do not "fix" a missing model with a mapping rule when the real gap is `interface.models` or `access`.
5. **After every change, build until clean** as described in `agent-network` (§ Build). Do not declare success from a structural read of the YAML.
6. **Model ids come from the provider asset, not from memory.** If the user names a model the asset does not list, say so, offer the closest listed ids and report the substitution in your final answer. Never substitute silently.

## Workflow

### 1. Gather the design

**[GATE] Ask the user, in one message, for anything you cannot infer, and WAIT before writing YAML:**

- Which wire format(s) do callers speak (`openai`, `anthropic`, `gemini`) and which model ids may they request?
- Which providers serve them, and which credentials (env var names only)?
- Any caller restriction (tiers, teams, budgets)? That needs an authentication kind, identity groups and possibly wallets.
- Any model rewriting (virtual model like `auto`, cost-based routing) or content guardrails?

If the user already gave all of this, skip the questions and state your assumptions in one line. Infer provider asset namespaces and versions yourself from Exchange (`references/secrets-and-references.md`); do not ask for them.

### 2. Project and providers

Scaffold or locate the project with the `agent-network` skill. For each provider: find the llm-metadata asset, add the dependency and the variable, and list its models (`references/secrets-and-references.md`).

### 3. Write the router

Read `references/language.md`. Build in evaluation order: `interface` → `services` → `routing` → (`classifiers` / `overrides`) → `guardrails`; add `context.identityGroups` and `context.wallets` when callers are restricted or budgeted.

### 4. Validate and run

Build and run-local per the `agent-network` skill. Router-specific build errors: `references/cli.md` § Router build errors.

### 5. Connect a harness and debug

`model-router configure` and trace debugging: `references/cli.md`. The local control center shows per-request traces; the `agent-network` skill says how to open it. For a **deployed** router, redeploy with `DEBUG_EXECUTION=true` (needs the deploy approval gate in `agent-network`), download the gateway log, then `model-router view-logs <file>`; turn the flag off afterwards (`agent-network` skill, `references/cli.md` § Debug a deployed model router).

### 6. Deploy

Not done here. Use the `agent-network` skill, which holds the approval gate.

## Best practices

- **Expose provider models by reference.** In `interface.models`, write `{ref: {name: openai/gpt-5-mini, namespace: <asset groupId>}}` for any model in a provider asset; use inline `{id: auto}` only for virtual models. ❌ `{id: gpt-5-mini}` for a real model.
- **Deny by default.** List only requestable models in `interface.models`; add `access` rules to restrict who gets which. ✅ `access: [{modelIds: [gpt-5-mini], identityGroups: [...]}]` ❌ opening everything then trying to block.
- **Prefer routes over rewrites.** Use `routing` to choose where a model goes; `overrides` only when the model name must change.
- **One concern per classifier.** A classifier is an LLM call per request; reuse one across rules.
- **`failClosed: true` on classifiers that enforce policy** (safety); leave the default (fail open) for cost optimisation. Say which you chose.
- **Match the credential header to the provider.** OpenAI `Authorization`, Anthropic `x-api-key`, Gemini `X-goog-api-key`, Bedrock `amazonSigv4`.
- **Local budgets.** Wallet policies are stripped from local runs by default. If the user wants budgets enforced locally, tell them `LOCAL_MODELWALLET_CHECK=true` on `run-local` (see `agent-network` `references/cli.md`).

## Troubleshooting

**Build fails with an unknown property error:** the field is not in the fetched schema. Check `$SCHEMAS/model_routers.json`, re-run `fetch-schemas.sh --force` in case the cache is old.

**"Caller identity required." (401):** the identity expressions did not resolve for the authentication kind. For `apikey` auth use the client id (`#[authentication.clientId]`), not JWT claims; match identity-group claim names to what the expressions return.

**"Unauthorized: Client Secret is not present":** an apikey router expects `clientId:clientSecret` as the key.

**Caller gets "model not allowed":** the requested name is missing from `interface.models` or no `access` rule covers it for that identity group. Access is evaluated before any rewrite.

**Requests go to the default route unexpectedly:** no `routing.routes` entry matched. `when.model.ids` is exact, `patterns` is glob. Check the trace for the model the router saw after overrides.

**`userIds` / `clientIds` rejected in an identity group (schema, R18, error 1062):** only `claims` matching is implemented. Express them as claims.

**Harness cannot connect:** `model-router configure <router> <harness> --dry-run` and compare the URL with the port `run-local` printed; `interface.basePath` is part of the URL.

## Reference files

- `references/language.md`: the `modelRouters` language, the six evaluation stages, every section, rules that bite. Read before writing or changing a router.
- `references/cli.md`: router build errors, `model-router configure`, debugging recipes, `view-logs`.
- `references/secrets-and-references.md`: LLM service references, provider assets, choosing models, adding a provider.

## Related skills

- `agent-network`: scaffold, schemas, `exchange.json`, build, run-local, control center, publish and deploy.
- `build-agent-broker-project`: agents, brokers and MCP/A2A in the same network.
- `omni-gateway-config`: the Omni Gateway (formerly Flex Gateway) the router runs on; validate its conf.d, including a local run's `.deployment/local/ingress/config`, when a policy binding does not take effect.
- `omni-gateway-diagnose` and `omni-gateway-logs`: the gateway returns 5xx or unexpected errors that are not router decisions (a router refusal, such as "model not allowed", shows in the trace instead).
