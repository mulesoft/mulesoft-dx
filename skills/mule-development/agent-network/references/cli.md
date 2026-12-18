# CLI workflow for Agent Network projects

The CLI is **not bundled** with this skill. Use the plugin installed on the machine and read its own help: `anypoint-cli-v4 agent-network --help` and `<command> --help`. Source and docs live in the `anypoint-cli-agent-fabric-plugin` repository (`README.md`, `docs/local-run.md`, `docs/secrets-management.md`, `TROUBLESHOOTING.md`). If a flag below is rejected, trust `--help`: some commands are hidden and change between plugin versions.

All commands are `anypoint-cli-v4 agent-network ...`. Examples abbreviate the prefix to `agent-network`.

## Authentication

Cloud-facing commands (build resolves assets from Exchange; publish; deploy; run-local policy download) need credentials:

```bash
export ANYPOINT_CLIENT_ID=...    ANYPOINT_CLIENT_SECRET=...   # connected app
export ANYPOINT_ORG=<orgId>      ANYPOINT_ENV=<environment>   # env defaults to Sandbox
export ANYPOINT_HOST=anypoint.mulesoft.com                    # EU/Gov: override
```

Never echo these. Never put them in a project file.

## Scaffold

Needs the auth env vars (`ANYPOINT_ORG` supplies the default `groupId`).

```bash
agent-network project create --name <project> --output-dir <parent> --empty-project
```

`--empty-project` gives `agent-network.yaml` (`agentNetwork: 2.0.0`, `info`, `registry: {}`) and `exchange.json`, with no agents, brokers or MCP servers. Without it you also get an example agent, MCP server, broker, an `openai` dependency and example variables; delete what you do not need.

| Flag | Meaning |
|---|---|
| `-n, --name` | Project name; also the folder name and default `assetId` |
| `-o, --output-dir` | Parent folder |
| `--create-dir` / `--no-create-dir` | Create `<output-dir>/<name>` (default) or scaffold into `--output-dir` itself |
| `--empty-project` | Skip the example agent, MCP server, broker and LLM |
| `--group-id` | Defaults to the selected org id |
| `--asset-id` | Only `A-Z a-z 0-9 _ -` |
| `--asset-version` | Default `0.0.0` |
| `--api-version`, `--tab-size` | Optional |

## Build (the validator)

```bash
agent-network project build --path <project>
```

Runs, in order: schema validation of `agent-network.yaml`, variable checks, dependency resolution, element compilation (model routers call the router compile service), and placeholder checks. Output goes to `target/`; no literal secret is written there. `--debug` for verbose output. A non-zero exit is a failure; fix and rebuild.

Network-wide error codes:

| Code | Meaning | Fix |
|------|---------|-----|
| 1009 | variable referenced but not declared | declare it under `metadata.variables` **with a `description`** (`project-files.md`) |
| 1098 | a variable is named `env` or `env.*` | declare `NAME`, not `env.NAME` |
| 1061 | an LLM behind a service is not a resolved dependency | add it to `exchange.json` `dependencies` and rebuild |

Router-content codes (1053 to 1063, 1097) are in the `model-router` skill.

`IGNORE_AMF_CHECK` is an unsupported development escape hatch that skips validation. Never use it to make the build pass.

## Run locally

```bash
agent-network project run-local --path <project> --build        # build, render, docker compose up
agent-network project run-local --path <project> --build-only   # render .deployment/local without Docker
agent-network project run-local --path <project> --watch        # rebuild and re-apply on file change
agent-network project run-local --port 9090                     # pin the ingress port (default: first free from 8081)
agent-network project run-local --property NAME:value           # override a variable (avoid for secrets)
agent-network project stop-local --path <project>
agent-network project export-logs --path <project>              # collect container logs
```

- `run-local` and `secrets` are hidden commands but invokable. Ctrl+C tears the environment down.
- On start it prints an **Available endpoints** block with each router's URL (and `basePath`); the same data is in `.deployment/local/local-deploy.json` (`modelRouters[]`, `controlCenterPort`).
- The gateway image is amd64-only; on arm64 it runs under emulation and is slow to become ready.
- Local renders strip policies the disconnected gateway does not support and log a warning per removed rule. Wallet (budget) policies are among them: set `LOCAL_MODELWALLET_CHECK=true` to keep them so budgets are enforced locally. This needs a plugin build that supports the flag; if the warning still appears, the plugin is too old.
- The gateway only loads new policy builds when its container restarts. If policy files under `.deployment/local/ingress/config` were replaced by hand, restart the Flex container; `run-local` regenerates and overwrites hand-swapped files.

### Control center

Started with every project that has a model router. Default URL `http://127.0.0.1:9100`; read the real port from `.deployment/local/local-deploy.json` (`controlCenterPort`), overridable with `CONTROL_CENTER_PORT`. It serves the per-request trace UI and a mock of the Anypoint contracts API. Prompt text is hidden unless `CONTROL_CENTER_INCLUDE_PROMPT=true`. It exists only while `run-local` is running. See SKILL.md § Control center for when and how to open it.

## Publish and deploy

```bash
agent-network project publish --path <project>
agent-network project deploy  --path <project> --gateway <name> [--target-space <space>] [--property name:value ...] [--deployment-properties-file f.yaml]
agent-network project undeploy ...
agent-network project unpublish ...
```

- `--gateway/-g` selects single-gateway mode (recommended); a self-managed Flex gateway is resolved from API Manager. Alternatively `--ingress-gw` with `--egress-gw`. With no gateway flags it defaults to a gateway named `agent-network-gw`.
- `--property name:value` (repeatable) injects environment-specific values, including secrets (`project-files.md`).
- `deploy` auto-publishes if there is no lock file unless `--disable-autopublish`. It waits for readiness unless `--dont-wait-for-agent-network`. Knobs: `--max-retries`, `--request-timeout`, `--process-timeout`.
- `--disable-tracing` turns off tracing. `--force-ownership` takes over platform resources owned by another project; never use it without the user's explicit say-so.
- `setup gateways` and `setup dependencies` prepare gateways and the CLI's runtime dependencies; they are not where you add element references.

**Always confirm the target gateway and environment with the user before `publish` or `deploy`.**

Verify afterwards: exit status, then a simple request through the deployed URL, and report the gateway, environment and URL.

### Debug a deployed model router

A deployed router does not write per-request decision traces unless asked. The plugin reads `DEBUG_EXECUTION` from the CLI's environment at deploy time (`model-router-instance-facet.ts`) and, only when it is exactly `true`, turns on the trace of the inbound model policy.

1. **Get approval first.** This is a redeploy, so the same gate applies: confirm gateway and environment with the user.
2. Redeploy with the flag, using the same arguments as the original deploy:
   ```bash
   DEBUG_EXECUTION=true agent-network project deploy --path <project> --gateway <name> [same flags as before]
   ```
3. Reproduce the problem with a request through the deployed router.
4. Download the gateway log from Anypoint Platform (Runtime Manager / API Manager logs).
5. Read it: `agent-network model-router view-logs <file> [--port 9100] [--no-open]` opens the control center trace visualizer on that file. Prompt text shows only when the CLI process was started with `CONTROL_CENTER_INCLUDE_PROMPT=true`.
6. **Turn it off again**: redeploy without `DEBUG_EXECUTION` (approval gate again). Traces add log volume and can carry prompt-related data.

The flag only affects model routers. Local runs are the opposite: the trace is on unless `DEBUG_EXECUTION=false`.
