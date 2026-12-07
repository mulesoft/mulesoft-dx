# Provider inventory and authentication

Use the customer's API and authentication documentation to gather the evidence for the mapping. Ask for one missing piece at a time in the order defined in `SKILL.md`.

## Inventory

For the selected asset type, identify:

- The list operation and any detail, card, handshake, or export operation.
- Request methods, endpoints or SDK operations, and response field paths.
- Pagination and termination rules, the asset type check, and a stable external ID. Keep the ID the customer already uses for an asset when updating it.
- The response fields or approved defaults needed to construct the payload and determine its endpoint.

## Authentication

Use the authentication method the customer selects from their documentation. Identify the credential source and required fields, the token or signing request, how credentials are applied, the scope, and any expiry or refresh requirements. Use the documented identity check or a safe read to verify the intended account.

When the selected method uses a named profile or runtime identity, resolve it through the documented provider SDK or CLI. When it uses direct credentials, gather the required inputs, including a temporary session token when applicable. If the documented flow depends on a service-side credential unavailable to the script, ask for an executable alternative before generating it.

Provider credentials are sent only to the provider. MuleSoft Connected App credentials are sent only to the Anypoint token endpoint. Keep credential values out of chat, script arguments, logs, and ZIPs.
