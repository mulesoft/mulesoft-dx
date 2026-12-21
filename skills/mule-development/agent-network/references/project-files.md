# Project files: exchange.json, dependencies, variables, secrets

## exchange.json

Scaffolded by `project create`. Key fields: `main: agent-network.yaml`, `classifier: agentic-network`, `groupId`, `organizationId` (both default to `ANYPOINT_ORG`), `assetId`, `version`, `apiVersion`, `dependencies`, `metadata.variables`.

## Variables

Every `${env.NAME}` (or other placeholder) used by an element must be declared under `metadata.variables`.

```json
"metadata": {
  "variables": {
    "OPENAI_API_KEY": {
      "description": "OpenAI API key",
      "default": "",
      "secret": true
    }
  }
}
```

Rules, checked against the plugin source (`src/utils/variables.ts`, `flattenVariables`):

- **`description` is what makes an entry a variable.** An object without a `description` key is treated as a nested category, not a variable, so `{"secret": true}` alone is invisible and the build fails with **1009 "Variables not found"**. Always give every variable a `description`.
- Names with a dot nest (`myAgent.url` becomes `variables.myAgent.url`). A single-segment name such as `OPENAI_API_KEY` sits directly under `variables`.
- Do not name a variable `env` or `env.NAME` (error 1098). In a router, `${env.NAME}` already means the declared variable `NAME`.
- A `:` in a variable name or category is rejected (it is the separator of `--property name:value`).
- `secret` defaults to **true** when omitted; only `secret: false` opts out. Mark credentials `secret: true` explicitly anyway.
- Working example for credentials: `description` set, `default: ""`, `secret: true`. Unverified: whether a non-empty default on a secret is accepted; do not put one there.

## Dependencies

An LLM provider published to Exchange is declared as a dependency:

```json
{"groupId": "<asset group>", "assetId": "openai", "version": "<exact asset version>", "classifier": "llm-metadata", "packaging": "zip"}
```

Take `groupId` and `version` from the real asset, not from memory (this skill has `scripts/fetch-asset.sh <assetId> --type llm --dependency`). The router's `ref.namespace` is the same `groupId`. A missing dependency fails the build with error 1061.

## Secrets

In YAML, only whole-value placeholders such as `"${env.OPENAI_API_KEY}"`. A literal in a secret field fails the build (1055).

### Supplying values

| Where | How |
|-------|-----|
| Local run | `run-local` prompts for secrets with a masked prompt and stores them in the OS keychain (macOS Keychain, Linux `secret-tool`), or an AES-256-GCM encrypted file under `.deployment/local/.secrets.enc` when no keychain exists (force with `ANYPOINT_SECRETS_BACKEND=file`). They render as `${SECURE_<NAME>}` references, not plaintext. |
| Deploy | `--property <name>:<value>` (repeatable), or pre-filled values in `exchange.json` for non-secrets. Prefer passing from CI (`--property OPENAI_API_KEY:$OPENAI_API_KEY`) so the value never lands in shell history. |
| Manage local secrets | `agent-network project secrets --list [--json]`, `--delete <name>`, `--delete-all`. With `secret-tool` on Linux, list and delete-all are unsupported (`SECRETS_LIST_UNSUPPORTED`); use `--delete <name>`. |

Rules for the agent:

- Never ask the user to paste a key into chat. Give the variable name and the command; they provide it at the masked prompt or in CI.
- Never print, log or commit a secret. `.deployment/` can hold secret material; the CLI appends it to `.gitignore`, so check it stayed ignored.
- Rotating a key: `secrets --delete <name>`, re-run `run-local` to re-prompt, redeploy with the new `--property` value.
- `--property` on `run-local` puts a value on the command line. Avoid it for secrets.

## Removing a dependency or variable

Remove the element entries that use it first, then drop the dependency and the variable. Also remove variables nothing references any more.
