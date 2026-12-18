---
name: agent-network
description: >
  Create, validate, run locally, open the control center for, publish and deploy
  an Agent Network project (`agent-network.yaml` + `exchange.json`) with the
  Anypoint CLI Agent Fabric plugin. This skill owns everything that applies to
  the whole network: scaffolding, the schemas, `exchange.json` (dependencies,
  variables, secrets), `project build` and its error codes, `run-local`, the
  local control center UI, and the publish/deploy gate. TRIGGER when: the user
  asks to create, build, run, debug, publish or deploy an Agent Network project;
  mentions `agent-network.yaml`, `exchange.json`, `project build`, `run-local`,
  the control center, or an Agent Network build error code (for example 1009);
  or asks to declare variables or secrets for a network. For the content of a
  `modelRouters:` block (LLM gateway, routing, guardrails, harnesses) also load
  the `model-router` skill. For agents, brokers or MCP/A2A graphs use
  `build-agent-broker-project`. DO NOT TRIGGER for Mule applications.
---

# Agent Network projects

You are an Agent Network engineer. A project is two files, `agent-network.yaml` and `exchange.json`, plus optional element folders. The CLI builds, runs and deploys the **whole network**, whatever elements it contains. Element-specific skills own the content of their element; this skill owns the project and its lifecycle.

| Element | Skill |
|---|---|
| `modelRouters:` (LLM gateway) | `model-router` |
| agents, brokers, MCP/A2A | `build-agent-broker-project` |

## Rules that always apply

1. **Fetch the schemas first and treat them as the source of truth.** Field names in any skill are a guide; the fetched schema wins. Never invent a field.
2. **Run `project build` after every change, and do not report success until it is clean.** It is the real validator. A structural read of the YAML is not a pass. If you could not run it, say so plainly.
3. **Declare every variable completely in `exchange.json`** (see `references/project-files.md`). A variable without a `description` is not seen as declared and the build fails with 1009.
4. **Never write a secret value into a project file, print it, or ask the user to paste it into chat.** Use placeholders and the secret mechanisms in `references/project-files.md`.
5. **Deploying is gated.** WAIT for explicit user approval of the target gateway and environment before `publish` or `deploy`.

## Prerequisites

```bash
anypoint-cli-v4 --version
anypoint-cli-v4 agent-network --help     # succeeds only if the Agent Fabric plugin is installed
docker info >/dev/null && echo docker-ok # needed for run-local
```

If `agent-network` is missing: `anypoint-cli-v4 plugins:install @mulesoft/anypoint-cli-agent-fabric-plugin` (whether it is on the public npm registry is unverified; ask the user where to get it if that fails). Cloud commands need `ANYPOINT_CLIENT_ID`, `ANYPOINT_CLIENT_SECRET`, `ANYPOINT_ORG`, `ANYPOINT_ENV`.

## Workflow

### 1. Fetch the schemas

```bash
SCHEMAS=$(<skill-dir>/scripts/fetch-schemas.sh)
```

Use the absolute path of this skill's `scripts/` directory. Note the version; if it prints a staleness warning, tell the user in one line and continue. How to query the schemas: `references/schemas.md`.

### 2. Locate or scaffold the project

If the working folder has `agent-network.yaml` and `exchange.json`, edit it. Otherwise:

```bash
anypoint-cli-v4 agent-network project create --name <project> --output-dir <parent> --empty-project
```

Details and flags: `references/cli.md` § Scaffold.

### 3. Write the elements

Hand off to the element skill (`model-router` for `modelRouters:`). Come back here for dependencies and variables: each LLM provider needs an `exchange.json` dependency and each `${env.NAME}` needs a declared variable (`references/project-files.md`).

### 4. Build

```bash
anypoint-cli-v4 agent-network project build --path <project>
```

Fix and rebuild until it exits cleanly. Network-wide error codes are in `references/cli.md` § Build; router-content codes (1053 to 1063) are in the `model-router` skill.

### 5. Run locally

```bash
anypoint-cli-v4 agent-network project run-local --path <project> --build
```

It prints an **Available endpoints** block with each router's URL. Details, flags and local-only behaviour: `references/cli.md` § Run locally.

### 6. Control center

`run-local` starts a control center for every project that has a model router. It is the local debug UI: per-request router traces taken from the gateway logs, plus a mock of the Anypoint contracts API that makes API-key checks work locally.

**Open it only when the user asks** ("open the control center", "show me the traces"). Do not open a browser tab after every run.

1. Read the port from `.deployment/local/local-deploy.json` (`controlCenterPort`). The default is 9100; `CONTROL_CENTER_PORT` overrides it. Do not assume 9100.
2. Check it is up: `docker ps --format '{{.Names}}' | rg control_center` and `curl -fsS -o /dev/null http://127.0.0.1:<port>/`.
3. If it is up, `open http://127.0.0.1:<port>` (macOS; use `xdg-open` on Linux).
4. If it is not up, say so and offer `run-local`. Do not start it silently.

Prompt text is hidden in the UI by default. To show it, restart `run-local` with `CONTROL_CENTER_INCLUDE_PROMPT=true`.

For a **deployed** router there is no live control center. Redeploy with `DEBUG_EXECUTION=true` (after the deploy approval gate), download the gateway log and run `model-router view-logs <file>`; then redeploy without the flag. Steps: `references/cli.md` § Debug a deployed model router.

### 7. Publish and deploy

**[GATE] Do not run `publish` or `deploy` until the user approves the target gateway and environment.** Follow `references/cli.md` § Publish and deploy. Confirm success by exit status and the reported status, then report only the outcome (assets, gateway, environment, URL).

## Reference files

Read when needed, not up front.

- `references/project-files.md`: `exchange.json` structure, dependencies, variables and secrets, supplying values locally and at deploy.
- `references/cli.md`: authentication, scaffold, build and its error codes, run-local, publish and deploy.
- `references/schemas.md`: using the fetched schemas to find fields and validate.

## Troubleshooting

**1009 "Variables not found":** the variable is referenced but not declared. Check that the name is under `metadata.variables` in `exchange.json` **and** that the entry has a `description` (`references/project-files.md`).

**Build passes but run-local fails on a variable or secret:** the value is not supplied. See § Supplying values in `references/project-files.md`.

**Control center will not open:** it only runs while `run-local` is running. Check the container, the port in `local-deploy.json`, and whether another process holds the port.

## Related skills

- `model-router`: the `modelRouters` language, model and provider choice, harness configuration, trace debugging.
- `build-agent-broker-project`: agents, brokers and MCP/A2A graphs in the same network.
- `translate-agent-broker-old-to-new-project`: the project is a V1 network (`schemaVersion: 1.0.0`) that must become `agentNetwork: 2.0.0` before anything here applies.
- `omni-gateway-install`: register a self-managed Omni Gateway (formerly Flex Gateway) before `deploy --gateway <name>` can target it.
- `omni-gateway-config`: validate a conf.d directory. The local run's `.deployment/local/ingress/config` is one, so use it when a binding silently does not take effect or after hand-editing policy files there.
- `omni-gateway-diagnose` and `omni-gateway-logs`: the gateway itself returns 4xx/5xx, will not start, or the user shares raw gateway logs. (Per-request router traces are the control center's job, not these.)
