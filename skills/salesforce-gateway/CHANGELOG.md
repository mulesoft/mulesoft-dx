# Changelog

All notable changes to the `salesforce-gateway` skill bundle are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.1.0] - 2026-12-15

### Added

- **`create-external-client-app`** — Set up the Salesforce Gateway LLM External Client Application in a Salesforce org (integration user, permission set, External Client Application + OAuth policies, credential retrieval, client_credentials smoke test) with check → validate → apply step scripts.
- **`bind-external-client-app`** — Apply or update the "Credential Injection - OAuth2" outbound policy on a MuleSoft LLM Proxy upstream using the credentials written by `create-external-client-app`.
- Imported from the standalone `tokenforce-skills` repo; `SKILL.md` files restructured to the repo's prose-skill layout (When to Use, Prerequisites, Bundled scripts, Troubleshooting, Related Skills).
