# Push Scanner Payload Schemas

A self-managed scanner accepts one ZIP per asset. Name the top-level directory with a stable external ID and put `config.json` and one artifact in its `specification/` directory.

```text
example-agent/
  specification/
    config.json
    a2a-card.json
  instances/
    external.json
```

## Artifact schemas

The scanner uses the Agent Fabric 1.2609.1 JSON Schema Draft 7 definitions below. The collector skill ZIP includes this guide and all eight schemas. Extract the ZIP before validating locally.

| Scanner type | Artifact filename | Validation schema |
| --- | --- | --- |
| Agent | `a2a-card.json` | [A2A v0.3 agent card](./schemas/1.2609.1/agent_card.json) |
| Agent | `a2a-v1-card.json` | [A2A v1 agent card](./schemas/1.2609.1/agent_card_v1.json) |
| Agent | `other-card.json` | [Provider-native agent card](./schemas/1.2609.1/other_card.json) |
| MCP server | `mcp-metadata.json` | [MCP server metadata](./schemas/1.2609.1/mcp_metadata.json) |
| REST API | `oas.json` or `oas.yaml` | OpenAPI 3.x or Swagger 2.0 with `info.title`, `info.version`, and `paths` |

Schema dependencies are available for [A2A v0.3](./schemas/1.2609.1/a2a.json), [A2A v1](./schemas/1.2609.1/a2a_v1.json), [provenance](./schemas/1.2609.1/metadata_provenance.json), and [asset references](./schemas/1.2609.1/references.json).

## Project metadata and endpoints

`specification/config.json` requires `name` and `type`. Set `type` to `agent`, `mcp`, or `rest-api` to match the scanner configuration. The display name can be up to 255 characters. The optional description is published with up to 250 characters.

```json
{
  "name": "Example agent",
  "type": "agent",
  "description": "Handles inventory questions."
}
```

An agent card must have a callable HTTP or HTTPS URL. For an uploaded agent, include one entry in `instances/external.json` per serving endpoint.

```json
{
  "instances": {
    "Example agent": {
      "consumerUrl": "https://example.com/agent"
    }
  }
}
```

For a remote MCP server, use a full HTTP or HTTPS URL in `transport.path` for `streamableHttp` or `transport.ssePath` for `sse`. MCP instances are derived from the artifact's transport. The `stdio` transport describes a local process.
