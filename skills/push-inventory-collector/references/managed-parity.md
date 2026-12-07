# Matching the managed scanner

Read this when the customer's inventory is a provider that also has a managed (pull) scanner. Apply that provider's section. Then the same agent, MCP server or API gets the same Exchange asset from either scanner: same external id, name, description, card or spec, instances and home page.

The call shapes stay in **Catalog of calls** in `SKILL.md`. This file adds what the zip must contain. The helpers named here (`sanitize`, `sanitize_without_hash`, `sanitize_dots_only`, `abbreviate`, `normalize_agent_card`, `instances_file`, `mcp_metadata`) are in `references/agent-card-normalization.md`.

## What push cannot match

These differences come from the push scanner itself. A zip cannot change them, so do not try.

- **One version.** Every pushed asset is published as version `1.0.0` (`PushPublicationVersion`). Several managed scanners publish one Exchange version per provider version: Bedrock versions, API Gateway stages, APIM API versions, GoDaddy versions. Push publishes one, so each section says which one to pick.
- **Platform and provenance.** Pushed assets are always tagged `Customer Upload` / self-managed. Managed sets the real platform, for example `Amazon Bedrock`.
- **Extra metadata.** There is no channel for raw metadata, status or extensions. Examples: Bedrock `x-bedrock`, Snowflake `agent_spec`, Databricks extensions, Claude `modelId`, LangSmith `source`.
- **No http URL, no upload.** Push rejects an agent card without an http or https endpoint. Microsoft 365 Copilot agents have none (`url: ""`), so they cannot be pushed.
- **Asset types push has no artifact for.** Kong gRPC and GraphQL services, Informatica, Akamai.

## Rules for every provider

- **External id.** The zip's top-level directory is the managed asset id given below. It is case sensitive, so copy the prefix exactly.
- **`config.json`.** `name` is the managed name, cut to 255. `description` is `abbreviate(description)`: over 250 characters, the first 247 plus `...`.
- **Agent instances.** Write `instances/external.json` with `instances_file`, one entry per serving endpoint, as the section says.
- **MCP instances.** Built only from the http(s) `transport.path` that `mcp_metadata` writes. Push ignores `instances/external.json` for MCP.
- **REST instances.** Write `instances/external.json` as in the section. Push copies `tags` and `policies` from it.
- **Home page.** `documentation/home.md` is optional. When a section lists fields, write one `**Label:** value` line per field, in that order, and skip a field with no value.

## AWS

### AgentCore agents

Covered in full by the AgentCore entry in `SKILL.md`: id `AGENTCORE{runtimeId}`, invoke URL stamp, synthesized card, one instance per endpoint. A v1 card with no `provider` now gets `{"organization":"Unknown","url":""}`, as managed does.

### AgentCore MCP (`AgentCoreMcpScannerService`, `AgentCoreMcpServerCard`)

- **External id.** `agentcoremcp-` + `sanitize_without_hash(runtimeId)`. For example `my_mcp-AbC123` becomes `agentcoremcp-my-mcp-abc123`.
- **Name and description.** Name is the runtime name, not `serverInfo.name`. Description is the runtime description, else `AgentCore MCP Server`.
- **Runtimes.**
  - Scan the latest runtime version only.
  - The qualifier is the first endpoint in `list-agent-runtime-endpoints` order. A runtime with no endpoint is skipped.
  - Managed does not filter by `READY`. A runtime that is not ready fails `initialize` and is skipped that way.
- **Card.** `mcp_metadata(invoke_url, initialize.capabilities, tools, provider={"organization":"AWS","url":"https://aws.amazon.com"}, protocol_version=initialize.protocolVersion, keep_all_tool_keys=True)`.
  - `invoke_url` is `https://bedrock-agentcore.{region}.amazonaws.com/runtimes/{quote(arn, safe="")}/invocations?qualifier={name}`.
  - That full URL is `transport.path`. Not `/mcp`.
- **Home page.** Runtime ID, Resource Name, Version, Status, Region, MCP Tools (`N available`), Server Name, Server Version.

