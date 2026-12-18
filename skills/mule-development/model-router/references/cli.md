# CLI for model routers

Project-level commands (auth, scaffold, build, run-local, control center, publish, deploy) are in the `agent-network` skill, `references/cli.md`. This file has only what is specific to routers. Commands are `anypoint-cli-v4 agent-network ...`; examples abbreviate the prefix to `agent-network`. If a flag is rejected, trust `--help`.

## Router build errors

Raised by `project build` for router content (network-wide codes such as 1009 and 1098 are in the `agent-network` skill).

| Code | Meaning | Fix |
|------|---------|-----|
| 1053 | unknown identity group | declare it in `context.identityGroups` or fix the name |
| 1055 | literal secret in a service or `authorizationValue` | use a whole-value `${...}` placeholder |
| 1058 | classifier/cost rule `kind` not `decisions` or `chat` | fix `kind` |
| 1059 | `service.ref` not declared in the router's `services`, wrong kind, or local asset without metadata | declare under the router's `services` |
| 1060 | auth kind not supported by that LLM asset | use a listed kind |
| 1061 | the LLM behind a service is not a resolved dependency | add it to `exchange.json` `dependencies` and rebuild |
| 1062 | compile service rejected the router (422) | fix each diagnostic; pointers refer to `agent-network.yaml`; `userIds`/`clientIds` are unsupported, use `claims` |
| 1063 | compile request failed (network, 4xx/5xx) | retry; report the request id |
| 1097 | router cannot be rendered for run-local | see message; usually a compile-service output issue |

## Point a harness at the router

```bash
agent-network model-router configure <router-id> <harness> [--local | --docker] [--url <url>] [--model <id>] [--token <key>] [--dry-run] [--path .]
```

- `harness`: `claude-code`, `claude-desktop`, `codex`, `opencode`, `gemini-cli`, `pi`.
- `router-id` is the key under `modelRouters:`.
- `--local` (default) writes the harness configuration into the user's home directory. `--docker` launches the harness in a container with a temporary configuration and does not touch the home directory (not available for `claude-desktop`; only the container's workspace mount persists). `--dry-run` prints what would change without writing or launching.
- `--url` defaults to the local ingress URL; use it for a deployed router. `--model` defaults to the first model the router exposes. `--token` is the key the harness sends (default `model-router`); it is masked in output.
- **Apikey-authenticated routers need a real credential in the form `clientId:clientSecret`.** Pass it through an environment variable (`--token "$ANYPOINT_KEY"`) and check the variable name and that it is non-empty: a mistyped variable expands to an empty token and silently writes an empty key.

**Rule:** run with `--dry-run` or `--docker` first. Use `--local` only when the user asks, because it edits their dotfiles.

## Debugging

Pick the recipe by symptom.

| Symptom | Do this |
|---------|---------|
| "model not allowed" | Check the requested name is in `interface.models` and an `access` rule covers it for the caller's identity group. Access is checked **before** overrides. |
| Wrong provider got the request | Inspect the trace for the final model after overrides, then check `routing.routes` order; the first match wins and `patterns` are globs. |
| Classifier-based routing misbehaves | Check `minScore`, that the classifier `service` is reachable (`failClosed` decides what happens when it is not), and that category labels in `when.classification` match the declared ones exactly. |
| Rewrites seem "sticky" | Expected: after `overrides.caching.minTokens` the pick is pinned per conversation (cost rules: 300 s idle). Use a new conversation to retest. |
| Auth failures at the router | Re-check `interface.authentication` kind and the identity expressions; defaults come from the kind. 401 "Caller identity required." means no identity resolved (see SKILL.md troubleshooting). |
| Works locally, not deployed | Compare the deployed gateway's variables with `exchange.json` variables, and the gateway's Flex version. Still unclear: redeploy with `DEBUG_EXECUTION=true` and read the trace (below). |

**Local trace:** local runs turn the inbound model policy's per-request decision trace on by default (disable with `DEBUG_EXECUTION=false`). The easiest way to read it is the control center UI (`agent-network` skill § Control center). Raw logs: `docker compose -p local-run logs` or `project export-logs`.

**Deployed trace:** deploys enable it only when asked.

```bash
DEBUG_EXECUTION=true agent-network project deploy ...        # redeploy with tracing on (needs the deploy approval gate)
# download the gateway log from Anypoint Platform (Runtime Manager / API Manager logs), then:
agent-network model-router view-logs ~/Downloads/gateway.log [--port 9100] [--no-open]
```

`view-logs` opens the control center trace visualizer on that file. Turn the flag off again after debugging (redeploy without it; also behind the approval gate); traces add log volume. Full steps: `agent-network` skill, `references/cli.md` § Debug a deployed model router.