### Bedrock agents (`BedrockAgentScannerService`)

- **External id.** `BEDROCK{agentId}`.
- **Version.**
  - Skip `DRAFT`.
  - A version needs an alias other than `TSTALIASID` that routes to it. Without one, skip it.
  - Managed publishes every remaining version. Push publishes one, so use the highest numeric version.
  - With no publishable version, skip the agent (count only unless `--verbose`).
- **Name and description.** Name is `agentName`. Description is the version's `description`, else `AWS Bedrock AI Agent`.
- **Invoke URL.** `https://bedrock-agent-runtime.{region}.amazonaws.com/agents/{agentId}/agentAliases/{aliasId}/sessions/`.
- **Card.** Built from Bedrock fields. Call `normalize_agent_card(None, name, description, invoke_url, synthesized=card, a2a=False, other_shape="v03")`. The file is `other-card.json`, keeping `protocolVersion` and `capabilities` as managed does. The synthesized `card`:
  - `name`, `description`;
  - `version` is the Bedrock version;
  - `protocolVersion "0.3.0"`;
  - `provider {"organization":"AWS","url":"https://aws.amazon.com"}`;
  - `capabilities {"streaming":true,"pushNotifications":false,"stateTransitionHistory":false}`;
  - `defaultInputModes ["text","json"]`, `defaultOutputModes ["json"]`;
  - `skills` from the rules below.
- **Skills.** Every skill has `examples`, `inputModes` and `outputModes` set to `[]`.
  - **Action groups.** One per `ENABLED` action group that is not an MCP bridge, and that has an id and a name.
    - `id` is `actionGroupId`, and `name` is `actionGroupName`.
    - `description` is the action group description, else its name.
    - `tags` are the tool names the group defines.
  - **Knowledge bases.** One per `ENABLED` knowledge base.
    - `id` is the knowledge base id.
    - `name` is the knowledge base name, else its id.
    - `description` is the knowledge base description, else the summary description, else the id.
    - `tags ["knowledge-base"]`.
  - **Collaborators.** One per collaborator.
    - `id` is `collaboratorId`, and `name` is `collaboratorName`.
    - `description` is the collaboration instruction (trimmed), else the collaborator name. When there is an alias ARN, add the sentence `Alias: {aliasArn}`. Join with `" "` when the text ends in `.`, `!` or `?`, otherwise with `". "`.
    - `tags ["collaborator"]`.
- **Instance.** One, named after the card, at the invoke URL.
- **Home page.** Agent ID, Resource Name, Created At, Updated At, Version, Status, URL, AWS Account ID, AWS Region, Foundation Model, Instruction.

### API Gateway REST (`AwsRestApiGatewayScannerService`, `AwsSpecTransformer`)

- **External id.** `awsapigw-{apiId}`.
  - Managed publishes one Exchange version per stage under that one id. Push publishes one version per id.
  - With one stage, use `awsapigw-{apiId}`.
  - With several stages, write one zip per stage as `awsapigw-{apiId}-{stage}`. Tell the customer these ids differ from managed.
- **Name and description.** Name is the REST API `name`. Description is the REST API `description`, omitted when empty.
- **Spec.** `get-export` `oas30`, `application/json`. Then apply the managed transform:
  - Set `info.version` to the stage name.
  - Give every operation without `responses` the value `{"default":{"description":"Catch-all response for missing status codes"}}`.
  - Set the scope list to `[]` in each security requirement that names an `apiKey` scheme.
- **Instance.** One per stage.
  - The name is `awsapigw-{apiId}-{stage}`.
  - `consumerUrl` is the first custom domain mapped to that stage: `https://{domain}`, plus `/{basePath}` unless the base path is `(none)`. Else `https://{apiId}.execute-api.{region}.amazonaws.com/{stage}`.
  - With the execute-api endpoint disabled and no custom domain, write no instance.
  - `tags` are the stage tags as `key:value` strings.
- **Home page.** REST API, REST API ID, Stage, AWS Region, Consumer URL, Description.

## Google

### Vertex agents (`VertexAgentScannerService`)

- **External id.** `VERTEX{project}{location}{engineId}`, with no separators.
- **Card** from the engine's `spec.classMethods` A2A card:
  - **v0.3 card.** Call `normalize_agent_card(card, displayName, description, invoke_url, overrides=...)`.
    - `overrides` sets `name` to `displayName`, `description` to the engine `description` (else the card's), and `provider` to `{"organization":"Google","url":"https://ai.google.dev"}`.
    - `invoke_url` is `https://{location}-aiplatform.googleapis.com/v1/{engine.name}:query`.
  - **v1 card.** Call `normalize_agent_card(card, displayName, engine description)`, with **no** `invoke_url`. Managed keeps a v1 card's own interfaces.
    - `name` is the card's, else `displayName`.
    - `description` is the card's, else the engine's.
    - `version` is the card's, else `1.0.0`.
  - **No card.** Use the synthesized `a2a-card.json` from the Vertex entry in `SKILL.md`, with `provider {"organization":"Google","url":"https://ai.google.dev"}` and the `:query` URL.
- **Instance.** One, named after the card.
- **Home page.** Agent ID, Project, Region, then the line `See resource <url> for more information.`, then Created and Updated.

### Apigee REST (`ApigeeScannerService`)

- **External id.** `apigee-{proxyName}`.
- **Name and description.** Name is the proxy name. Description is `Apigee API Proxy: {proxyName}`.
- **Spec.** The first `.yaml`, `.yml` or `.json` file under `apiproxy/resources/oas/` whose root has `openapi` or `swagger`. Otherwise use the fallback spec in the Apigee entry in `SKILL.md`, with `info.version` `current`.
- **Instances.** One per deployment, named `{proxyName}-{environment}`, at `https://{org}-{environment}.apigee.net`.

## Microsoft

### Copilot Studio agents (`CopilotDataverseClient`, `CopilotAgent`)

- **Environments.** Use `GET https://api.bap.microsoft.com/providers/Microsoft.BusinessAppPlatform/scopes/admin/environments?api-version=2020-10-01` with the scope `https://service.powerapps.com/.default`. Do not use the `api.powerplatform.com` Environment Management API: it is delegated-only, and the script runs app-only (`ResourceGraphClient` javadoc).
- **Bots.** `GET {dataverse}/api/data/{version}/bots` with:
  - `$filter=not startswith(schemaname,'msdyn_') and not startswith(schemaname,'msft_') and publishedon ne null`
  - `$orderby=createdon,botid`
- **External id.** `MSCOPILOT{botid}`.
- **Card.** `normalize_agent_card(None, name, description, invoke_url, synthesized=card, a2a=False, other_shape="v03")`.
  - `invoke_url` is `https://directline.botframework.com/v3/directline/conversations/`.
  - The synthesized `card` has `provider {"organization":"Microsoft Copilot","url":"https://copilotstudio.microsoft.com"}` and `capabilities {"streaming":false}`.
  - Skills come from active bot components (`statecode` 0).
- **Instance.** One, named after the card.

### Azure AI Foundry agents (`AzureAIFoundryAgentScannerService`, `AzureAIFoundryAgent`)

- **External id.** `AZUREAIFOUNDRY{agentId}-{hash16}`. `hash16` is the first 16 hex characters of SHA-256 of `{resource}:{project}`.
- **A2A agents.**
  - Fetch the card from `/endpoint/protocols/a2a/agentCard/v1.0`, else from `v0.3`. Do not stamp a URL.
  - When the card's `provider` is missing, has a blank `organization`, or has `organization` `Unknown`, pass `overrides={"provider":{"organization":"Microsoft Azure AI Foundry","url":"https://ai.azure.com"}}`.
- **Other agents.** Build an `other-card.json` with the `openai/responses` URL, the same provider, and one skill per tool.
- **Cap.** Managed reads up to 50,000 agents over 100 pages. The skill's 50 is the page size.

### Azure API Management REST (`AzureApimVersionSetGrouper`)

- **External id.** `azureapim-{serviceName}-{suffix}`.
- **Name.** `{serviceName}/{api displayName}`.
- **Spec.**
  - Clean the export: add a missing `items` to array schemas, and drop an `example` that is not an object where the schema needs one.
  - With no export, use a placeholder spec so the API is still published.
- **Instances.** One per online revision, at the gateway URL, with tags.
- **Versions.** Managed publishes one asset per API version. Push publishes one version per external id.

### Azure API Management MCP (`AzureApimMcpScannerService`)

- **External id.** `azureapimmcp-` + `sanitize(lower("{instance}/{api}"))`.
- **Card.** There is no `initialize` handshake. Tools come from the API's control-plane `mcpTools[]` (`name`, `description`); APIM exposes no argument schemas, so each tool's `inputSchema` is `{"type":"object"}`.
  - Call `mcp_metadata(url, {"tools": {}} if tools else None, tools, provider={"organization":"Microsoft","url":"https://azure.microsoft.com/en-us/products/api-management"}, kind=...)`.
  - `url` is the gateway URL plus the API path and the MCP endpoint. `kind` is `sse` for an SSE API, else `streamableHttp`.
  - No `protocolVersion`.

### Microsoft 365 MCP (`M365McpScannerService`, `M365McpServerCard`)

- **Calls.** Graph `GET https://graph.microsoft.com/v1.0/copilot/admin/catalog/packages`, then each package's MCP elements. Scope `https://graph.microsoft.com/.default`.
- **External id.** `ms365mcp-{tenantId}-{packageId}-{elementId}`.
- **Name and description.** Name is the package display name, else the definition `displayName`. Description is the long description, else the short description, else the definition `description`.
- **Card.** `mcp_metadata(endpoint, {"tools": {}} if tools else None, tools)`, with a public https endpoint.
  - `capabilities` has `tools` true only when there are tools, and the other three false.
  - No `provider` and no `protocolVersion`. Tools use the default rules.

### Microsoft 365 Copilot agents

A managed scanner exists (`Ms365CopilotAgentCard`, id `MS365_COPILOT{agentId}`). Its agents have no endpoint (`url: ""`), so push cannot publish them. Do not invent a URL. Tell the customer to use the managed scanner.

## Databricks and Snowflake

### Databricks agents (`DatabricksAgentScannerService`, `DatabricksAgentCard`)

- **External id.** `DATABRICKS_ENDPOINT_{endpoint id}`. That is the UUID, not the endpoint `name`.
- **Filter.** Skip external-model endpoints, endpoints with no config, and `system.ai.*`.
- **Name and description.** Name is tag `exchange/display_name`, else `name`. Description is tag `exchange/description`, else `Databricks Serving Endpoint Agent`.
- **Invoke URL.** `{workspace}/serving-endpoints/{name}/invocations`.
- **Card.** `normalize_agent_card(None, name, description, invoke_url, synthesized=card, a2a=False, other_shape="v03")`. The synthesized `card`:
  - `protocolVersion "0.3.0"`, `version "1.0.0"`;
  - `provider {"organization":"Databricks","url":"{workspace}"}`;
  - `capabilities {"streaming":true,"pushNotifications":false,"stateTransitionHistory":false}`;
  - `defaultInputModes ["text","json"]`, `defaultOutputModes ["json"]`;
  - one skill `{name}-skill`. Its `name` is the OpenAPI `info.title`, else the display name. Its `description` is `info.description`, else `Databricks Serving Endpoint`. It has empty `tags`, `examples`, `inputModes` and `outputModes`. If the OpenAPI call fails, use `skills []`.
- **Instance.** One, named after the card.
- **Home page.** Endpoint ID, Creator, State, Endpoint URL, Workspace, Created.

### Databricks MCP (`DatabricksMcpScannerService`, `DatabricksMcpServerCard`)

- **External id.** `databricksmcp-` + `sanitize(display name)`.
- **Name.**
  - Use `serverInfo.name`, made readable: split on `_`, space and `-`, uppercase `ai`, `mcp` and `sql`, capitalize the other words, and append ` MCP` when it is missing.
  - Ignore a `serverInfo.name` that equals `databricksmcpserver` once separators are removed, and use the name for its path instead:

    | Path | Name |
    |---|---|
    | `/api/2.0/mcp/functions/system/ai` | `Databricks System AI MCP` |
    | `/api/2.0/mcp/sql` | `Databricks SQL MCP` |
    | `/api/2.0/mcp/genie` | `Databricks Genie MCP` |

  - Genie spaces use the space title. Connections and apps use their name, made readable the same way.
- **Description.** `Databricks MCP server`.
- **Card.** `mcp_metadata(full MCP URL, initialize.capabilities, tools, provider={"organization":"Databricks","url":"{workspace}"}, protocol_version=initialize.protocolVersion)`.
- **Cap.** 500 servers.
- **Home page.** Endpoint Name, Endpoint ID, Creator, Workspace, MCP Endpoint, MCP Tools (`N available`), Server Version.

### Snowflake agents (`SnowflakeAgentScannerService`, `SnowflakeAgentCard`)

- **Filter.** Skip schema `INFORMATION_SCHEMA`.
- **External id.** `snowflake-` + `sanitize(lower("{db}.{schema}.{agent}"))`.
- **Name and description.** Name is the agent `name`. Description is `comment`, else `agent_spec.instructions.response`, else `instructions.orchestration`, else `Snowflake Cortex Agent`.
- **Invoke URL.** `{account}/api/v2/databases/{db}/schemas/{schema}/agents/{name}:run`, with each segment percent-encoded.
- **Card.** `normalize_agent_card(None, name, description, invoke_url, synthesized=card, a2a=False, other_shape="v03")`. The synthesized `card`:
  - `protocolVersion "0.3.0"`, `version "1.0.0"`;
  - `provider {"organization":"Snowflake","url":"{account}"}`;
  - `capabilities` with all three false;
  - modes `["text","json"]` in and out;
  - one skill per `agent_spec.tools[]` entry:
    - `id` is `sanitize_without_hash(tool name)`, with `-2`, `-3` added for duplicates;
    - `name` is the tool name;
    - `description` is `Snowflake Cortex tool of type '{type}'`;
    - `tags ["snowflake","cortex",type]`;
    - `examples` is `instructions.sample_questions`.
  - Also add the entries from `agent_spec.skills[]`.
- **Instance.** One, named after the card.
- **Home page.** Fully-Qualified Name, Database, Schema, Owner, Account, Run Endpoint, Created, Comment.

### Snowflake MCP (`SnowflakeMcpScannerService`, `SnowflakeMcpClient`)

- **List.** `SHOW MCP SERVERS IN ACCOUNT`. Plain `SHOW MCP SERVERS` lists only the session's scope. The row columns are `created_on, name, database_name, schema_name, owner, comment`.
- **External id.** `snowflakemcp-` + `sanitize(lower("{db}.{schema}.{name}"))`.
- **Name and description.** Name is `serverInfo.title`, else `serverInfo.name`, else the server `name`. Description is `comment`, else `Snowflake Cortex MCP Server: {name}`.
- **Handshake.**
  - `POST {account}/api/v2/databases/{db}/schemas/{schema}/mcp-servers/{name}`.
  - Send `initialize` with `protocolVersion "2025-11-25"`, then `tools/list`.
  - A null `initialize` result means skip.
  - If `tools/list` fails, use no tools.
- **Published URL.**
  - Run `SELECT CURRENT_ORGANIZATION_NAME(), CURRENT_ACCOUNT_NAME()`.
  - The host is `https://{org}-{account}.snowflakecomputing.com`, lowercase with `_` as `-`. When that query fails, use the account URL's host.
  - The endpoint is `{that host}/api/v2/databases/{db}/schemas/{schema}/mcp-servers/{name}`.
- **Card.** `mcp_metadata(published URL, initialize.capabilities, tools, provider={"organization":"Snowflake","url":"{account URL}"}, protocol_version=initialize.protocolVersion)`.
- **Home page.** Fully-Qualified Name, Database, Schema, Owner, Account, MCP Endpoint, Created, MCP Tools (`N available`), Server Version, Comment.

## AI platforms

### Claude agents (`ClaudeAgentScannerService`, `ClaudeAgentCard`)

- **External id.** `sanitize("claude-" + agent id)`.
- **Archived agents.** Keep them. Managed does not filter them out.
- **Name and description.** Name is `name`, else `id`. Description is `description`, else `Claude Managed Agent`.
- **Invoke URL.** `https://api.anthropic.com/v1/agents/{id}/messages`.
- **Card.** `normalize_agent_card(None, name, description, invoke_url, synthesized=card, a2a=False, other_shape="v03")`. The synthesized `card`:
  - `protocolVersion "0.3.0"`, `version "1.0.0"`;
  - `provider {"organization":"Anthropic","url":"https://www.anthropic.com"}`;
  - `capabilities {"streaming":true,"pushNotifications":false}`;
  - modes `["text/plain"]`.
- **Skills.** Every skill has `examples`, `inputModes` and `outputModes` set to `[]`.
  - **`agent_toolset_20260401` tool.** One skill per `configs[]` entry whose `enabled` is not false:
    - `id` is `builtin-{name}`;
    - `description` is `Built-in Claude agent tool: {name}`;
    - `tags ["builtin-tool",name]`.
  - **`mcp_toolset` tool:**
    - `id` is `mcp-{mcp_server_name}`, and `name` is `MCP: {server}`;
    - `description` is `MCP toolset backed by server '{server}'.`;
    - `tags ["mcp",server]`.
  - **`custom` tool:**
    - `id` is `custom-{name}`;
    - `description` is the tool's own, else `Custom tool: {name}`;
    - `tags ["custom-tool"]`.
  - **Each `skills[]` item:**
    - `id` is `{type or "skill"}-{skill_id}`, and `name` is `skill_id`;
    - `description` is `Anthropic skill: {skill_id}` when the type is `anthropic`, otherwise `Custom skill: {skill_id}`, plus ` (v{version})` when there is a version;
    - `tags ["skill", type or "unknown"]`.
- **Instance.** One, named after the card.
- **Home page.** Claude Agent ID, Model, Model Speed, Tools, MCP Servers, MCP Server Names, Skills, Archived, System Prompt Length, Created At, Updated At, Archived At.

### LangSmith agents (`LangSmithScannerService`, `LangSmithAgentCard`)

- **Deployments.** Use deployments with `status=READY` and a `source_config.custom_url`.
- **Assistants.** Page with `POST {custom_url}/assistants/search` and body `{"limit","offset"}`. The assistant id is `assistant_id`, else `graph_id`. Skip an assistant with neither.
- **External id.** `sanitize("LANGSMITH-" + deployment name + "-" + assistant id)`. Use an empty deployment name when there is none.
- **Card.**
  - `GET {custom_url}/.well-known/agent-card.json?assistant_id={id}`.
  - A 404, or a body that is not a card, means skip (count only unless `--verbose`).
  - Do not stamp a URL. Name and description come from the card.
  - A v0.3 card gets `defaults={"provider":{"organization":"LangChain","url":"https://www.langchain.com"}}`. A v1 card gets none.
- **Instance.** One, from the card's endpoint.
- **Home page.** Deployment, Deployment ID, Assistant ID, Agent Server URL, Source, Deployment Type, Repository.

### GoDaddy ANS agents (`GoDaddyAnsAgentScannerService`)

- **External id.** `GODADDYANS-` + `sanitize_dots_only(host)`. The host is the agent host, else the one derived from the ANS name.
- **Card.**
  - Fetch it from `endpoints[0].metaDataUrl`.
  - Use `defaults` with:
    - modes `["text","json"]` in and `["json"]` out;
    - `provider {"organization":"GoDaddy","url":"https://www.godaddy.com"}`;
    - `capabilities` with all three false.
- **Instance.** One, named after the card.
- **Versions.** Managed publishes one version per GoDaddy version. Push publishes one.

### Salesforce Agentforce (`SalesforceAgentScannerService`)

- **External id.** `SALESFORCE_AGENT{BotDefinition Id}`.
- **Card.** Managed writes an `other-card.json` with no URL, so push rejects it unchanged. To publish anyway, use the bot's sessions URL as the card `url` and write no instance. Tell the customer the asset differs from the managed one.

### ServiceNow AI agents (`ServiceNowAgentScannerService`)

A managed ServiceNow scanner exists.

- **Records.** `alm_ai_system_digital_asset` with the filter `servicenow_ref_table=sn_aia_agent`.
- **External id.** `servicenow-` + `sanitize(sys_id)`.
- **Version.** `1.0.0`.
- **Description.** The role prompt, else the instructions, else `ServiceNow AI Agent`.
- **Card.** `other-card.json` whose `url` is `{instance}/alm_ai_system_digital_asset.do?sys_id={sys_id}`. When the agent publishes an A2A card, managed lays that card's fields over this one.
- **Instance.** One, named after the card.

## Kong

### Kong REST (`KongGatewayScannerService`, `KongCatalogIndexer`)

- **Filter.** Skip services with an `mcp` plugin, which belong to Kong MCP, and gRPC or GraphQL services.
- **Catalog join.** Join services to catalog APIs with `GET /v3/apis/implementations?filter[control_plane_id]=`, then `/v3/apis/{id}` and `/specifications/{specId}`. A 404 or 405 means no catalog.
- **External id.** `konggateway-{serviceId}`, with no hash.
- **Name and description.**
  - Name is the catalog API name, else the service name.
  - Description with a catalog description: `{catalog description} | Kong service: {proxy url} | routes: ...`.
  - Description without one: `Kong service: {url} | routes: {first path of up to 3 routes} (+N more)`.
- **Spec.**
  - Use the catalog spec when it is JSON.
  - Otherwise generate one, as managed does:
    - `openapi "3.0.0"`;
    - `info.title` the service name, `info.version "1.0.0"`, `info.description "API discovered from Kong Gateway service: {name}"`;
    - `servers [{"url": consumerUrl}]`;
    - one path per route path, with the route's methods in lower case (default `get`) and `responses {"200":{"description":"Success"}}`;
    - with no routes, a single `/` with `get`;
    - skip route paths that use regex (`~`) syntax.
- **Instance.** One, named `konggateway-{serviceId}`.
  - `consumerUrl` is the control plane gateway base URL (`config.proxy_urls[0]`), else the control plane endpoint.
  - `tags` are the service tags.
- **Home page.** Service, Control Plane ID, Catalog API, Consumer URL, Upstream URL, Description.

### Kong MCP (`KongGatewayMcpScannerService`, `KongGatewayMcpServerCard`)

- **Services.** Same calls as Kong REST. Keep services that have a plugin whose name contains `mcp` as a whole word when split on `-` or `_`, and whose protocol is http or https.
- **External id.** `konggatewaymcp-` + `sanitize(serviceId)`.
- **Name and description.** Name is the service name. Description is `MCP server discovered from Kong Gateway service: {name}`.
- **Card.** `mcp_metadata(url, None, None, provider={"organization":"Kong","url":"https://konghq.com"})`.
  - `url` is the gateway base URL plus the first route path, else the base URL alone.
  - There is no handshake, so the four capabilities are false and there are no tools and no `protocolVersion`.
  - With no http(s) URL, skip the service.

## Not covered yet

These scanners have parts no report pinned down to exact fields. Ask the customer, or read the managed class, before writing those fields:

- Copilot Studio skill fields from bot components.
- Foundry non-A2A skill fields.
- APIM `suffix` and the placeholder spec body.
- The Apigee and APIM home pages.
- Salesforce card fields beyond `url`.
- The ServiceNow card body.
- The Kong AI Catalog MCP servers (`konggatewaymcp-catalog-...`).
