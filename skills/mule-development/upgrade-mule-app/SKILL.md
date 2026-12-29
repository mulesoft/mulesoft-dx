---
name: upgrade-mule-app
description: Workflow required before any Mule application upgrade work. Call use_skill as your FIRST action — before reading project files (pom.xml, mule-artifact.json) or editing versions yourself — whenever the user asks to upgrade, migrate, bump, modernize, or move a Mule app to a newer Java version, a newer Mule Runtime version, or both. Covers upgrading Java and/or Mule Runtime, getting latest compatible connector versions, updating connector and plugin versions, and fixing impacts from operation changes in flows, DataWeave scripts, and MUnit tests. Even a targeted single-version bump like 'move this app to Java 17' or 'upgrade the runtime to 4.6' requires this workflow — do not hand-edit pom.xml versions and attempt the change yourself. When you call this skill, it must be the only tool call in that response.
license: Apache-2.0
compatibility: Requires Anypoint CLI v4 with the `@salesforce/anypoint-cli-dx-mule-plugin` DX plugin (>= 1.3.2), Java 8+, Mule Runtime
metadata:
  author: mule-dx-tooling
  version: "1.0.5"
  cli: anypoint-cli-v4
  theme: professional
allowed-tools: Bash Read Write Edit AskUserQuestion
---

# Mule App Upgrader

Upgrade Mule applications with automated version updates and end-to-end compatibility resolution.

## When to Use This Skill

**Use this skill when users request:**

- "Upgrade my Mule app Java version"
- "Upgrade Mule runtime"
- "Upgrade Java and Mule runtime"
- "Modernize Mule application"
- "Update dependencies for new Java/runtime"

**Trigger keywords:** upgrade, migrate, update, modernize · java, java version · mule runtime, runtime version · dependencies, compatibility.

---

## Prerequisites

```bash
anypoint-cli-v4 --version
anypoint-cli-v4 dx --help
anypoint-cli-v4 plugins        # DX plugin installed via plugins:install ("No plugins installed." on a fresh CLI)
anypoint-cli-v4 plugins --core # DX plugin bundled with the CLI
anypoint-cli-v4 conf
```

If tools are missing:

```bash
npm install -g anypoint-cli-v4-public
anypoint-cli-v4 plugins:install @salesforce/anypoint-cli-dx-mule-plugin
anypoint-cli-v4 conf username <username>
anypoint-cli-v4 conf password <password>
```

**Requires DX Mule plugin `@salesforce/anypoint-cli-dx-mule-plugin` ≥ 1.3.2.** Three independent reasons land on this floor: the skill provisions the source and target JDKs during the upgrade via `dx mule jdk download` (Steps 3b and 13), a subcommand that only exists in 1.3.0+; `describe-connector` (Step 7)'s session-token auth only works correctly for some connectors in 1.3.1+ — below that it authenticates fine for most connectors but exits 0 with an empty/failed response for others, with no indication it's a version problem; and plugins below 1.3.2 bundle a Flow Design Service whose Mule API copy is too old for runtimes released from 2026-10-07 (4.9.22, 4.12.4, 4.13.0, ...), so `describe-connector` exits 1 with no output (the script reports `no error text`) when the target runtime is one of those (Step 7 describes on the target runtime when it is 4.9 or later). An older plugin passes the `dx --help` presence check but fails at JDK-download time or at describe-connector time. `anypoint-cli-v4 plugins` prints the plugin version if it was installed with `plugins:install`; a fresh CLI carries its own bundled copy that only `anypoint-cli-v4 plugins --core` shows (e.g. `@salesforce/anypoint-cli-dx-mule-plugin 1.3.1 (core)`), and an installed copy overrides the bundled one. If the version is below 1.3.2, upgrade to the latest:

```bash
anypoint-cli-v4 plugins:install @salesforce/anypoint-cli-dx-mule-plugin
```

Use `plugins:install` rather than `npm install -g`: the CLI loads the plugin from its own plugin directory, and a global npm install of the plugin does not change the version it loads.

**After upgrading, re-run `anypoint-cli-v4 plugins` and confirm it now shows 1.3.2 or higher before proceeding.** A differently-shadowed `anypoint-cli-v4` (e.g. an nvm or another global-prefix conflict) can keep resolving first on PATH, so the old version keeps running despite a "successful" install. If the version didn't change, run `which -a anypoint-cli-v4` to find the shadowing install(s) and `npm config get prefix` / `npm root -g` to check which prefix the CLI is installed under, rather than retrying the same install again. If `which -a` shows a single CLI and the version still didn't change, stop and report it to the user instead of retrying. (An unversioned `plugins:install` replaces any copy installed earlier, including a pinned one, and a copy installed with `plugins:install` overrides the one bundled with the CLI.) `anypoint-cli-v4 plugins:uninstall @salesforce/anypoint-cli-dx-mule-plugin` falls back to the bundled copy, which is only an option when `anypoint-cli-v4 plugins --core` already shows 1.3.2 or higher.

Step 1's `validate_prerequisites.mjs` enforces this floor automatically and fails with the upgrade command above. `describe_connector.mjs` (Step 7) also re-checks reactively at its own failure point and attaches the same hint when it correlates, in case the plugin was installed/upgraded after Step 1 ran.

**Requires:** Mule Runtime **4.3+** and Java **8+**. Apps below either are not supported, upgrade to the baseline first.

**Required files in project:**
- `mule-artifact.json` - Mule application metadata
- `pom.xml` - Maven configuration
- Parent POM (if referenced in `pom.xml`)

---

## Telemetry

When `scripts/validate_prerequisites.mjs` runs, it sends one usage event per project per day to Anypoint ingestion: Anypoint organization and user ids, agent (e.g. `claude-code`, `cursor`), a hash of the project folder name, skill name and operating system; no code or file contents. It reuses the `anypoint-cli-v4` login (token-based sessions only), sends only to commercial control planes (not Government Cloud), skips runs from Vibes (which reports its own usage), and sends nothing on the first run, which only prints a notice. Opt out with `MULE_SKILLS_TELEMETRY=off`, `DO_NOT_TRACK=1` or `touch ~/.mulesoft-vibes/telemetry-off`; `MULE_SKILLS_TELEMETRY_DEBUG=1` sends inline and prints the response.

## Bundled scripts

This skill ships small Node.js (ESM, zero-dep) scripts under `scripts/`. Invoke them with the `Bash` tool — do not inline their contents into a response. The scripts persist their output to disk so later steps can consume it mechanically and are not at the mercy of shell variables that vanish when a Bash tool call returns:

| Script | Purpose | Output location |
| --- | --- | --- |
| `scripts/write_maven_settings.mjs` | Run before every direct `mvn` invocation the skill makes (Steps 3c, 16, 17, and `verify_dependency_tree.mjs`'s own internal call). Refreshes the `anypoint-exchange-v2` and `anypoint-exchange-v3` `<server>` credentials in a temp copy of `~/.m2/settings.xml` from the live `anypoint-cli-v4` session (Connected App > bearer token, same precedence the DX plugin itself uses) — refreshing whichever blocks already exist (both patched identically, since they share one bearer token) and **adding** whichever of the two is missing, directly in the temp copy. If the CLI session is empty (the CLI was never authenticated), falls back to the credential in Anypoint Code Builder's own `acb_settings.xml` (under `~/AnypointCodeBuilder/.tmp/<pid>/`, most recently modified wins), covering users who only ever signed in through the ACB IDE UI. Every other `<server>`/`<profile>`/`<mirror>` (Nexus, orbit, …) passes through untouched, and the real `~/.m2/settings.xml` on disk is never written to. No-op (returns the original path) when there's a `~/.m2/settings.xml` but no CLI/ACB session anywhere, or the file has no recognizable `<settings>` root to anchor an insertion on (e.g. a zero-byte file). When `~/.m2/settings.xml` doesn't exist at all, still checks for a CLI/ACB session first — if one is found, synthesizes a brand-new minimal settings.xml in the temp copy from that credential; only returns `path: null` when the file is absent AND no credential was found anywhere, since there's nothing to pass `-s` for in that case. Never logs or prints the credential value | stdout JSON `{path, patched, credentialKind, needsLogin, duplicateServerIds, warning?}` — `needsLogin: true` means no CLI/ACB session (the temp copy has no fresh Exchange credential); `duplicateServerIds` lists `<server><id>` values repeated in the real `~/.m2/settings.xml`, which Maven only warns about but can silently let a stale entry shadow the right one (tell the user; do not edit the file yourself) — `credentialKind` is `client`\|`token`\|`acb`\|`null`; `path` is `null` only when there's no source settings.xml AND no CLI/ACB credential, in which case omit `-s` (`mvn ${MVN_SETTINGS:+-s} ${MVN_SETTINGS:+"$MVN_SETTINGS"} ...`) rather than pass it — otherwise always safe to pass as `mvn -s <path>`. Run `scripts/cleanup_maven_settings.mjs "$MVN_SETTINGS"` right after the `mvn` call to remove the temp credential file |
| `scripts/ensure_mulesoft_releases_repo.mjs` | Step 1 — apply/re-check half of the releases-repo preflight (`validate_prerequisites.mjs` reports `mulesoftReleasesRepo`): verifies that `~/.m2/settings.xml` declares `https://repository.mulesoft.org/releases/` in an active profile (or that a catch-all `<mirror>` covers it), because describe-connector (Step 7) fails silently without it. Default mode only reads. `--apply` edits the user's real `settings.xml` (backup first, dedicated profile activated via `<activeProfiles>`, creates `~/.m2/repository` if missing) and must only run after the user confirmed | stdout JSON: check `{settingsPath, exists, covered, via, needsAdd}`; apply `{changed, settingsPath, backupPath, createdLocalRepo}` |
| `scripts/validate_prerequisites.mjs` | Step 1 — validate app directory (`pom.xml` + `mule-artifact.json`), parent-POM availability (if referenced), Anypoint CLI v4, **DX plugin ≥ 1.3.2** (version read from `anypoint-cli-v4 plugins`, falling back to `plugins --core` for the copy bundled with the CLI; required for `dx mule jdk download`, for describe-connector's auth for some connectors, and for describe-connector to run on runtimes released from 2026-10-07), and local **Maven on the 3.9.x or 3.10.x line** (MMP 4.x + MUnit require it; detect-and-instruct, never install). Also fails fast when there is no Anypoint session (no `anypoint-cli-v4` credential and no ACB `acb_settings.xml`) and warns on duplicate `<server><id>` entries in `~/.m2/settings.xml`. Validation-ONLY; exits non-zero when `errors[]` is non-empty | `tmp/upgrade-prereqs.json` (contains `inAppDir`, `parentDeclared`, `parentFound`, `cliPresent`, `dxPluginPresent`, `dxPluginVersion`, `dxPluginInRange`, `mavenVersion`, `mavenInRange`, `anypointSession`, `duplicateServerIds`, `errors[]`, ...) |
| `scripts/detect_current_mule_version.mjs` | Step 2a — determine the current Mule Runtime version from the `app.runtime` property, searching the child `pom.xml` then its full local parent chain (parent, grandparent, …) with `${...}` resolved against the merged chain, and flag versions below the supported floor (4.3). `--user-version <v>` persists a user-supplied/corrected value (also flagged via `belowFloor`) | `tmp/current-mule-version.json` (contains `version`, `source`, `resolvedFrom` (`"child"` \| `"parent"` \| `"ancestor"`), `needsUserPrompt`, `belowFloor`, `minSupportedVersion`, `warnings[]`, ...) |
| `scripts/detect_current_java_version.mjs` | Step 2b — determine the current Java version from `mule-artifact.json` `javaSpecificationVersions`, and flag versions below the supported floor (8). `--user-version <n>` persists a user-supplied/corrected value (also flagged via `belowFloor`) | `tmp/current-java-version.json` (contains `version`, `source`, `supportedVersions`, `needsUserPrompt`, `belowFloor`, `minSupportedVersion`, `warnings[]`, ...) |
| `scripts/resolve_jdk.mjs` | Step 3 & Phase 2 — ensure a JDK for a given Java **major** is available and report a usable `JAVA_HOME`. Resolves major → full build string (e.g. `8` → `8.0.472_8`) via `dx mule runtime list` (matrix-file fallback), reuses an already-installed JDK under the Anypoint Code Builder java dir, and downloads only when none is present. MAY download (network) unless `--no-download` | `tmp/resolve-jdk-<major>.json` (contains `major`, `requestedBuild`, `javaHome`, `javaBin`, `source`, `downloaded`, `available`, `errors[]`, ...) |
| `scripts/detect_current_mmp_version.mjs` | Step 3c (pre-build) — detect the app's **current** `mule-maven-plugin` version (read from the child `pom.xml` then its local parent chain, `${...}` resolved) so Step 3c knows whether to bump MMP for the baseline. Sets `needsPluginBump: true` when the current MMP is < 4.x (3.x can't run on Maven 3.9+ → bump to latest 4.x for the baseline build only). Detects the MMP version only; Maven compatibility is owned by the Step 1 Maven 3.9.x / 3.10.x pre-req. Validation-ONLY; no download, no mutation | `tmp/current-mmp.json` (contains `pluginVersion`, `pluginMajor`, `pluginDefinedIn`, `needsPluginBump`, `errors[]`, `warnings[]`, ...) |
| `scripts/set_plugin_version.mjs` | Step 3c **Case B** (literal MMP) — deterministically set a plugin's hardcoded `<version>` in `pom.xml` when `-D` can't override it. Matches the plugin block by `artifactId` (+ `groupId` when declared) and rewrites only that block's `<version>`, whitespace/tab-agnostic; leaves `${property}` versions untouched (that's the `-D` Case-A path) and safely handles POMs with multiple plugin blocks (build/plugins + pluginManagement). Callers revert the pom after the throwaway baseline build. Exit 0 on edit/no-op, 1 on not-found/error | stdout JSON `{artifactId, version, groupId, edits[]}` (mutates `pom.xml`) |
| `scripts/detect_current_munit_version.mjs` | Step 3c (pre-build) — detect the app's **current** MUnit version (the `munit-maven-plugin` plugin and the `munit-runner` / `munit-tools` dependencies, read from the child `pom.xml` then its local parent chain, `${...}` resolved) so Step 3c knows whether the baseline tests can run. Per artifact only the **effective** site counts (Maven semantics: a version on the plugin/dependency itself beats `pluginManagement`/`dependencyManagement`; within a tier the nearest pom wins), so a literal in a parent's management block that a child property shadows does not block the swap. Sites inside a `<profile>` are read too: whether a profile is active cannot be told from the pom, so a profile site counts as effective unless an always-present site outranks it (a child's own version shadows a parent profile's). A `${property}` takes every value an active profile may give it. When the effective sites disagree, the lowest major is reported. Sets `needsMunitBump: true` when the current MUnit is < 3.x (MUnit 2.x crashes on the required Maven 3.9.x with `NullPointerException: modelCacheFactory cannot be null` → run the baseline tests on the latest 3.x for the baseline build only). `swappable: false` when a site lives where the skill never writes (a literal in a shared parent POM, or a composite `${a}.${b}` version) → Step 3c asks for a packaging-only baseline instead. No MUnit in the app (`munitPresent: false`) is a clean no-op (`needsMunitBump: false`); MUnit declared but with no locally resolvable version (managed by a remote parent/BOM) is reported as present with `munitVersion: null` and a warning, and the baseline builds as-is. Validation-ONLY; no download, no mutation | `tmp/current-munit.json` (contains `munitPresent`, `munitVersion`, `munitMajor`, `munitDefinedIn`, `needsMunitBump`, `swappable`, `sites[]`, `errors[]`, `warnings[]`, `notes[]`, ...) |
| `scripts/set_munit_version.mjs` | Step 3c **MUnit swap** — deterministically set every MUnit version site in `pom.xml` (the `<munit.version>` property, the `munit-maven-plugin` plugin block, the `munit-runner` / `munit-tools` dependencies) to a 3.x-or-later version for the baseline build; same writer as Step 14 (`lib/munit-swap.mjs`), so mixed property/literal poms are handled. A `${property}` declared only in a parent POM is overridden by declaring it in the app's `pom.xml` (nearest wins); a shared ancestor is never written. Refuses (exit 1, nothing written) a target below 3.x, an effective literal version in an ancestor POM, or a composite version. Callers back up and revert the pom around the throwaway baseline build (one backup, shared with MMP Case B). Exit 0 on edit/no-op/no MUnit, 1 on refusal/error; **every** exit prints the JSON, and a refusal carries a `reason` in `edits[]` | stdout JSON `{version, edits[]}` (mutates `pom.xml`) |
| `scripts/classify_mvn_failure.mjs` | Steps 3c / 16.1 / 17 / 18 — classify a FAILED `mvn` log by whose credential was rejected (`exchange-auth` = CLI session expired; `mulesoft-ee-auth` / `other-repo-auth` = the user's own repo credentials are needed, so stop instead of spending a retry), or as `munit-maven-incompat` (MUnit 2.x crashed on Maven 3.9.x — a toolchain incompatibility, neither an app defect nor an auth problem; Step 3c swaps in MUnit 3.x or builds packaging-only), or as `network-timeout` (Maven's read/connect timeout reaching a repository — not an app defect; no retry is spent, one plain re-run in Steps 16 / 17 / 18 and in the Steps 12.0 / 14.5 `verify_dependency_tree.mjs` gates, then stop and tell the user to check network/VPN/proxy; its `hint` describes the problem only, the step says what to do next). Reads `[ERROR]` lines and unprefixed stack-trace lines (`Caused by: …`), not `[INFO]` / `[WARNING]` chatter | JSON on stdout: `kind`, `repoId`, `url`, `artifact`, `hint` (`network-timeout` adds `timeoutType`: `read` / `connect`) |
| `scripts/fingerprint_mvn_failure.mjs` | Steps 16 / 17 — repeat guard: compare a FAILED `mvn` log (`build-<N>.log` / `munit-<N>.log`) with the previous attempt's and report whether the same failure came back unchanged. Keeps its state in `fingerprints.jsonl` next to the logs; credential failures (the three auth kinds) and network timeouts (`network-timeout`) are skipped. Does not change the retry caps | JSON on stdout: `verdict` (`new` / `repeat` / `halt` / `none`), `occurrence`, `kind`, `signature`, `summary[]`, `hint`; writes `tmp/mvn-failures/fingerprints.jsonl` |
| `scripts/resolve_runtime.mjs` | Step 13 — ensure the **target** Mule Runtime distribution is present and report its `runtimePath`. Reuses an installed `mule-enterprise-standalone-<version>` under the Anypoint Code Builder runtime dir, else downloads it via `dx mule runtime download` — only if `dx mule runtime list` offers that version. MAY download (network) unless `--no-download`. Never sets a runtime path | `tmp/resolve-runtime-<version>.json` (contains `version`, `resolvedVersion`, `runtimePath`, `source`, `downloaded`, `available`, `errors[]`, ...) |
| `scripts/resolve_target_versions.mjs` | Step 4 — determine the recommended upgrade target (in-channel: highest minor, latest patch, latest non-EOL Java) from the current versions + live `dx mule runtime list`, and validate a user-requested target (`TARGET_MULE`/`TARGET_JAVA`) against the locked policy. Advisory — always exits 0; caller branches on fields | `tmp/target-versions.json` (contains `currentMule`, `currentJava`, `channel`, `options[]`, `requestedTarget` {`accepted`, `mule`, `java`, `reasonCode`, `reason`, `crossChannel`, `warning`, `belowRecommended`, `note`}, `requestedJavaOnly` {`java`, `supported`, `supportedJavas[]`, `recommendedMule`, `recommendedJava`, `note`}, `nothingToUpgrade`, `needsUserPrompt`, `warnings[]`, ...) |
| `scripts/java_boundary.mjs` | Step 8 — the deterministic gate: compares `java.from` / `java.to` in `tmp/upgrade-targets.json` and prints `verdict=skip` (Java unchanged or lower: run no other Step 8 command), `run` (target Java is higher) or `unknown` (treat as `run`). Always exits 0; the caller branches on `verdict` | `tmp/java-boundary.json` (`from`, `to`, `crosses`, `verdict`, `reason`) |
| `scripts/detect_munit.mjs` | Step 11 — does the app use MUnit? `true` when the app pom or any local ancestor pom mentions a `munit*` artifact or `munit.*` property, or `src/test/munit` holds a `.xml` suite. Prints `hasMunit=true\|false`; on `false`, Step 11 skips the MUnit version lookup (11a) and the MUnit release-notes read (11b); the MMP envelope check still runs. Always exits 0 | `tmp/munit-presence.json` (`hasMunit`, `pomSignals[]`, `suites`, `poms[]`) |
| `scripts/extract_connectors.mjs` | Step 5a — extract the connector dependencies (`<classifier>mule-plugin</classifier>`, non-test-scoped) from the app's `pom.xml` and its full local ancestor chain (parent, grandparent, …), resolving each version from the local POMs: inline, `${...}` (single, nested, or composite like `${major}.${minor}`), inherited `<dependencies>`, and version-less deps managed in any local `<dependencyManagement>` (this POM's own or an ancestor's; a managed `${...}` resolves against properties from the managing POM and every ancestor above it). Deterministic static parse; no CLI, no network. Advisory — always exits 0 | `tmp/connectors.json` (contains `connectors[]` {`nick`, `groupId`, `artifactId`, `version`, `versionResolved`, `resolvedFrom`, `versionManagedIn?`}, `excluded[]` (test-scoped), `customLibraries[]` (non-connector app jars — flagged for operator at Step 12, never auto-bumped), `needsUserPrompt`, `warnings[]`, ...) |
| `scripts/check_connector_java_compat.mjs` | Step 5b — for each connector from Step 5a, `exchange asset describe <groupId>/<assetId>/<version>` (exact lookup, with retries) (cached under `tmp/exchange-describe/` for Step 6; each run first clears that cache, so a re-run re-fetches live) and read its `is-java-*-supported` tags to report which Java versions the CURRENT in-use version supports. HARD-STOPS (exit 1, `stop: true`) when a connector cannot be verified: describe fails **and** an exact-GA `asset list` probe finds no matching asset (genuinely not on Exchange), or no `is-java-*` tags are present. When describe fails but the asset exists (only the pinned version was delisted), it sets `currentVersionDelisted: true` and does **not** block | `tmp/connector-java-compat.json` (contains `connectors[]` {`nick`, `groupId`, `artifactId`, `version`, `supportedJava[]`, `blocked`, `blockReason`}, `blocked[]`, `stop`, `warnings[]`, ...) |
| `scripts/resolve_target_connectors.mjs` | Step 6 — for each connector from Step 5, find the LATEST published version that supports BOTH the target Mule and target Java (from Step 4). One `exchange asset describe` per connector (served from the Step 5b cache in `tmp/exchange-describe/` when present, else a live call) returns every sibling version with its own `min-mule-version` / `is-java-*-supported` tags; filters locally to versions where `is-java-<targetJava>-supported == true` AND `min-mule-version <= targetMule`, then picks the highest by semver. If describing the current version fails (delisted), it re-anchors the describe on the newest GA sibling from `asset list` so `.versions[]` is still readable. HARD-STOPS (exit 1, `stop: true`) when a connector has no target-compatible version, or is genuinely absent from Exchange. Target comes from `TARGET_MULE`/`TARGET_JAVA` env or `tmp/target-versions.json` `options[0]` | `tmp/target-connectors.json` (contains `targetMule`, `targetJava`, `connectors[]` {`nick`, `groupId`, `artifactId`, `currentVersion`, `targetVersion`, `changed`, `candidateCount`, `minMuleVersion`, `supportedJava[]`, `blocked`, `blockReason`}, `blocked[]`, `stop`, `warnings[]`, ...) |
| `scripts/_pom_utils.mjs` | Shared library (Steps 1–6) — tolerant XML parser, `${...}` property resolution (single/nested/composite, cycle-guarded), local parent-POM location (with parent-identity verification), and managed-version lookup across the local ancestor chain. Used by the detection/validation/extraction scripts above. Not invoked directly | (imported) |
| `describe_connector.mjs` | Mode-A/B/C describe of a NEW connector version (summary, per-op, per-config-provider). Invocations (flags — not positional): Mode-A `<nick>-new`; Mode-B `<nick>-new --type operation --name <op>` (or `--type source --name <src>`); Mode-C `<nick>-new --type connection-provider --name <provider> --config-name <config>`. See Step 7 (7a Mode-A, 7b Mode-B/C). Step 7 calls it through `describe_missing.mjs`; call it directly only for a one-off describe (Step 16 class 6). | `tmp/connector-metadata/<nick>-new.json`, `<nick>-new-<op>.json`, `<nick>-new-<config>-<provider>.json` (in timing mode also appends its CLI duration to `upgrade-timing.jsonl`) |
| `enumerate_usage_xml.mjs` | **Preferred** usage enumerator — parses `src/main/mule/**/*.xml` with `fast-xml-parser`. Identical output to `enumerate_usage.mjs` but correct on messy input (ignores commented-out elements; binds `config-ref` to its owning element). Exits rc=3 if `fast-xml-parser` isn't importable → caller falls back to the grep script. See Step 7 "Usage enumeration". | `tmp/connector-usage/<nick>.json` |
| `enumerate_usage.mjs` | Zero-dependency (regex/grep) usage enumerator — the fallback for `enumerate_usage_xml.mjs`. Scans `src/main/mule/**/*.xml` for a connector's ops, configs, error types, namespace prefix used by the app. The OLD-side source of truth — replaces re-describing the old connector version. See Step 7b (usage enumeration + output shape). | `tmp/connector-usage/<nick>.json` |
| `apply_connector_pin.mjs` | Bumps one connector's version in `pom.xml` and rewrites its `xsi:schemaLocation` in every flow XML. Reads `tmp/connector-choices/<nick>-new.json` (GAV, required) and `tmp/connector-metadata/<nick>-new.json` (namespace metadata, **optional** — absent for pom-only connectors, in which case the XSD rewrite no-ops). Deterministic — never hand-edit `xsi:schemaLocation`. | mutates `pom.xml` + `src/main/mule/**/*.xml` |
| `detect_deployment_targets.mjs` | Step 11c — read-only. Finds every live `<muleVersion>` inside a `mule-maven-plugin` deployment block (`cloudHubDeployment`, `cloudhub2Deployment`, `runtimeFabricDeployment`, `armDeployment`, `standaloneDeployment`; commented-out blocks skipped; `${prop}` resolved against the pom's own properties) and classifies each against `.mule.to` / `.java.to`, format-aware: `aligned` (incl. `${app.runtime}`, a `${x}` chain that ends there, and a CloudHub 1.0 semantic tag such as `4.9-java17` on the target line + Java), `stale` (recognized format asking for an older runtime, another Java, or a format the element doesn't take — e.g. a CH1 semantic tag on `runtimeFabricDeployment`), `newer` (asks for a runtime newer than the target — reported, never prompted for), `unresolved` (`${prop}` not defined in this pom — parent POM or CI/`-D`; report only), `unknown` (unrecognized format — never edited). Only this `pom.xml` is scanned (a `<parent>` is flagged in `warnings[]`). Property lookup follows Maven precedence (top level, then the tag's own profile); a property defined in several places counts as stale if any definition is. Each non-aligned entry carries a `suggestion` (`value` when derivable, else a `template` such as `4.9.22:<build>-java17` + `hint`). Prints one line per tag, `note:` lines for `warnings[]` and `needsDecision=<n>`; exit 0, or 1 on missing inputs or when `tmp/deployment-targets.json` can't be written | `tmp/deployment-targets.json` (`target`, `targets[]` `{id, element, profile, line, current, property, resolved, chain, writeProperty, status, format, reason, suggestion}`, `needsDecision`, `warnings`) |
| `deployment_decisions.mjs` | Step 12.4 — `validate`: checks operator-typed deployment values against the Step 11c formats/target (warnings only); `record`: writes the operator's per-tag decisions to `.deploymentTargets[]` in `tmp/upgrade-targets.json`. Both read lines from **stdin** via a quoted heredoc, so typed text never meets shell/`jq` quoting. Exit 1 on bad input (unknown id, `set` without a value) and nothing is written | stdout JSON (`validate`) / `tmp/upgrade-targets.json` (`record`) |
| `apply_runtime_bump.mjs` | Ensures `<app.runtime>` (bumped, or inserted if absent); bumps `<javaVersion>`, `java.version`, `jdk.version` **only if present** (never inserted); **normalizes the maven-compiler-plugin level to the target Java in place** — a `maven.compiler.{source,target,release}` property or inline `<source>/<target>/<release>` is bumped where it lives (a lone inline `<target>`/`<source>` is completed by converting it to `<release>`; `release` never coexists with `source`/`target`), inserting `maven.compiler.release` only when the app has custom Java (`src/main/java`/`src/test/java`) with no level declared anywhere; bumps/inserts `<mule.maven.plugin.version>`; bumps every MUnit version site (the `<munit.version>` property, the `munit-maven-plugin` plugin block, and the `munit-runner`/`munit-tools` dependencies) in `pom.xml` — a version property declared only in a parent/grandparent is overridden by declaring it in the app's `pom.xml` (the shared ancestor is never written), and an effective literal in an ancestor is reported as a `warn` entry and left alone; sets MUnit's `<runtimeVersion>` in **every** `munit-maven-plugin` block (`pluginManagement` and each profile, not just the first): inserted as `${app.runtime}` if absent, filled if empty, a `${prop}` reference followed and its property bumped, and a literal pin never changed but reported as a `warn` entry unless it already equals the target. Each `<execution>`'s own `<configuration>` gets the same checks (except insertion), because it overrides the plugin level during `mvn test`; sets `minMuleVersion` to the **`x.y.0` feature line** (platform-correct — matches ACB/Studio, the Introspection Service needs the minor-line form) and ensures `javaSpecificationVersions` contains the target Java in `mule-artifact.json`. The `runtimeVersion` pin is what lets the feature-line floor be correct without regressing tests: MUnit's embedded runtime defaults to `minMuleVersion` otherwise, and an `x.y.0` floor would boot an older runtime that fails JAVA_25-annotated connectors with `EnumConstantNotPresentException`. Writes **only operator-supplied** deployment-target `<muleVersion>` values (`.deploymentTargets[]` with `decision: "set"`, collected at the Step 12.4 gate) into the matching `mule-maven-plugin` deployment block — or into its `${property}` when the tag is a reference — and re-classifies every deployment tag afterwards, emitting a `WARN` (or `INFO` for an explicit keep) for each one still not aligned; it never derives a deployment value itself. All values read from `tmp/upgrade-targets.json` (`.mule.to` / `.java.to` / `.muleMavenPlugin.to` / `.munit.to` / `.deploymentTargets`) — nothing hardcoded. `.muleMavenPlugin.to` and `.munit.to` are resolved live in Step 11a; if either is absent, the corresponding versions are left unchanged. Version rewrites only — does not run java (the build is pinned to the resolved target JDK via the inline `JAVA_HOME=... mvn` prefix in Step 16). | mutates `pom.xml` + `mule-artifact.json` |
| `promote_new_connector_pins.mjs` | Copies every `tmp/connector-choices/<nick>-new.json` → `tmp/connector-versions/<nick>.json` so Phase 2's pin script can consume them. Run once, before `apply_connector_pin.mjs`. | `tmp/connector-versions/<nick>.json` |
| `apply_parent_pom_fork.mjs` | Parent-owned **connector** versions — the WRITE-side counterpart to the read-side chain walk. Scope is **connectors only**: `app.runtime` / `mule.maven.plugin.version` / Java props are app-scoped and always child-written by `apply_runtime_bump.mjs` (never written into a shared ancestor). An ancestor is **shared** (other apps may use it via `<relativePath>`), so the operator picks the **mode** at the Step 12 gate (persisted as `.parentPom.mode` in `tmp/upgrade-targets.json`; `--mode=fork\|direct` overrides). **`direct` (recommended):** the owning ancestors are edited **in place** (snapshotted to `tmp/pom-backups/` first); their own `<version>` and the app's `<parent>` are not touched — other apps using them pick up the new versions on their next build. A connector whose version is a `${property}` defined in a POM **above** the one that owns the dependency is NOT edited on its own (it would change every app inheriting from that higher POM): the edit phase detects it before any write, writes nothing and exits **2** ("the caller decides") with `needsHigherEdit[]`; `--allow-higher-edit` (or `.parentPom.allowHigherEdit: true` in `tmp/upgrade-targets.json`, the flag wins) is the operator's consent — the higher POM is then snapshotted and edited too (still no `<version>`/`<parent>` change). `--dry-run` reports `needsHigherEdit[]` with exit 0. **`fork`:** the shared ancestors are never written — every POM from the app's immediate parent up to and including the topmost ancestor that owns a connector version (a `${property}` defined above the managing POM makes that definer an owner too) is copied to `parent-fork/<artifactId>/pom.xml` (only `pom.xml`; sibling files referenced via `${project.basedir}` etc. are NOT copied — a warning says so), `<modules>` is dropped, each copy's `<version>` becomes `<original>-fork` (a POM that inherits its version declares `<inherited>-fork`), the copies' and the app's `<parent>` (version + `<relativePath>`) are repointed along the new chain (the topmost copy keeps pointing at the original above it), and the connector versions are bumped in the **copies**, deepest-first, following `${property}` refs (fork-wide scope: an app-unused connector with no resolved target is a warning, never a hard stop). A `${...}` version that would have to be rewritten exits 1 with nothing written (manual decision). The sha256 of each original is recorded so Step 18 can prove it never changed. **Phases:** `--phase=edit` (Step 14, default) writes; `--phase=verify` (Step 18, after a green build) writes **nothing** and proves the originals are byte-identical (fork) / no ancestor `<version>` moved (direct) and that the app still resolves every connector to its target; `--phase=rollback` (Step 16/17 give-up) deletes `parent-fork/` and restores the app's `<parent>` block (fork; it first checks the app-POM backup exists — if `parent-fork/` exists but the backup is missing it exits 1 and deletes **nothing**) or restores the ancestors from `tmp/pom-backups/` (direct; it refuses, exit 1, a POM that changed since the skill edited it, rather than overwrite newer content); with no mode recorded and nothing to undo (no `parent-fork/`, no ancestor snapshots — e.g. an app with no parent POM) it is a no-op that exits 0, so the give-up can run it for any app; `--dry-run` (edit only; the mode is optional there) prints the plan without writing. **Preflight before any write:** exit 1 with every POM untouched on a `${...}` version, a path that would leave `<app>/parent-fork/`, a stray `parent-fork/`. A connector only counts as done when it re-resolves to its target from the app, so an edit that found nothing to change fails verify with the reason — never a silent success. Reads `tmp/connectors.json` (provenance), `tmp/target-connectors.json` (target versions), `tmp/upgrade-targets.json` (mode). Exit 1 on preflight failure, verify failure, a missing/invalid mode, or missing/bad inputs; exit 2 when direct mode needs consent to edit a POM above the owner (nothing written); a no-op (no ancestor owns a connector) exits 0. No Exchange publish — purely local edits. | fork mode writes `parent-fork/` and the app `pom.xml`'s `<parent>`; direct mode mutates the owning ancestor `pom.xml`(s); full result JSON `{phase, mode, allowHigherEdit, owners[] (`{pomPath, depth, artifactId, connectors[], willEdit}` — `willEdit` appears only in direct mode and the mode-neutral edit dry-run: `false` marks an owner that just declares a dependency whose version a POM above manages, which direct mode leaves unchanged), copies[], originals[], edits[], needsHigherEdit[] (`{connector, property, ownerPom, definedInPom}`, paths relative to the app), backedUp[], preflight{}, verify{}, warnings[]}` (a failing check carries a `message`, also printed to stderr) written to `tmp/parent-pom-<phase>[-dryrun].json` (the app `pom.xml` in fork mode / each ancestor in direct mode is snapshotted to `tmp/pom-backups/` pristine, create-if-absent, before its first write); stdout gets a short summary only (so a long chain never clips) |
| `describe_missing.mjs` | Step 7 runner. `--phase a <nick>…` re-runs Mode-A for the given used connectors every time (deleting its existing Mode-A and Mode-B/C files first, so stale ones are never reused); `--phase bc` runs every missing Mode-B / Mode-C describe from the usage files and Mode-A, several at a time, and re-plans after each pass (at most 3) because a rename found in a used provider's Mode-C widens that config to all its providers. Phase bc skips files that already parse as JSON (phase a never does), retries failures once serially, exits 1 if any call still fails or work remains after the last pass, 2 on a missing prerequisite. Runs at most `min(4, cores/2)` at once (at least 1; 4 if the core count is unreadable). Shares its expected-file list with the gate (`lib/metadata-coverage.mjs`). | the `tmp/connector-metadata/` files above; failed calls' output in `tmp/describe-logs/` |
| `verify_metadata_coverage.mjs` | Step 11.5 gate — verify a Mode-B JSON exists in `tmp/connector-metadata/` for every USED op / source in `tmp/connector-usage/*.json`, and a Mode-C JSON for each (config, provider) pair `lib/metadata-coverage.mjs` requires: the providers the app uses, widened to every provider of a config when a used provider's Mode-C `elementName` differs from the element the flows use (possible rename), and to every pair when the usage cannot be mapped to a Mode-A provider. Exits 1 with FAIL rows when any required per-op / per-provider describe is missing. Configs whose Mode-A `.connectionProviders[]` is empty (D7 fallback — some DB configs) emit INFO and do not fail; Phase C reads Mode-A `.configs[]` directly for those. Optional `--strict` also fails on WARN rows (renamed / removed ops that lack a `<nick>-op-renames.json` entry). | stdout FAIL/WARN/INFO rows |
| `verify_dependency_tree.mjs` | Cross-checks what the static POM walk discovered against what Maven actually resolves (`mvn dependency:tree`, scoped to the connector GAVs) — the authority on the *resolved value*, catching imported-BOM / transitive / stale-`~/.m2` sources the local walk can't see. Two gates, one engine: **Step 12.0 `--against=existing`** diffs current versions vs `tmp/connectors.json` (SOFT — annotate plan + raise at approval); **Step 14.5 `--against=target`** diffs the just-written pins vs `tmp/target-connectors.json` (HARD — stop before the build). `--expected=<path>` overrides the file. The caller positions it: existing BEFORE Step 14 writes, target AFTER. Exit **0** all match, **1** operational error (Maven missing / tree failed / expected file unreadable — always a stop), **2** mismatch(es) — caller decides soft vs hard. On a **1** with `authFailureSuspected: true`, the tree build failed on a 401/Unauthorized — that's an expired Anypoint CLI session, not an operational defect; ask the user for permission to re-authenticate the Anypoint CLI before retrying. On a **1** with `networkTimeoutSuspected: true`, the tree build timed out reaching a repository — a network timeout, not an operational defect; its warning names the repository, URL and artifact. Re-run the script once, unchanged. If `networkTimeoutSuspected` is `true` again, stop: show the user the warning, ask them to check network, VPN or proxy access to that repository, and resume at this gate afterwards. Do not re-run it a third time. | `tmp/dep-tree-verify-<mode>.json` (`matched[]`, `mismatches[]`, `missingFromTree[]`, `resolvedOnlyByTree[]`, `authFailureSuspected`, `networkTimeoutSuspected`) |
| `scripts/step_timer.mjs` | **Opt-in debug** — per-step wall-clock timing, used only when the user asked to run the skill with timing. `init` (Step 1), `mark <step>` (start of each step; Steps 16/17 are numbered per attempt by the script), `wait-start`/`wait-end` (around every question to the user, e.g. Step 3a, Step 12.4), `report` (Step 19 and every STOP/HALT). A step's time runs from its mark to the next mark; user wait is shown as its own row. Always exits 0 — timer warnings are ignored. See "Timing mode" in Workflow-Wide Discipline | `upgrade-timing.jsonl` (raw marks) and `upgrade-timing.md` (table) in the app directory, outside `tmp/` |

Shared helpers live in `lib/*.mjs` alongside `scripts/`: `anypoint.mjs` (CLI env scrubbing), `exchange-describe.mjs` (Exchange describe with retry + per-run cache), `java-boundary.mjs` (Step 8 gate), `munit-presence.mjs` (Step 11 MUnit detection), `maven-version.mjs` (Step 1 Maven version gate), `munit-version.mjs` (Step 3c MUnit version sites; imports `scripts/_pom_utils.mjs`), `munit-swap.mjs` (the one MUnit write used by `set_munit_version.mjs` and `apply_runtime_bump.mjs`: edits the child pom and declares the overriding property for ancestor-defined versions), `fsx.mjs` (I/O), `platform.mjs` (Java version parsing), `step-timing.mjs` (opt-in timing log + report), `pom-edit.mjs` (pom.xml + mule-artifact.json + XSD rewrites, and the Step 11c/14 deployment-target muleVersion detect/write), `xml-flow.mjs` (flow XML grep primitives). Steps 1–6's detection/validation/extraction scripts share `scripts/_pom_utils.mjs` (tolerant XML + `${...}` + parent-POM location + managed-version lookup); Steps 7–20's edit scripts use `lib/pom-edit.mjs` — the two POM helpers are independent (the exceptions: `lib/munit-presence.mjs` and `lib/munit-version.mjs` import `scripts/_pom_utils.mjs` for the ancestor walk).

Invoke scripts by the absolute path you were given in the "skill is now active" message (it is the directory containing this `SKILL.md`). Do **not** construct relative paths like `../scripts/...` — Cline's working directory shifts across turns and relative paths have produced "No such file or directory" errors in real runs. The inline step examples below write `scripts/...` as shorthand; substitute `<skill-dir>/scripts/...` when you actually execute them.

**Why scripts instead of inline bash:** Persisting to a file on disk makes data available across responses. Shell variables die when the `Bash` tool call returns, but files persist and can be read by later steps.

---

## Workflow shape (two phases)

This workflow has two phases separated by a hard user-approval gate.

- **Phase 1: Plan (Steps 1–12).** Validate prerequisites, get current versions, build baseline, determine target versions, extract connectors and check their current Java compatibility, resolve target-compatible connector versions, analyze plugin/DataWeave/MUnit compatibility, present upgrade plan, wait for user approval. Phase 1 writes **nothing** to project files — all artifacts live under workspace-relative `tmp/` directory. No modifications to `mule-artifact.json`, `pom.xml`, or flows until approval.
- **Phase 2: Execute (Steps 13–20).** Download runtime/Java, update versions, update application code (flows/configs/DW/custom Java), run build loop, run MUnit loop, cleanup workspace, declare completion. Phase 2 is the only phase that modifies project files.

Phase 2 MUST NOT start until Step 12's approval gate has been passed explicitly. Skipping the plan or modifying files before approval defeats the purpose of the two-phase structure.

---

## Workflow-Wide Discipline (read before Phase 1)

- **Build → cleanup → completion separation.** Separate responses, in order, each with a single tool call: `mvn clean package`, then `rm -r tmp/`, then `rm -rf` the ephemeral `node_modules` (Step 19), then the completion signal. Do not bundle them — never chain the two `rm`s into one line. Wait for each result before moving on.
- **One mvn invocation per response.** When re-running a build after a fix, emit only the `mvn` command in that response. Do not bundle it with further edits, follow-up shell commands, or the completion signal.
- **"Completion" means the build already passed.** You may only declare completion after a response that ran `mvn clean package` came back with `BUILD SUCCESS` and `mvn test` came back with all tests passing.
- **Use the bundled scripts — do not reimplement them.** When a step ships a script (see "Bundled scripts"), run *that script* and read its JSON output. Do **not** hand-roll its logic with raw `anypoint-cli-v4 exchange asset list`/`describe` + `jq`, and do not "verify" or "double-check" its result by querying Exchange yourself. The scripts are the source of truth; they use exact `asset describe` lookups (and use `asset list` only as an internal exact-GA existence probe when a version is delisted), whereas ad-hoc `asset list` for version-picking is fuzzy and paginated (it silently misses versions and returns sibling assets), which produces wrong answers. If a script seems wrong, say so and stop — don't route around it. In particular, Step 6 connector target versions come **only** from `resolve_target_connectors.mjs`.
- **Version resolution from scripts/CLI only.** All versions come from the bundled scripts (or, where a step has no script, the CLI command that step names), never hardcoded. Never paste versions from memory or documentation.
- **One step at a time.** Do the current step's work and stop. Do not jump ahead to gather data for later steps (e.g. plugin versions, flow/DataWeave review) while still on Step 6 — each step has its own script and instructions.
- **Java 17+ REQUIRED for every `describe_connector.mjs` call.** Under Java 8 or 11 the Anypoint CLI's `dx mule describe-connector` still exits 0 but returns a DEGRADED response — `configs[]` collapse to `{name, connectionProviders: []}` with no `parameters` / `attributes`, silently hiding required-attribute breaking changes. The skill's Phase-C diff then signs off on a config that is actually broken, and `mvn` fails at `process-classes` with an XSD-validation error (`cvc-complex-type.4: Attribute 'X' must appear on element '<prefix>:<config>'`). Before invoking `describe_connector.mjs` (Mode-A/B/C) in Step 7 — or the lazy single-connector re-describe in Step 16 class 6 — export a Java 17+ `JAVA_HOME` (see Step 13). The script itself refuses to run under < Java 17 and exits with a fix-it message, so a stale `JAVA_HOME` is caught immediately, not seven steps later at packaging.
- **Timing mode (opt-in debug — off unless the user asks).** Only when the user asks to run the skill with timing (e.g. "run with timing"); otherwise ignore every `step_timer.mjs` line in this document and make no timer calls. When on: Step 1 runs `step_timer.mjs init`; at each step or sub-step that carries a "timing mode" line, run that `mark` as the first action; around every `AskUserQuestion` or other wait for user input (e.g. Step 3a's version check, Step 12.4's approval) run `wait-start` right before asking and `wait-end` right after the answer; run `report` at every STOP, HALT or cancel and at Step 19. A timer call may share a response with the step's first tool call, **except** a response that runs `mvn` or `rm` (the separation rules above stand) — put the mark in the previous response or its own. Timing is on only if the user asked for it in this conversation; an existing `upgrade-timing.jsonl` may be left over from an earlier run, so it is not proof. The timer always exits 0: never stop, retry or comment on a timer warning. Mark each step when you start its work — never several marks in one command (batched marks cannot be timed separately). Do not mark steps you skip — the report infers them. The files are written to the app directory, outside `tmp/` — they are the one exception to Phase 1's "writes nothing to project files" rule.
- **`not_in_use` skip — the ONLY pre-Mode-B/C skip.** If Step 7's `enumerate_usage.mjs` prints a `not_in_use` JSON on stdout, the connector is declared in `pom.xml` but has zero flow usage. Reduce the plan for that connector to "bump the pom version only — no flow edits, no per-op describe." Skip Mode-B and Mode-C, but keep the connector in the plan under a `pom-only` section so Phase 2 still runs `apply_connector_pin.mjs`. Do NOT invent any other "stable connector" short-circuit — for every connector with real usage, run Mode-B / Mode-C unconditionally and let Step 12's plan synthesis surface "no rewrites" naturally by finding zero per-symbol diffs against the Mode-B / Mode-C JSONs.

---

# Phase 1: Plan

## Step 1: Validate Prerequisites

> Timing mode applies only if the user asked to run the skill with timing. If so, first run `node <skill-dir>/scripts/step_timer.mjs init`, then `node <skill-dir>/scripts/step_timer.mjs mark 1`.

Run the prerequisite validation script. It only validates — it writes nothing to the project and never prompts:

```bash
node scripts/validate_prerequisites.mjs .
```

It writes the validation findings to `tmp/upgrade-prereqs.json` (read fields with `jq`, e.g. `jq -r '.parentFound' tmp/upgrade-prereqs.json`). **If the script exits non-zero (i.e. `errors[]` is non-empty), STOP and act on the errors before progressing.** The most common ones:

- **Not in an app directory** (`pom.xml` / `mule-artifact.json` missing) → tell the user to run from the Mule application root.
- **An ancestor POM declared but not found locally** → the check walks the **full** `<relativePath>` chain (parent → grandparent → …) and lists each found POM in `ancestorChain[]`, because the whole chain is required for version detection (Step 2/5) and Phase 2 edits (a connector version can live in the grandparent; Steps 14/18 edit and fork every owning ancestor). A missing hop at **any** depth is a hard error here (`parentFound: false` for a missing immediate parent; a deeper miss still populates `errors[]`) — do not let it slip to Step 5. Ask the user to make the missing POM available at a local relative path (resolvable from the declaring POM's `<parent><relativePath>`, or the default `../pom.xml`) and re-run. **Do not attempt to download it.**
- **Toolchain missing** (`cliPresent` / `dxPluginPresent` false) → point the user at the install commands in Prerequisites.
- **DX plugin too old** (`dxPluginPresent: true` but `dxPluginInRange: false`) → the installed `@salesforce/anypoint-cli-dx-mule-plugin` (`dxPluginVersion`) is below **1.3.2**, so describe-connector (Step 7) will silently fail on some connectors and on runtimes released from 2026-10-07 — and, if also below **1.3.0**, `dx mule jdk download` (Steps 3b/13) is unavailable too. The error names the fix: `anypoint-cli-v4 plugins:install @salesforce/anypoint-cli-dx-mule-plugin`. **This installs into the CLI's plugin directory outside the project directory — ask the user for confirmation before running it; do not run it unprompted.** If they agree, run it, then verify per the re-check steps in Prerequisites above (`anypoint-cli-v4 plugins` must show the new version before you proceed — a stale PATH entry can mask a no-op install). If they decline, stop here and let them upgrade manually. Either way, re-run `validate_prerequisites.mjs` to confirm before moving to Step 2.
- **No usable Anypoint CLI session** (`anypointSession: null` or `"acb"`) → `anypoint-cli-v4 conf` has no client_id/client_secret, token, or username/password (`anypointSession` is `client`, `token` or `password` when it does — `conf username` + `conf password` count, since the CLI authenticates lazily on its first command). With `null` there is no Anypoint Code Builder `acb_settings.xml` either; with `"acb"` the user is signed in through ACB only, and the CLI does not share that sign-in. Either way the CLI steps (runtime list, Exchange lookups, describe-connector) would fail later with opaque errors. **Stop.** Tell the user to authenticate the Anypoint CLI (set `conf username`/`conf password`, or a Connected App, as in Prerequisites; they may need to do it themselves), then re-run this step. Do not authenticate on their behalf without asking.
- **Duplicate server ids** (`duplicateServerIds` non-empty, surfaced in `warnings[]`) → `~/.m2/settings.xml` repeats a `<server><id>`. Not a stop: show the ids to the user and recommend removing the duplicates, because a stale entry can shadow the right credential and fail without an explicit 401. Never edit their `settings.xml` yourself.
- **Maven not on the 3.9.x or 3.10.x line** (`mavenInRange: false`) → MMP 4.x and MUnit require Maven **3.9.x or 3.10.x**, and the baseline build (Step 3c) runs on a 4.x MMP. Tell the user to switch to an Apache Maven 3.9.x or 3.10.x distribution (put its `bin/` first on `PATH` for this session) and re-run. **Do not download or auto-install Maven, and do not suggest a bare package-manager `install maven`** — those pull whatever is latest (often 4.x, or an old 3.6.x), which fails this very check. Maven is a standard developer toolchain, treated as a pre-req like the CLI/DX plugin.

Then act on `mulesoftReleasesRepo` from the same file. `~/.m2/settings.xml` must define the MuleSoft releases repository (`https://repository.mulesoft.org/releases/`): without it Step 7's `describe-connector` cannot resolve a connector's parent POMs (they live only there) and exits 1 with **no output**, indistinguishable from any other failure. If `jq -r .mulesoftReleasesRepo.needsAdd tmp/upgrade-prereqs.json` is `false` (declared in an active profile, or a catch-all `<mirror>` routes everything through the user's proxy), continue. If it is `true`, ask **once** via `AskUserQuestion` (header `Maven settings`): "Add the MuleSoft releases repository (`https://repository.mulesoft.org/releases/`) to `~/.m2/settings.xml`? A backup is written next to it first." Options: **Add it (Recommended)** / **Skip**. On *Add it*, run `node scripts/ensure_mulesoft_releases_repo.mjs --apply` — it backs the file up as `settings.xml.bak-<timestamp>`, adds a dedicated profile, activates it through `<activeProfiles>`, and creates `~/.m2/repository` if missing. On *Skip*, continue; `describe_connector.mjs` prints the likely cause and fix if it later fails with no output. Never edit `settings.xml` any other way. (Interim check — drop it once the DX plugin adds this repository itself.)

Only proceed to Step 2 once the script exits zero.

Do **not** gate on JAVA_HOME pointing at Java 17 here. Step 3 builds the app on its **current** Java (usually 8 or 11); Step 13 is the Java-17 gate.

---

## Step 2: Get Current Versions

> If timing mode is on, first run: `node <skill-dir>/scripts/step_timer.mjs mark 2`

### 2a. Current Mule Runtime version

Run the detection script (do not parse the POM inline — the script reads the `app.runtime` property from the child, then parent `pom.xml`, resolving `${...}`):

```bash
node scripts/detect_current_mule_version.mjs .
```

It writes the result to `tmp/current-mule-version.json`. Read fields from the file with `jq` (e.g. `jq -r '.version' tmp/current-mule-version.json`) and branch on it:

- **`belowFloor: true`** → the detected `version` is below the minimum supported Mule Runtime (`minSupportedVersion`, currently 4.3). This app is **out of scope** — there is no valid version to prompt for. **Stop** and tell the user to upgrade the app to at least that version before running this skill (see `warnings`).
- **`version` set, `needsUserPrompt: false`** → use `version` as the current Mule Runtime version. Continue.
- **`needsUserPrompt: true`** → the script could not settle on a trustworthy version. Inspect `warnings`:
  - parent declared but not found locally → ask the user to make the parent POM available locally, then re-run this step. **Do not attempt to download it.**
  - otherwise (nothing resolvable) → ask the user for the current Mule Runtime version via `AskUserQuestion` (header `Current Mule version`, question *"I couldn't detect your app's current Mule Runtime version. Which version does it run on today?"*). Offer the common current-runtime lines as options (e.g. **4.3.0**, **4.4.0**, **4.6.x**) so the user selects rather than free-types; they can always supply another via the "Other" choice. If they cannot provide it, **stop**.

  Then **persist the answer** by re-running the script with `--user-version` so downstream steps read a real value (not `null`) from the file — the answer lives only in this conversation until you write it back:

  ```bash
  node scripts/detect_current_mule_version.mjs . --user-version <v>
  ```

  This rewrites `tmp/current-mule-version.json` with `version: <v>`, `source: "user-supplied"`, and sets `belowFloor: true` if `<v>` is below the floor (4.3) — treat that as the stop below.

**Floor also applies to a user-supplied version.** The `--user-version` re-run applies the floor for you (`belowFloor: true`) — if it flags below-floor, the app is out of scope: **stop** and tell the user to move the app to at least Mule 4.3 first.

Detection source (implemented by the script): the `app.runtime` property — checked in the child `pom.xml`, then the parent `pom.xml` — resolving `${...}` against the merged child+parent properties. This is the only source used for the MRT version. An unresolvable reference falls through to the prompt rather than being accepted literally.

### 2b. Current Java version

Run the detection script (do not read `mule-artifact.json` inline — the script reads `javaSpecificationVersions`):

```bash
node scripts/detect_current_java_version.mjs .
```

It writes the result to `tmp/current-java-version.json`. Read fields from the file with `jq` (e.g. `jq -r '.version' tmp/current-java-version.json`) and branch on it:

- **`belowFloor: true`** → the detected `version` is below the minimum supported Java (`minSupportedVersion`, currently 8). This app is **out of scope** — **stop** and tell the user to upgrade the app to at least Java 8 before running this skill (see `warnings`).
- **`version` set, `needsUserPrompt: false`** → use `version` as the current Java version. Continue.
- **`needsUserPrompt: true`** → inspect `warnings` / `supportedVersions`, and ask via `AskUserQuestion` (header `Current Java version`) — never free-text:
  - `supportedVersions` has multiple entries → `mule-artifact.json` declares support for several Java versions; ask *"Your app declares support for multiple Java versions. Which one does it currently run on?"* with **one option per entry in `supportedVersions`** (e.g. **8**, **17**).
  - otherwise (`javaSpecificationVersions` absent/empty, or no `mule-artifact.json`) → ask *"I couldn't detect your app's current Java version. Which one does it run on today?"* Derive the options from the current runtime's `compatibleJDKs` in `anypoint-cli-v4 dx mule runtime list --output json` (Mule version from Step 2a) — never a hardcoded set. The one runtime not in the list is the EOL floor **4.3.x** → offer Java **8**/**11**. If the user cannot provide it, **stop**.

  Then **persist the answer** by re-running the script with `--user-version` so downstream steps read a real value (not `null`) from the file — the answer lives only in this conversation until you write it back:

  ```bash
  node scripts/detect_current_java_version.mjs . --user-version <n>
  ```

  This rewrites `tmp/current-java-version.json` with `version: <n>`, `source: "user-supplied"`, and sets `belowFloor: true` if `<n>` is below the floor (8) — treat that as the stop below.

**Floor also applies to a user-supplied version.** The `--user-version` re-run applies the floor for you (`belowFloor: true`) — if it flags below-floor, the app is out of scope: **stop** and tell the user to move the app to at least Java 8 first.

Detection source (implemented by the script): `mule-artifact.json` `javaSpecificationVersions` — one entry → use it; multiple → prompt which one; absent/empty (or no `mule-artifact.json`) → prompt the user. This is the only source used for the Java version; `pom.xml` compiler settings are not used as a fallback (they are the compile target, not the deployed runtime Java). Values are normalized (`1.8` → `8`).

---

## Step 3: Build Baseline

> If timing mode is on, first run: `node <skill-dir>/scripts/step_timer.mjs mark 3`

Establish that the app builds **on its current versions** before changing anything. A green baseline is the reference point every later step is measured against — if the app doesn't build now, upgrade findings are meaningless.

### 3a. Confirm current versions (detected values only)

Read `tmp/current-mule-version.json` and `tmp/current-java-version.json` from Step 2. For each value that was **auto-detected** (`needsUserPrompt: false`), confirm it with the user before building — **never as a free-text yes/no.** Use `AskUserQuestion` so the user picks from concrete options rather than typing a reply:

> **AskUserQuestion** — header `Current versions`, question *"I detected your app's current versions as Mule Runtime **{muleVersion}** and Java **{javaVersion}**. Is that correct so I can build the baseline?"*
> Options (include only those that apply — see the conditional rules below):
> - **Yes, both correct** — proceed to the baseline build with the detected values.
> - **Correct the Mule version** — the detected runtime is wrong; I'll ask which version to use.
> - **Correct the Java version** — the detected Java is wrong; I'll ask which version to use.
> - **Correct both** — both detected values are wrong; I'll ask for the Mule version, then the Java version.
>
> Which options to present, by how many values were auto-detected in Step 2:
> - **Both auto-detected** → offer all four: *Yes, both correct* / *Correct the Mule version* / *Correct the Java version* / *Correct both*.
> - **Only one auto-detected** (the other was user-supplied in Step 2, so it is already confirmed — do not re-ask it) → phrase the question about the single detected value and offer just two options: *Yes, correct* and *Correct the {detected} version*. Omit the other "Correct …" options and *Correct both*.
> - **Both user-supplied** → skip 3a entirely.
>
> When the user picks any "Correct …" option (including *Correct both* — handle each value in turn), ask for the specific version — itself via `AskUserQuestion` when the candidate set is known (e.g. offer the Java majors from `supportedVersions`) — then apply each correction via the matching `--user-version` re-run below.

- Confirm **only** detected values. A value the user already supplied in Step 2 (via a prompt) is already confirmed — **do not re-ask it.** If both came from the user, skip 3a entirely.
- If the user corrects a value, use the corrected value from here on, and persist it the same way as Step 2 so Step 4 reads the corrected value (each re-run re-applies the floor, flagging `belowFloor` if below it):
  - corrected **Mule** → `node scripts/detect_current_mule_version.mjs . --user-version <v>`
  - corrected **Java** → `node scripts/detect_current_java_version.mjs . --user-version <n>`

The **confirmed current Java major** that comes out of this step — the `version` field from `tmp/current-java-version.json` (when 2b auto-detected), or the value the user supplied/corrected — is `<current-java-major>` below. Use that same value in both 3b and 3c; do not fall back to the raw detected value if it was corrected here.

### 3b. Ensure the current Java JDK is available

> If timing mode is on, first run: `node <skill-dir>/scripts/step_timer.mjs mark 3b`

The baseline must build on the app's **current** Java, which may differ from whatever `$JAVA_HOME` currently points at. Run the helper with the **confirmed current Java major** from Step 3a (`<current-java-major>`):

```bash
node scripts/resolve_jdk.mjs <current-java-major> .
```

It writes `tmp/resolve-jdk-<major>.json`. Read it and branch:

- **`available: true`** → use `javaHome` for the build. It may have come from an already-installed JDK under the Anypoint Code Builder java dir, or a fresh download (`source` / `downloaded` say which).
- **`errors[]` non-empty (exit 1)** → STOP and surface the errors. Common cause: no JDK of that major installed and no build string resolvable (CLI/DX plugin missing or not authenticated).

This is the same helper Phase 2 uses for the target Java — run it once per Java version needed.

### 3c. Build

> If timing mode is on, first run: `node <skill-dir>/scripts/step_timer.mjs mark 3c`

**First, make the baseline buildable on a modern Maven.** The baseline builds on the app's **current** `mule-maven-plugin` (MMP) — whatever version the app declares (detected below, not assumed). MMP 3.x was built against Maven 3.8's Eclipse Aether; Maven 3.9 replaced it with Maven Resolver, so a 3.x plugin crashes on Maven 3.9.x with a cryptic `NoClassDefFoundError: org/eclipse/aether/connector/basic/BasicRepositoryConnectorFactory` at packaging time. The toolchain requires **Maven 3.9.x or 3.10.x** (already gated in Step 1 — MMP 4.x and MUnit need it); we do **not** ask users to downgrade to EOL Maven 3.8. Instead, if the current MMP can't run on Maven 3.9+, bump it to the latest 4.x **for the baseline build only**.

**MUnit has the same problem on its 2.x line.** The baseline also runs the app's MUnit tests (`mvn clean package` includes the `munit-maven-plugin` `test` goal), on the app's **current** MUnit. MUnit 2.x (2.3.18 is the last 2.x) crashes in that goal on Maven 3.9.x with `NullPointerException: modelCacheFactory cannot be null`, then `artifact descriptor reader cannot be null`, ending in `Failed to execute goal com.mulesoft.munit.tools:munit-maven-plugin:2.x:test … Fail to create application structure: NullPointerException`. It is a toolchain incompatibility, not a defect in the app and not an expired session; MUnit 3.x runs fine on Maven 3.9.x. So when the app is on MUnit 2.x, the baseline runs its tests on the latest MUnit 3.x **for the baseline build only**, and only if that cannot be done does it fall back to a packaging-only baseline (`-DskipTests`) after the user agrees (see **Packaging-only baseline** below).

**Shell variables do not survive between `Bash` calls** (see "Why scripts instead of inline bash"), so each block below is **one `Bash` call, run in the order given**, and reads whatever it needs from `tmp/` files (`"$(cat tmp/latest-munit.txt)"`) — never from a variable set in an earlier call. The call that runs `mvn` creates its own settings copy and removes it before it ends.

**Start clean** — first attempt only (a retry skips it). An aborted earlier run may have left a decision, a cache or a pom backup behind. Once it is clean, record a checksum of the untouched pom (`tmp/pom.pristine.cksum`) — call 3 checks the revert against it:

```bash
rm -f tmp/baseline-build.json tmp/baseline-build.log tmp/latest-mmp.txt tmp/latest-munit.txt tmp/pom.pristine.cksum
if [ -f tmp/pom.baseline.bak ] && ! cmp -s pom.xml tmp/pom.baseline.bak; then echo "LEFTOVER BACKUP DIFFERS FROM pom.xml"; else rm -f tmp/pom.baseline.bak; cksum < pom.xml > tmp/pom.pristine.cksum; fi
```

If it prints `LEFTOVER BACKUP DIFFERS FROM pom.xml`, an earlier baseline died between its pom edit and the revert, so `pom.xml` may still hold throwaway edits (no checksum was recorded). STOP: show the user `diff pom.xml tmp/pom.baseline.bak` and let them decide (restore the backup, or delete it). Do not go on — a new backup of that pom would make the edits permanent.

**Determine what the baseline needs — MMP and MUnit:**

```bash
node scripts/detect_current_mmp_version.mjs .
node scripts/detect_current_munit_version.mjs .
```

Read `tmp/current-mmp.json`. If `needsPluginBump: false` (current MMP is already **4.x**) → no MMP change. If `needsPluginBump: true` (current MMP is **3.x** and would crash on Maven 3.9+) → establish the baseline on the latest 4.x MMP.

Read `tmp/current-munit.json` (`munitPresent`, `munitVersion`, `munitMajor`, `needsMunitBump`, `swappable`, `sites[]`, `notes[]`, `warnings[]`). Per artifact, only the **effective** site (`sites[].effective` — the declaration Maven actually uses) counts; a shadowed ancestor declaration does not block anything. Branch:

- `needsMunitBump: true` (current MUnit is **2.x**) and `swappable: true` → run the baseline tests on the latest 3.x MUnit (swap below).
- `needsMunitBump: true` and `swappable: false` → an effective site is one the skill must not rewrite (a literal version in a shared parent POM, or a composite `${a}.${b}` version; `sites[].reason` says which) → go straight to **Packaging-only baseline**, with that reason.
- `needsMunitBump: false` and `munitVersion` set (MUnit is already **3.x or later**) → no MUnit change.
- `munitPresent: false` (no MUnit in the app) → no MUnit change.
- `munitPresent: true` and `munitVersion: null` (**MUnit is present but its version cannot be resolved from the local poms** — the plugin version is managed by a remote parent or BOM, see `warnings[]`) → no MUnit change, and **build as-is**: the skill cannot tell whether it is 2.x. Do not offer the packaging-only baseline up front — that would drop the tests of an app whose managed MUnit is already 3.x. If it is 2.x the build crashes, and the `munit-maven-incompat` branch below catches it.

**Resolve the latest MMP live from Maven metadata** (only when `needsPluginBump: true`; `<release>` element — authoritative "latest published"; never hardcode a version). Cache it to `tmp/latest-mmp.txt` so Step 11a reuses this value instead of re-fetching the same metadata, and so the later calls read it from there:

```bash
MMP=$(curl -s "https://repository.mulesoft.org/nexus/content/repositories/releases/org/mule/tools/maven/mule-maven-plugin/maven-metadata.xml" \
  | grep -oE '<release>[^<]+</release>' | sed -E 's/<\/?release>//g')
echo "$MMP" > tmp/latest-mmp.txt
echo "latest MMP: $MMP"   # this is <latest-4.x> below
```

**Resolve the latest MUnit live** (only when `needsMunitBump: true` and `swappable: true`), the same way, cached to `tmp/latest-munit.txt` for the swap and for Step 11a. Anything that is not 3.x or later (offline, empty or odd metadata) leaves no file, and then there is nothing to swap in: go to **Packaging-only baseline** with the reason *"no MUnit 3.x release could be resolved"*:

```bash
MUNIT=$(curl -s "https://repository.mulesoft.org/nexus/content/repositories/releases/com/mulesoft/munit/tools/munit-maven-plugin/maven-metadata.xml" \
  | grep -oE '<release>[^<]+</release>' | sed -E 's/<\/?release>//g')
if [ "${MUNIT%%.*}" -ge 3 ] 2>/dev/null; then echo "$MUNIT" > tmp/latest-munit.txt; else rm -f tmp/latest-munit.txt; fi
echo "latest MUnit: ${MUNIT:-<none resolved>}"   # this is <latest-3.x> below
```

**What the baseline build does.** Up to three adjustments apply, independently:

- **MMP bump, Case A — version is a property** (e.g. `<version>${mule.maven.plugin.version}</version>`): override on the command line with `-Dmule.maven.plugin.version="$(cat tmp/latest-mmp.txt)"`, **no file change**.
- **MMP bump, Case B — version is a literal** (e.g. `<version>3.5.4</version>`): a `-D` flag cannot override a hardcoded plugin version, so the pom must be edited. **Do not hand-edit with `Edit`/`sed`** — tab-indented poms and multiple `mule-maven-plugin` blocks (build/plugins + pluginManagement) make that error-prone. Use the deterministic writer `scripts/set_plugin_version.mjs`, which rewrites only the `<version>` inside the matched plugin block(s), whitespace-agnostic. It edits the app's own `pom.xml` only; a literal MMP version declared only in a parent POM is not found (exit 1). Log clearly: *"current MMP <old> can't run on Maven 3.9+; building baseline on <latest MMP> (not persisted — reverted after build)."*
- **MUnit swap** (`needsMunitBump: true`, `swappable: true`, `tmp/latest-munit.txt` resolved, and the user has not chosen the packaging-only baseline): `scripts/set_munit_version.mjs` rewrites every MUnit version site (the `<munit.version>` property, the `munit-maven-plugin` plugin block, the `munit-runner` / `munit-tools` dependencies) in the app's `pom.xml`. A `${property}` that is defined only in a parent POM is overridden by declaring the property in the app's `pom.xml` (Maven's nearest definition wins) — a shared parent POM is never written. It prints JSON (`edits[]`, with a `reason` on every error) and exits 1 when it refuses the swap (an unswappable site, a target below 3.x, a missing pom or a write error), in which case it writes nothing; an app already at the target, or with no MUnit, is a no-op that exits 0. Log clearly: *"current MUnit <old> can't run on Maven 3.9.x; running baseline tests on <latest MUnit> (not persisted — reverted after build)."*

The pom edits (Case B and the MUnit swap) share **one** backup and **one** revert. The real bumps happen in Phase 2 after approval. With no pom edit (Case A only, or nothing to adjust) there is no backup and no revert: skip calls 1 and 3.

**One baseline attempt is three calls** — the same three on a retry, in the same mode:

1. **Edit the pom** — only when MMP Case B or the MUnit swap applies. Keep only the line(s) that apply. The backup is taken only when none exists yet, so a repeated attempt can never back up an already-swapped pom; a failing edit puts the pom back itself, so the failure can only be followed by a pom that is pristine:

   ```bash
   [ -f tmp/pom.baseline.bak ] || cp pom.xml tmp/pom.baseline.bak
   node scripts/set_plugin_version.mjs mule-maven-plugin "$(cat tmp/latest-mmp.txt)" . --group-id org.mule.tools.maven || { cp tmp/pom.baseline.bak pom.xml; exit 1; }
   node scripts/set_munit_version.mjs "$(cat tmp/latest-munit.txt)" . || { cp tmp/pom.baseline.bak pom.xml; exit 1; }
   ```

   Exit 1 from the MUnit line (read its `reason` from the JSON) → **do not build**; go to **Packaging-only baseline** with that reason. Exit 1 from the MMP line → STOP and show its output (the baseline cannot run on the current MMP and the skill cannot bump it).

2. **Build** — refresh the Exchange session credential Maven will authenticate with, build, and remove the temp credential file, **in this one call**. `~/.m2/settings.xml`'s `anypoint-exchange-v2`/`anypoint-exchange-v3` entries go stale independently of the DX plugin's own auth (that's a *different* Maven invocation, inside the `describe-connector` subprocess — see `lib/anypoint.mjs`); this `mvn` is the skill's own process and needs its own refresh:

   ```bash
   MVN_SETTINGS=$(node scripts/write_maven_settings.mjs | jq -r '.path // empty')
   JAVA_HOME=$(jq -r .javaHome tmp/resolve-jdk-<major>.json) mvn ${MVN_SETTINGS:+-s} ${MVN_SETTINGS:+"$MVN_SETTINGS"} -Daether.connector.requestTimeout=120000 -Daether.connector.connectTimeout=30000 -Daether.transport.http.requestTimeout=120000 -Daether.transport.http.connectTimeout=30000 clean package 2>&1 | tee tmp/baseline-build.log
   node scripts/cleanup_maven_settings.mjs "$MVN_SETTINGS"
   ```

   Pick the `mvn` line by two things only: whether MMP is bumped via **Case A**, and whether this is a **packaging-only** baseline. MMP Case B and the MUnit swap are pom edits made in call 1, so they never change the `mvn` line — e.g. MMP Case A plus the MUnit swap uses the "MMP Case A" line. The line above covers no MMP bump and MMP Case B; for MMP Case A, packaging-only, or both, replace it with the matching line below. Replace `<major>` with the current Java major from Step 3b (e.g. `tmp/resolve-jdk-8.json`) — left in, the shell reads `<` and `>` as redirections. Otherwise use the text as written, with no bracketed placeholders (zsh fails on them with "no matches found"):

   ```bash
   # MMP Case A
   JAVA_HOME=$(jq -r .javaHome tmp/resolve-jdk-<major>.json) mvn ${MVN_SETTINGS:+-s} ${MVN_SETTINGS:+"$MVN_SETTINGS"} -Daether.connector.requestTimeout=120000 -Daether.connector.connectTimeout=30000 -Daether.transport.http.requestTimeout=120000 -Daether.transport.http.connectTimeout=30000 clean package -Dmule.maven.plugin.version="$(cat tmp/latest-mmp.txt)" 2>&1 | tee tmp/baseline-build.log
   # packaging-only
   JAVA_HOME=$(jq -r .javaHome tmp/resolve-jdk-<major>.json) mvn ${MVN_SETTINGS:+-s} ${MVN_SETTINGS:+"$MVN_SETTINGS"} -Daether.connector.requestTimeout=120000 -Daether.connector.connectTimeout=30000 -Daether.transport.http.requestTimeout=120000 -Daether.transport.http.connectTimeout=30000 clean package -DskipTests 2>&1 | tee tmp/baseline-build.log
   # MMP Case A + packaging-only
   JAVA_HOME=$(jq -r .javaHome tmp/resolve-jdk-<major>.json) mvn ${MVN_SETTINGS:+-s} ${MVN_SETTINGS:+"$MVN_SETTINGS"} -Daether.connector.requestTimeout=120000 -Daether.connector.connectTimeout=30000 -Daether.transport.http.requestTimeout=120000 -Daether.transport.http.connectTimeout=30000 clean package -Dmule.maven.plugin.version="$(cat tmp/latest-mmp.txt)" -DskipTests 2>&1 | tee tmp/baseline-build.log
   ```

   Write the flag as two expansions, `${MVN_SETTINGS:+-s} ${MVN_SETTINGS:+"$MVN_SETTINGS"}`, exactly as above: putting `-s` and the path inside one expansion is not word-split by zsh (the macOS default shell), so Maven would receive one argument `-s /path` and fail with "settings file does not exist".

   Every `mvn` the skill runs also carries `-Daether.connector.requestTimeout=120000 -Daether.connector.connectTimeout=30000 -Daether.transport.http.requestTimeout=120000 -Daether.transport.http.connectTimeout=30000`, exactly as written. Maven 3.9.x reads the `aether.connector.*` pair and Maven 3.10.x (Maven Resolver 2.x) reads the `aether.transport.http.*` pair; each ignores the other. Both wait up to 30 minutes by default on a repository that stops answering before giving up, so without them an unreachable repository looks like a build that hangs. `requestTimeout` is an idle per-read timeout (a download that keeps receiving data is never cut off) and `connectTimeout` bounds connecting; Maven does not retry either. A timeout fails the build with a log the classifier reports as `network-timeout`. These flags only bound the downloads Maven itself makes (dependencies, plugins). Downloads that a plugin makes with its own resolver do not read them: the `mule-maven-plugin`'s Mule framework bundles during packaging, and the Mule runtime jars the MUnit plugin fetches in its own process during `test`. A repository that stops answering during one of those can still hang the build.

3. **Revert the pom** — only when call 1 ran. **Always the very next call after the build, success or failure, before reading its result** (a build call that timed out never reverts anything itself). Then verify:

   ```bash
   cp tmp/pom.baseline.bak pom.xml
   [ "$(cksum < pom.xml)" = "$(cat tmp/pom.pristine.cksum 2>/dev/null)" ] && echo "pom.xml restored" || echo "REVERT FAILED"
   ```

   The check compares against the checksum recorded under **Start clean**, not against the backup, so it catches a backup that was not the pristine pom as well as a failed copy (a missing checksum also prints `REVERT FAILED`). `REVERT FAILED` → STOP and tell the user `pom.xml` does not match the pom as it was before Step 3c, so it may still hold baseline-only edits. Show `diff pom.xml tmp/pom.baseline.bak` and let them decide; delete neither file. Otherwise keep the backup while Step 3c is still going: a retry or the packaging-only rebuild reuses it. Delete it only once Step 3c is finished (`BUILD SUCCESS`, below).

`2>&1 | tee` makes `$?` the exit status of `tee`, not `mvn`. Decide from `BUILD SUCCESS` in the output, never from `$?`.

Branch on the result:

- **`BUILD SUCCESS`** → baseline established. Verify the pom once more against the **Start clean** checksum and drop the backup and checksum now that Step 3c is over: `[ "$(cksum < pom.xml)" = "$(cat tmp/pom.pristine.cksum 2>/dev/null)" ] && rm -f tmp/pom.baseline.bak tmp/pom.pristine.cksum` (if the checksums differ, STOP as for `REVERT FAILED`). Continue to Step 4.
- **Build fails** → the pom is already back to the original (call 3). **Classify before deciding anything** — the `mvn` output is already in `tmp/baseline-build.log`; run `node <skill-dir>/scripts/classify_mvn_failure.mjs tmp/baseline-build.log` (JSON: `kind`, `repoId`, `url`, `artifact`, `hint`, plus `timeoutType` for `network-timeout`). A `401` is not always an expired session: on older runtimes the baseline's MUnit run downloads the Mule runtime from MuleSoft's private Nexus, and that rejection looks the same in the log. Branch on `kind`:
  - `exchange-auth` → expired Anypoint CLI session, not a baseline defect. Ask the user for permission to re-authenticate the Anypoint CLI, then retry the baseline build once they confirm (see **Retrying the baseline build** below).
  - `mulesoft-ee-auth` / `other-repo-auth` → **not** an expired session, and re-authenticating the Anypoint CLI cannot fix it. Tell the user plainly which repository rejected the build (`repoId`, `url`) and which artifact it was refusing (`artifact`), and that Maven needs **their own** credentials for that repository, as a `<server>` entry whose `<id>` equals the `repoId` in `~/.m2/settings.xml` (show the classifier's `hint` verbatim; Enterprise repository credentials come from MuleSoft Support). Never edit their `settings.xml`, and do not create, guess, copy or reuse credentials (see the guardrails in Step 17). Then ask via `AskUserQuestion` (not free-text):

    > **AskUserQuestion** — header `Repository credentials`, question *"The baseline build was rejected by repository **{repoId}** ({url}) while downloading **{artifact}**. That repository needs your own credentials in `~/.m2/settings.xml`. How do you want to proceed?"*
    > Options:
    > - **I've added the credentials — retry** — rebuild the baseline once (see **Retrying the baseline build** below). If it is rejected again, ask again. This loop is user-driven: every round needs the user to choose retry, so it has no retry cap, and **Stop the upgrade** is always on offer.
    > - **Stop the upgrade** — the user will add the credentials first.
  - `network-timeout` → Maven timed out reaching a repository (`timeoutType`: `read` = it stopped answering, `connect` = it could not be reached). Not an app defect, not an auth problem, and the app does not need to "build cleanly" first. STOP: tell the user plainly that the baseline build timed out reaching `repoId` (`url`) while downloading `artifact`, show the classifier's `hint` verbatim (it describes the problem only; the baseline is not re-run, it stops), and ask them to check their network, VPN or proxy access to that repository and re-run the upgrade. Call 3 has already reverted the pom (so no MMP/MUnit swap is left behind); the retry after a fix is a fresh run of Step 3c, which re-applies call 1 as needed. Do not ask for credentials and do not go to **Packaging-only baseline** — `-DskipTests` would not avoid the download that timed out.
  - `munit-maven-incompat` → the MUnit 2.x crash described above, so MUnit 2.x was still the one running. Not an app defect, not an expired session, and not a reason to stop: go to **Packaging-only baseline**, reason *"MUnit <old> (2.x) cannot run on Maven 3.9.x"* (when the version was not resolvable locally, *"the app's MUnit, managed outside the local poms, cannot run on Maven 3.9.x"*). (This can only happen when no swap was in effect — the MUnit version could not be detected, or the swap did not reach the declaration that runs — and only once MMP runs on 4.x: with MMP 3.x still in effect the build fails earlier, with the Aether `NoClassDefFoundError` above, which classifies as `none`.)
  - `none` → not an auth problem; do **not** call it an expired session. If the MUnit swap was applied **and** the log shows the MUnit goal failing (`grep -q 'Failed to execute goal com.mulesoft.munit.tools:munit-maven-plugin' tmp/baseline-build.log`), the tests failed on the swapped-in MUnit (the version in `tmp/latest-munit.txt`): the log cannot tell a test that is broken on the app's current versions from one that needs MUnit 3.x changes. Show the user the relevant excerpt of the log and go to **Packaging-only baseline**, reason *"the tests failed on MUnit <the version in tmp/latest-munit.txt>, the version swapped in for the baseline"*. Any other `none` → STOP and show the user the relevant excerpt of `tmp/baseline-build.log`. Inform the user the app must build cleanly on its current versions (with a compatible toolchain) before an upgrade can proceed. Do not attempt upgrade edits to fix a pre-existing baseline failure.

**Packaging-only baseline** (the fallback — only reached from the branches above, or up front when the swap is impossible: `swappable: false`, or no MUnit 3.x resolved). The baseline then proves the app **builds** on its current versions but runs **no tests**. Ask via `AskUserQuestion` (not free-text), filling in the reason:

> **AskUserQuestion** — header `Baseline tests`, question *"The baseline cannot run this app's MUnit tests: {reason}. Continue with a packaging-only baseline (`mvn clean package -DskipTests` — it proves the app builds on its current versions but runs no tests, so Step 17 will be the first real test run), or stop?"*
> Options:
> - **Continue with a packaging-only baseline** — rebuild once with `-DskipTests` and no MUnit swap (MMP handling unchanged). A failure there is classified like any other build failure, with no further fallback (`none` → STOP).
> - **Stop the upgrade** — the user will fix the toolchain or the tests first.

On **Continue**, record the decision so retries, Step 12 and Step 17 know (the file was removed under **Start clean**, so a file that exists was written by *this* Step 3c), then run the three calls above in packaging-only mode: call 1 without the MUnit line (MMP handling unchanged), and a `-DskipTests` `mvn` line in call 2.

```bash
jq -n --arg reason "<reason>" --arg munit "<current MUnit version, or empty>" '{packagingOnly: true, reason: $reason, munitVersion: $munit}' > tmp/baseline-build.json
```

The skip applies to this baseline **only** — it is not a way to get a green upgrade: Step 16 builds with `-DskipTests` anyway, and Step 17 runs the real tests on the upgraded MUnit, the first time they run at all. Carry the decision into the Step 12 plan (see its **Known risks** section).

**Retrying the baseline build** (used by the `exchange-auth` branch and the credentials-retry option). A retry is the same three calls again, in the **same mode** as the previous attempt — nothing is carried over in shell variables, so there is nothing to re-read:

- Call 1 again if it applied (the same line(s)). Its backup line does nothing: `tmp/pom.baseline.bak` still exists and, because call 3 reverted the pom, is still the pristine pom — and copying a pom that was not reverted over it would make the baseline edits permanent. `tmp/pom.pristine.cksum` also carries over (a retry skips **Start clean**), so call 3 checks against the same checksum.
- Call 2 again: `write_maven_settings.mjs` makes a fresh settings copy, because `cleanup_maven_settings.mjs` deleted the previous one, and a copy made before the user edited `~/.m2/settings.xml` or re-authenticated would lack their change (MUnit forwards the session's `-s` file to its embedded container, so that copy is what its runtime download uses). In packaging-only mode (`jq -r '.packagingOnly // false' tmp/baseline-build.json 2>/dev/null` prints `true`), use a `-DskipTests` `mvn` line.
- Call 3 again if call 1 ran.

Then read the retry's result exactly like the first build: `BUILD SUCCESS` → continue to Step 4; a failure → classify the new `tmp/baseline-build.log` and branch on `kind` again.

---

## Step 3.5: Flow-XML Hygiene Scan (Phase-1 gate — every flow file)

> If timing mode is on, first run: `node <skill-dir>/scripts/step_timer.mjs mark 3.5`

**Why this step exists.** `mule-maven-plugin` 3.x `process-classes` is a no-op — it never parses flow XML at build time. 4.9+ `process-classes` builds a Mule Runtime AST and namespace-aware SAX-parses **every** flow file, so it rejects any prefixed element/attribute (`doc:name`, `<ee:transform>`, `db:config`, …) whose prefix is **not** declared on an in-scope ancestor with `The prefix "<p>" ... is not bound`. This defect ships fine on 4.3 and is latent until the upgrade — the upgrade is simply the first toolchain that reads the XML. Because the baseline build (Step 3c) runs on the app's **current** (pre-4.9) runtime, it does **not** catch this. It must be found here, at plan time, on **every** flow file — not just the ones later steps happen to edit. (Step 15.1's per-file gate only fires on edited files; a latent prefix in an untouched file would otherwise reach Step 16's `mvn` and fail. This step is what closes that hole.)

Scan every flow file. `xmllint --noout` reports an unbound prefix as a *warning* and still **exits 0**, so an exit-code check is not a gate — grep its stderr instead. This parses real XML, so it does **not** false-positive on DataWeave tokens (`accountId:`), error-type values (`VALIDATION:INVALID_VALUE`), or other `word:` text the way a raw prefix regex does:

```bash
hygiene_fail=0
for file in $(find src/main/mule -name '*.xml'); do
  errs="$(xmllint --noout "$file" 2>&1)"
  if printf '%s' "$errs" | grep -qE 'namespace error|not defined|not bound'; then
    echo "⚠️  $file — unbound namespace prefix (latent; fails on Mule 4.9+):"
    printf '%s\n' "$errs" | grep -E 'namespace error|not defined|not bound'
    hygiene_fail=1
  fi
done
[ "$hygiene_fail" = 1 ] && echo "→ record every file above in the plan's §Flow-XML hygiene section"
```

- **Clean (nothing printed)** → no latent unbound prefixes; continue to Step 4.
- **One or more files flagged** → do **not** stop, and do **not** edit anything here (Phase 1 writes nothing to project files). Record **each** affected file and its offending prefix so Step 12's plan enumerates the fix. The error text names the prefix; the fix is to add that prefix's `xmlns:<prefix>="<namespace-uri>"` binding to the root `<mule>` of **that** file (look the URI up from a working flow file or the connector's Mode-A `.namespace`). The frequently-seen instance is `doc:name` without `xmlns:doc="http://www.mulesoft.org/schema/mule/documentation"`. **Never** delete the prefixed attribute/element to silence the error — it is metadata/functionality, not noise.

Every file flagged here MUST appear in the plan (Step 12) under a **§Flow-XML hygiene** section as an explicit per-file edit (`add xmlns:<prefix>="<uri>" to root <mule>`), **including files no other plan section touches** — that is the whole point of scanning up front. Step 15 then applies those additions, and Step 15.1's per-file gate re-verifies them.

---

## Step 4: Determine Target Versions

> If timing mode is on, first run: `node <skill-dir>/scripts/step_timer.mjs mark 4`

Determine the upgrade target from the confirmed current versions and the **live** runtime list. Never hardcode versions or channels — the script derives everything from `anypoint-cli-v4 dx mule runtime list`.

Run the resolver. It reads the current versions from Step 2's `tmp/` files (or accepts `CURRENT_MULE` / `CURRENT_JAVA` overrides), and — **only if the user has already named a specific target** — validates it when you pass `TARGET_MULE` (and optionally `TARGET_JAVA`):

```bash
# User has NOT named a target yet — just compute the recommendation:
node scripts/resolve_target_versions.mjs .

# User explicitly asked for a specific target (e.g. "move me to 4.11"):
TARGET_MULE=4.11 node scripts/resolve_target_versions.mjs .
```

**A target is a Mule version.** `TARGET_MULE` is what defines a requested target — only pass it when the user named a specific Mule runtime. Do **not** set `TARGET_MULE` to the current version to express "keep Mule"; that would be read as a downgrade/no-op and refused.

A **bare Java mention** ("upgrade my app to Java 17/11/8/21") is not a separate target — the recommendation always moves Java to the latest non-EOL Java as part of the Mule upgrade. Pass the Java they named via `TARGET_JAVA` alone (no `TARGET_MULE`) so the script can check it against what the recommended runtime supports:

```bash
# User mentioned only a Java version (e.g. "upgrade to Java 17"):
TARGET_JAVA=17 node scripts/resolve_target_versions.mjs .
```

Then always present `options[0]` (the Mule + Java path), and read `requestedJavaOnly`:
- **`requestedJavaOnly: null`** → the Java they named is the one we recommend (or they named none). Just present the recommendation; no extra message.
- **`requestedJavaOnly` set** → the named Java is EOL (8/11) or unsupported by the recommended runtime (e.g. 21). Present the recommendation **and** surface `requestedJavaOnly.note` verbatim — it states their Java isn't a supported target and names the Java we do support.

It writes `tmp/target-versions.json`. Read fields with `jq` and branch:

- **`needsUserPrompt: true`** → the script could not settle on a target (no current versions, or the runtime list could not be fetched). Inspect `warnings`: a fetch failure means the CLI is not authenticated (`anypoint-cli-v4 conf`) or offline — surface it and re-run. Do not invent versions.
- **`nothingToUpgrade: true`** → the app is already on the latest runtime in its channel at the latest patch, on the latest non-EOL Java. Tell the user there is nothing to upgrade and **stop** — do not proceed to Phase 2.
- **`options[]` non-empty** → this is the **recommended** target (always in-channel: highest minor in the current channel, latest patch, latest non-EOL Java). There is exactly one entry today. Present it as the recommendation.

### 4a. Present the recommendation and get the user's target

The recommendation in `options[0]` is what you propose by default. **Always recommend staying in-channel**, regardless of what the user later chooses. Show it to the user:

> Recommended upgrade: **Mule {options[0].mule}, Java {options[0].java}** ({kind}). {options[0].note, if present}

Then ask whether they want the recommended target or a different one (Java + Mule vs. a specific Mule version). Use `AskUserQuestion` when the choice is not already clear from their original request.

### 4b. If the user names a specific target, validate it

When the user asks for a target other than the recommendation, re-run the script with `TARGET_MULE` (and `TARGET_JAVA` if they named a Java). Read `requestedTarget` from the output and branch on it:

- **`accepted: false`** → the target violates the locked policy. Surface `requestedTarget.reason` verbatim and re-offer the recommendation. Do **not** hand-edit around the refusal. `reasonCode` is one of:
  - `downgrade` — target is not strictly higher than current (this skill only upgrades).
  - `eol-java` — target keeps/selects EOL Java (8/11); the skill exists to move apps off EOL Java.
  - `unsupported-combo` — the target Mule does not support the requested Java.
  - `unknown-version` — the requested Mule is not in the runtime list.
- **`accepted: true` and `crossChannel: false`** → in-channel target (including a valid intermediate like 4.4→4.6, or 4.4→latest-LTS). Present **both** the recommendation and their validated target via `AskUserQuestion` (not free-text) and let the user pick — unless their request already equals `options[0]` (same Mule + Java), in which case there is no choice to make and you proceed directly:

  > **AskUserQuestion** — header `Upgrade target`, question *"Which target do you want to upgrade to?"*
  > Options:
  > - **Recommended: Mule {options[0].mule}, Java {options[0].java}** — the latest in-channel runtime.
  > - **Your requested: Mule {requestedTarget.mule}, Java {requestedTarget.java}** — the validated target you asked for.

  When `requestedTarget.belowRecommended: true` (their valid target is lower than the latest in-channel runtime), surface `requestedTarget.note` verbatim in the requested option's description — it states their target isn't the latest and names the one we recommend. Proceed with whichever the user picks (`requestedTarget.mule` / `requestedTarget.java` if they keep their choice, else `options[0]`).
- **`accepted: true` and `crossChannel: true`** → the target switches support channels (LTS↔Edge). This is **allowed, but you MUST warn first.** Surface `requestedTarget.warning` verbatim and get explicit confirmation via `AskUserQuestion` (never free-text):

  > ⚠️ {requestedTarget.warning}
  >
  > **AskUserQuestion** — header `Channel switch`, question *"This target switches support channels. How do you want to proceed?"*
  > Options:
  > - **Proceed with the channel switch** — continue to Step 5 with **Mule {requestedTarget.mule}, Java {requestedTarget.java}** (cross-channel).
  > - **Stay on the recommended target** — fall back to the in-channel recommendation **Mule {options[0].mule}, Java {options[0].java}**.

  Only continue to Step 5 with the cross-channel target once the user picks "Proceed with the channel switch." If they pick the recommended target, fall back to the in-channel recommendation.

### 4c. Lock the target

The values you carry into Step 5 and Phase 2 are: **target Mule** and **target Java** — either `options[0]` (recommendation accepted) or `requestedTarget` (a validated, user-confirmed target). Note whether Java changes (`javaChanged`) and whether the parent POM will need touching later. Do not proceed until the user has confirmed a single concrete target.

---

## Step 5: Extract Connectors and Check Current Java Compatibility

Identify every connector the app depends on, then report — for the version each one is **currently** pinned to — which Java versions Exchange says it supports. This is what the user sees in the plan: the connectors in use and where each stands on Java today. Resolving the *target*-compatible version is a later step (Step 6).

### 5a. Extract connectors from the POM

> If timing mode is on, first run: `node <skill-dir>/scripts/step_timer.mjs mark 5a`

Run the extractor. It parses the child `pom.xml` and its full local ancestor chain (parent, grandparent, …) and collects every `<dependency>` carrying `<classifier>mule-plugin</classifier>` that is **not** `<scope>test</scope>`. It captures public and custom connectors identically (the classifier is publisher-agnostic) and, for the same `groupId:artifactId` declared at more than one level, keeps the **nearest** declaration (child over parent over grandparent — Maven's "nearest wins").

```bash
node scripts/extract_connectors.mjs .
```

It writes `tmp/connectors.json`. Read it and branch:

- **`connectors[]`** → the connectors to check. Each has `groupId`, `artifactId`, `version`, `versionResolved`, `resolvedFrom` (`"child"` | `"parent"` | `"ancestor"` for grandparent+), and — when the version is owned by an ancestor (inline in an ancestor's `<dependencies>` or via any `<dependencyManagement>`) — `versionManagedIn` (the ancestor POM path that owns the version). Step 12 surfaces this as the plan's **Owned by** column, and Steps 14/18 consume it: a non-child owner routes the bump to `apply_parent_pom_fork.mjs` — Step 14 (`--phase=edit`) writes the new versions into a local copy of that ancestor (or into the ancestor itself, per the mode the operator picked at Step 12), and Step 18 (`--phase=verify`) checks the result, instead of editing the child. `version` is `null` **only** when it cannot be resolved from any local POM (see below); Step 5b treats an unresolved version as a block.
- **`excluded[]`** → test-scoped mule-plugins (MUnit tooling). Not application connectors; their versions are handled later with the other build plugins, not via Exchange. Do not check them here.
- **`customLibraries[]`** → the app's non-connector, non-test/provided, non-platform jars (a shared error-handler lib, a util jar, a direct third-party dependency). The skill does **not** upgrade these (no Exchange target exists), but they may have been compiled against the old Java/runtime. Carry them to Step 12: they populate the plan's **Custom / non-connector libraries** section and trigger the proactive operator-confirmation prompt (Step 12.4). Do not attempt to resolve or bump them here.
- **`needsUserPrompt: true`** → no connectors found, or the child POM was missing. Inspect `warnings[]` and confirm with the user before continuing.

**How versions are resolved** (build-free static parse of the local POM chain — no Maven, no network):

- inline `<version>`;
- a `${property}` from any local POM's `<properties>` — single (`${http.version}`), nested/chained (`${a}` → `${b}` → `1.7.3`), or composite (`${major}.${minor}.${patch}`, `1.7.${patch}`), with descendant properties overriding ancestors';
- a version-less `<dependency>` whose version is managed in a local `<dependencyManagement>` — the declaring POM's own, or any ancestor's up the chain (the managed `${...}` may be defined in the managing POM or in any ancestor above it; `versionManagedIn` names the managing POM, not necessarily the one defining the property);
- a connector declared on an ancestor's `<dependencies>` and inherited by the child.

`version` stays `null` **only** when the value is not available in any local POM: a parent that is not on the filesystem (remote / `~/.m2`), an imported BOM (`<scope>import</scope>`), a `<profiles>` block, or a `${...}` that is unknown or forms a reference cycle. These are the cases that genuinely require Maven's effective model — and they are also cases the version cannot be edited locally — so they are reported as unresolved rather than guessed. A declared-but-missing parent is already a hard stop at Step 1, so it should not reach here; if the extractor still warns about it, stop and ask for the parent POM.

### 5b. Check current-version Java compatibility in Exchange

> If timing mode is on, first run: `node <skill-dir>/scripts/step_timer.mjs mark 5b`

Run the compatibility check. For each connector it calls `anypoint-cli-v4 exchange asset describe <groupId>/<assetId>/<version>` (an exact lookup — not the fuzzy `asset list`), retrying a few times so a transient network/auth blip is not mistaken for a genuine miss, and reads the `is-java-*-supported` tags.

```bash
node scripts/check_connector_java_compat.mjs .
```

It writes `tmp/connector-java-compat.json` and **exits 1 when `stop: true`**. Read it and branch:

- **`stop: false` (exit 0)** → every connector was resolved locally **and** verified on Exchange. This is the go-ahead. Confirm it to the user with a short success line before continuing, e.g.:

  > ✅ Resolved and verified all {N} connector(s) on Exchange. Current Java support: http 1.7.3 → 8, 11, 17; db 1.13.5 → 8, 11; …

  Then read `connectors[].supportedJava` for each — the Java majors the current version declares support for (e.g. `[8, 11, 17]`). An empty `supportedJava` on a non-blocked connector means the tags are present but all `false`; surface the matching `warnings[]` entry (no supported Java version found for that version). With no blockers, **proceed to Step 6.**

  - **`currentVersionDelisted: true`** (surfaced as a `warnings[]` entry) → the app's current pinned version is delisted from Exchange (its Java compatibility tags are unreadable), but the connector itself is still available on Exchange. Not a block. **Warn the user clearly** that this connector's current version is delisted from Exchange, so its current Java compatibility could not be verified — then continue (the target version is verified normally).

  **Report the current facts only — do not draw target conclusions here.** State what each current version supports today and stop there. Do **not** compare against the target Java/Mule, do **not** say a connector "will need a bump" or "only supports 8/11 so it needs upgrading for 17", and do **not** name any target version. Whether a bump is needed, and to which version, is decided **only** by Step 6 (`resolve_target_connectors.mjs`), which fetches the latest version of each connector that supports **both** the target Java and the target Mule Runtime. Anticipating that in Step 5b pre-empts the script and risks a wrong guess.
  - ✅ Allowed: "db 1.13.5 currently supports Java 8, 11."
  - ❌ Not allowed: "db, file, and sockets support only 8/11 — these will need version bumps for Java 17."
- **`stop: true` / `blocked[]` non-empty (exit 1)** → one or more connectors **could not be verified**, and the upgrade **cannot proceed**. Each blocked connector carries a `blockReason`:
  - **Not found in Exchange** (describe failed **and** an exact-GA `asset list` probe found no matching asset) — the connector is genuinely not on Exchange: missing, different published coordinates, a custom connector belonging to another org, or an auth failure. The raw CLI error is included so a genuine miss can be told apart from an authentication problem (`anypoint-cli-v4 conf`). This is different from `currentVersionDelisted` above (asset exists, only the old version is gone).
  - **No Java compatibility information** — describe succeeded but the asset carries no `is-java-*-supported` tags, so nothing can be said about Java support.
  - **Version not resolvable** — the connector's version is inherited/unresolved (see Step 5a), so no Exchange coordinate could be formed.

  For a genuinely-absent connector (not on Exchange at all), we can't resolve a target or verify compatibility. **Ask the user** whether to proceed anyway (keep it at its current pin, compatibility unknown) or stop. For the other block reasons, surface them and stop. Do not continue to Step 6 or Phase 2 until resolved.

---

## Step 6: Resolve Target-Compatible Connector Versions

> If timing mode is on, first run: `node <skill-dir>/scripts/step_timer.mjs mark 6`

Step 5 reported where each connector stands on Java *today*. This step picks the version each connector will move **to**: the latest published version that runs on the **target** Mule Runtime and Java (from Step 4). This is what the plan proposes as the new pin for every connector.

Run the resolver. It reads the connectors from Step 5a and the target from Step 4.

```bash
node scripts/resolve_target_connectors.mjs .
```

The target defaults to `tmp/target-versions.json` `options[0]` (the recommended target). To resolve against a different target — e.g. a user-confirmed `requestedTarget` from Step 4 — pass that confirmed pair explicitly (use the values from `tmp/target-versions.json`; never invent them):

```bash
TARGET_MULE=<confirmed-mule> TARGET_JAVA=<confirmed-java> node scripts/resolve_target_connectors.mjs .
```

**How it selects (one Exchange call per connector).** A single `exchange asset describe <groupId>/<assetId>/<currentVersion>` returns a `.versions[]` array listing *every* sibling version, each already carrying its own `min-mule-version` and `is-java-<major>-supported` tags. So the whole version history is filtered locally from one describe — no paging of the fuzzy `asset list`, no per-version calls. Among all versions it keeps those where **both** hold:

- `is-java-<targetJava>-supported == "true"` — the version supports the target Java, **and**
- `min-mule-version <= targetMule` — the version's runtime floor fits the target Mule (a version with no `min-mule-version` tag does **not** qualify).

It then picks the **highest** qualifying version by semver ("latest that fits target"). This **always** moves each connector to the latest target-compatible version — even a connector whose current pin already runs on the target is bumped to the newest version that fits. A connector stays put only when its current version already **is** that latest target-compatible version (nothing higher to move to), not merely because it happens to be compatible.

It writes `tmp/target-connectors.json` and **exits 1 when `stop: true`**. Read it and branch:

- **`stop: false` (exit 0)** → every connector has a target-compatible version. Present the moves to the user: each `connectors[]` entry has `currentVersion` → `targetVersion`, `changed` (false only when the current version is already the latest target-compatible one — not merely compatible), `minMuleVersion`, and `supportedJava[]`. This is the connector portion of the upgrade plan. Proceed to Step 7.
- **`stop: true` / `blocked[]` non-empty (exit 1)** → one or more connectors have **no** published version that supports the target runtime. The upgrade **cannot proceed** to that target. Each blocked connector carries a `blockReason` (e.g. *No published version supports the target runtime (Mule X, Java Y)*). Surface the blocked connectors to the user and stop. Their options are to pick a different target (re-run Step 4 → Step 6) or wait for the connector to publish a compatible version — do not continue to Phase 2 with an unresolvable connector.

---

## Step 6.5: Stage the downstream data-contracts (bridge)

> If timing mode is on, first run: `node <skill-dir>/scripts/step_timer.mjs mark 6.5`

Steps 7–20 and the Phase-2 mutation scripts do **not** re-read Steps 1–6's individual `tmp/*.json` files. They read two consolidated contracts that this step writes from the outputs you already have. It is the seam between the version-resolution half (Steps 1–6) and the impact-analysis + execute half (Steps 7–20). Assemble both with a `Write` (or a `jq` construction), **not a new script** — no CLI, no network here.

**Why a remap is needed.** Steps 5–6 key each connector by a nickname derived from its **artifact slug** (`mule-amazon-s3-connector` → `amazon-s3`, `mule-objectstore-connector` → `objectstore`). Steps 7/14 key on the **XSD prefix** the flow XML actually binds (`xmlns:s3=…` → `s3`, `xmlns:os=…` → `os`, `xmlns:sfdc=…` → `sfdc`). The Step-7 join between usage (`connector-usage/<prefix>.json`) and metadata/choices (`…/<nick>-new.json`) is an exact string match — so the choices/targets files this step writes **must** be keyed by the XSD prefix, not the slug. Read the bindings from `src/main/mule/**/*.xml` (`grep -ho 'xmlns:[a-zA-Z0-9_-]*=' src/main/mule/*.xml`), and for each connector in `tmp/target-connectors.json` map its `groupId:artifactId` to the prefix whose namespace URI matches that connector (agent judgment — the same mapping the old Step 4.5 used to assign nicks).

**Used vs pom-only — classification falls out of that same xmlns read:**
- **Used** (the connector has an `xmlns:<prefix>` binding somewhere under `src/main/mule/`) → key it by that **prefix**. It gets the full Step 7 (Mode-A + usage + Mode-B/C).
- **pom-only** (no binding anywhere) → key it by its **slug** nick. It gets a choices file only — **no metadata, no describe.** Its version still gets bumped in Phase 2; its (absent) flow XSD URLs no-op harmlessly.

### 6.5a. Per-connector choices — `tmp/connector-choices/<nick>-new.json`

For every connector in `tmp/target-connectors.json`, write one file keyed by its resolved `<nick>` (prefix for used, slug for pom-only):

```json
{ "groupId": "com.mulesoft.connectors", "assetId": "mule-amazon-s3-connector", "version": "<targetVersion>" }
```

- `groupId` / `assetId` ← the connector's `groupId` / `artifactId` from `tmp/target-connectors.json` (verbatim).
- `version` ← its `targetVersion` (the **target** pin — we describe NEW only, and Phase 2 pins to this).

`describe_connector.mjs <nick>-new` and `apply_connector_pin.mjs <nick>` both read this file. Write **no** metadata stub for pom-only connectors — `apply_connector_pin.mjs` treats `tmp/connector-metadata/<nick>-new.json` as optional and no-ops the XSD rewrite when it is absent.

### 6.5b. The upgrade-targets contract — `tmp/upgrade-targets.json`

`apply_runtime_bump.mjs` reads `.mule.to` / `.java.to`; the `.connectors[].nick` loops in Steps 7/14 iterate `.connectors[]`. Shape:

```json
{
  "mule":            { "from": "<current>", "to": "<locked target>" },
  "java":            { "from": "<current>", "to": "<locked target>" },
  "muleMavenPlugin": { "to": "<latest MMP from Step 11a>" },
  "munit":           { "to": "<latest MUnit from Step 11a>" },
  "connectors": [
    { "nick": "s3", "groupId": "com.mulesoft.connectors", "artifactId": "mule-amazon-s3-connector", "from": "5.8.4" }
  ]
}
```

Fill each field from a source you already produced — **never hardcode a version**:

- **`mule.from`** ← `jq -r '.version' tmp/current-mule-version.json` (Step 2a), or the value the user supplied/corrected in Step 3a.
- **`java.from`** ← `jq -r '.version' tmp/current-java-version.json` (Step 2b), or the Step-3a corrected value.
- **`mule.to` / `java.to`** ← the **locked target from Step 4c**. Read it from `tmp/target-versions.json`: recommendation accepted → `.options[0].mule` / `.options[0].java`; user-requested target validated and confirmed → `.requestedTarget.mule` / `.requestedTarget.java`. Use exactly the pair the user confirmed — do not re-derive.
- **`muleMavenPlugin.to`** ← the **latest MMP resolved live in Step 11a** from Maven metadata. Not known yet at this step — Step 11a writes it back into this file before Step 14. `apply_runtime_bump.mjs` reads it to bump `<mule.maven.plugin.version>`; if absent it leaves the property untouched.
- **`munit.to`** ← the **latest MUnit resolved live in Step 11a** from Maven metadata. Not known yet at this step — Step 11a writes it back into this file before Step 14. `apply_runtime_bump.mjs` reads it to bump every MUnit version site (property + plugin + `munit-runner`/`munit-tools` dependencies); if absent it leaves them untouched.
- **`deploymentTargets[]`** ← **not written here.** The Step 12.4 deployment-tag question writes it (one `{id, decision, to?}` per non-aligned tag from `tmp/deployment-targets.json`; `decision` is `set` / `keep` / `remind`). `apply_runtime_bump.mjs` writes only `set` entries; absent (no deployment tags, or a headless run) means nothing is written and every non-aligned tag is a `WARN`.
- **`connectors[]`** ← one entry per connector in `tmp/target-connectors.json`: `nick` remapped to the XSD prefix (used) or slug (pom-only), `groupId`/`artifactId` verbatim, `from` ← its `currentVersion`.

After writing, sanity-check: `jq -e '.mule.to and .java.to and (.connectors|type=="array")' tmp/upgrade-targets.json`. Every downstream step reads `mule.to`/`java.to` and iterates `.connectors[]` — if either target is null or `connectors` is missing, fix it here before proceeding to Step 7.

---

## Step 7: Check Operations/Configs/Error Types Changes

> If timing mode is on, first run: `node <skill-dir>/scripts/step_timer.mjs mark 7`

Discover, from the NEW connector versions, what changed in operations, configs, and error types — so Step 12 can synthesize a mechanical, per-symbol upgrade plan. Four describe modes feed this: 7a Mode-A summary, 7b usage enumeration (the OLD-side source of truth — a flow-XML scan, **not** a second describe), 7b Mode-B per-op, and 7b Mode-C per-config-provider. Each mode's output shape is documented inline below.

**Prerequisite: Java 17+ (before any `describe_connector.mjs` call).** Export a Java 17 `JAVA_HOME` for the shell that runs this step (see Step 13 for resolving one). The script hard-refuses to run under Java 8/11 because those JDKs return a degraded describe (empty `configs[].parameters`) that would silently miss required-attribute breaking changes. If Step 3b resolved only the current (pre-17) JDK, resolve a Java-17 JDK now with the same helper, and re-verify `$JAVA_HOME` before the Mode-B / Mode-C fan-out (a subshell or `cd` may have reset it):

```bash
node <skill-dir>/scripts/resolve_jdk.mjs 17 .
export JAVA_HOME=$(jq -r .javaHome tmp/resolve-jdk-17.json)
```

**Prerequisite: a Mule ≥ 4.9 runtime registered for describe.** `describe-connector` loads the connector's bundled poms through a locally installed Mule Runtime, **independent of the app's target runtime** (the app may still target 4.6 for deploy). Runtimes older than 4.9 fail with a silent `Java exited with code 1` because the CLI plugin calls `mule-runtime-ast.ErrorTypeBuilder.builder()`, a static method that only exists in Mule 4.9+. Ensure a ≥ 4.9 runtime is on disk, then register its path with the CLI (this is a one-time global CLI-config write; the resolve script itself never sets it). Reuse the finalized target when `mule.to` ≥ 4.9, otherwise use a 4.9+ substrate:

```bash
# Pick a >=4.9 substrate: reuse mule.to when it already qualifies, else 4.9.19.
SUBSTRATE=$(jq -r 'if (.mule.to | split(".") | map(tonumber)) as $v | ($v[0] > 4 or ($v[0] == 4 and $v[1] >= 9)) then .mule.to else "4.9.19" end' tmp/upgrade-targets.json)
node <skill-dir>/scripts/resolve_runtime.mjs "$SUBSTRATE" .
anypoint-cli-v4 dx mule runtime path --set "$(jq -r .runtimePath tmp/resolve-runtime-$SUBSTRATE.json)"
```

**Silent failures.** The Flow Design Service prints no cause for most failures (e.g. a bad version or `--name`), so a failed describe usually ends with `no error text: the Flow Design Service exited without output` and a checklist; that is expected, not a script bug. The JVM's `Picked up _JAVA_OPTIONS: ...` banner is stripped from the reported error, so it is never the cause. Work through the checklist first. Only if that finds nothing, capture the hidden exception for ONE connector (never with `describe_missing.mjs`: its parallel JVMs would overwrite the one log file) with `_JAVA_OPTIONS='-Xlog:exceptions*=info:file=/tmp/xlog.log' node <skill-dir>/scripts/describe_connector.mjs <nick>-new`, then `grep NoSuchMethodError /tmp/xlog.log | grep -v 'DirectMethodHandle\|LambdaForm\|Holder'` (the log is thousands of lines, and the JVM's own startup noise matches a bare grep even on a successful describe; what is left is the hidden cause). A hit on `ErrorTypeBuilder.builder()` confirms the registered path is still < 4.9.

### 7a. Mode-A summary describe (the NEW version each connector was pinned to in Step 6)

> If timing mode is on, first run: `node <skill-dir>/scripts/step_timer.mjs mark 7a`

Describe every **used** connector nickname `<nick>` in `tmp/upgrade-targets.json` in one runner call (skip pom-only — they have no flow usage to introspect, and passing one would write a Mode-A stub that `apply_connector_pin.mjs` treats as a described connector). The runner runs one `describe_connector.mjs <nick>-new` per nick, several at a time. It always re-describes: an existing Mode-A file (from an earlier run, possibly against another target version) is deleted first and never reused, because Mode-B/C and the enumerators are all derived from it:

```bash
node <skill-dir>/scripts/describe_missing.mjs --phase a <nick1> <nick2> ...
```

It prints one ✅/❌ line per call and a summary, and exits 1 if any call still failed after one serial retry (the failing call's output is kept in `tmp/describe-logs/`). Fix the cause (the failure's log has the error text, or the checklist when there is none; see "Silent failures" above) and re-run with only the nick(s) that failed: phase a always re-describes the nicks it is given (deleting their old Mode-A and Mode-B/C files first), so re-running the whole list repeats the ones that succeeded. It runs at most `min(4, cores/2)` describes at once (at least 1; 4 when the core count is unavailable).

**Nickname discipline (BLOCKER).** `<nick>` MUST equal the XSD prefix the flow XML uses (`crypto`, `os`, `xml-module`, `saml`), NOT the artifact slug (`cryptography`, `objectstore`, `xml`). Step 6.5 already remapped the choices/targets files to the prefix; keep it consistent across Mode-A → Mode-B → Mode-C. `enumerate_usage.mjs` will still resolve a mismatched nick by scanning every `*-new.json` for `.namespace.prefix == <nick>`, but relying on that fallback means every downstream script has to be called with the right stem too — cheaper to keep the prefix.

Verify `tmp/connector-metadata/<nick>-new.json` exists before proceeding, and that its `.namespace` is an object with a non-empty `.prefix`. `describe_connector.mjs` refuses to persist a Mode-A file whose `.namespace` is a bare string — if the CLI describe is blocked (entitlement-gated connector) and you're hand-drafting metadata, follow the object shape `{"prefix": "...", "namespace": "...", "schemaLocation": "..."}` or the usage extractor below will exit with a jq indexing error.

`describe_connector.mjs` forwards `-Dmule.jvm.version.extension.enforcement=LOOSE` so the new connector still describes under Java 17 even when its extension model, or that of a dependency it pulls in (e.g. `mule-http-connector` 1.5.0 → Sockets), declares `supportedJavaVersions=[1.8, 11]`. Without the flag that case fails silently. Keep it.

Writes `tmp/connector-metadata/<nick>-new.json` — the top-level summary. **Mode-A JSON shape:**

- `operations[]` — top-level operation names (strings)
- `sources[]` — top-level source names
- `configs[]` — each `{name, connectionProviders: [...bare strings...]}`. Providers are **bare strings** in the summary; the DSL `.elementName` is populated only in the Mode-C output (see 7b).
- `errorTypes[]` — connector-wide error-type union
- `supportedJavaVersions[]` — declared Java compatibility window

The summary does NOT carry per-op attribute lists or per-config-provider DSL element names — those come from Mode-B (per-op) and Mode-C (per-config-provider) in 7b.

**Mode-A ≠ Mode-B — do NOT grep Mode-A for attribute names.** The summary lists `.operations[].name` and `.configs[].name` only; it does NOT carry `.operations[<op>].attributes[]` or `.childElements[]`. Attribute renames, required-attribute additions, and attribute→child promotions are only visible in Mode-B (`<nick>-new-<op>.json`). Building the plan's per-op attribute diff off Mode-A will silently miss XSD-breaking changes — the build then fails at `process-classes` with `cvc-complex-type.3.2.2` errors that could have been caught at plan time. If you need an attribute, run Mode-B for that op.

**Describe is NEW-only.** Do NOT describe the OLD connector version — the OLD-side source of truth is `enumerate_usage.mjs` (flow XML scan) below, not a second describe. Pre-4.6-era connectors often fail to describe under a Java-17 JDK; the skill is designed to work without OLD describe. See `feedback_upgrade_describe_new_only`.

### 7b. Usage enumeration and per-symbol fan-out

> If timing mode is on, first run: `node <skill-dir>/scripts/step_timer.mjs mark 7b`

**Usage enumeration — parser-preferred, grep-fallback.** Two interchangeable scripts write the identical `tmp/connector-usage/<nick>.json` shape:

- `enumerate_usage_xml.mjs` — parses each flow with `fast-xml-parser`. Correct on messy input: ignores commented-out elements and binds `config-ref` to the element that actually carries it. **Preferred.**
- `enumerate_usage.mjs` — zero-dependency regex/grep. Always available; the fallback.

The skill is stateless, so install the parser ephemerally, run it, and remove it. `fast-xml-parser` attaches to the nearest package root — `skills/mule-development/node_modules` (already gitignored; `--no-save` never touches `package.json`). Resolve that root to its **physical path** (`pwd -P`) so the package lands where Node's ESM resolver looks: Node walks up from the script's real path, so `--prefix` on a textual `<skill-dir>/..` can install where Node never searches, and every parser call would fall back to grep. Run enumeration for every in-scope connector like this:

```bash
SKILL_PKG="$(dirname "$(cd "<skill-dir>" && pwd -P)")"   # skills/mule-development (physical package root)
npm install --no-save --prefix "$SKILL_PKG" fast-xml-parser >/dev/null 2>&1 || true

for nick in $(jq -r '.connectors[].nick' tmp/upgrade-targets.json); do
  # Prefer the parser; rc=3 means fast-xml-parser wasn't importable → grep fallback.
  # Capture the exit code into a named var immediately (portable across bash/zsh;
  # a bare `[ $? -eq 3 ]` misfires if anything runs between the call and the test).
  node <skill-dir>/scripts/enumerate_usage_xml.mjs "$nick" .
  rc=$?
  [ "$rc" = 3 ] && node <skill-dir>/scripts/enumerate_usage.mjs "$nick" .
done
```

The ephemeral `node_modules` (fast-xml-parser's install closure) is removed in Step 19. If `npm install` is blocked (offline/locked-down), every parser call exits rc=3 and the grep fallback carries the whole step — no manual intervention needed.

**Usage JSON shape** — both scripts write the identical `tmp/connector-usage/<nick>.json`:

- `operations_used[]` — element names classified as NEW-side operations OR unknown-to-metadata
- `sources_used[]`, `configs_used[]`, `config_providers_used[]`
- `config_elems_used[]` — the `<prefix:config>` elements the flows declare (flow-side spelling, e.g. `producerConfig`). Step 7b's Mode-C plan uses it to detect a config with no connection child (implicit connection) and describe every provider then.
- `child_elements_used[]` — element names classified as known child elements of `<prefix:config>` OR unknown-to-metadata inline child elements (e.g. `content`, `objectContent`, `records`). Surfaced explicitly so grep noise isn't misread as "the flow uses this operation".
- `usage_sites[]` — per-site `{file, line, attributes_set}`. `doc:name` is filtered out.
- `errorTypes_caught[]`, `errorTypes_raised[]`
- `namespace_prefix` — the DSL prefix the flow uses (e.g. `s3` for `<s3:create-object .../>`)
- `namespace_prefix_changed` — `{from, to}` when the NEW prefix differs from what the flow uses (e.g. SFDC `sfdc` → `salesforce`), otherwise `null`

**Prefix-fallback rule.** If the NEW-metadata prefix doesn't appear as an element opener in any flow XML, the script looks for another `xmlns:<candidate>="<same namespace URI>"` binding in the flow and re-runs the grep with that candidate prefix.

**`not_in_use` skip contract.** If `enumerate_usage.mjs` returns a `not_in_use` JSON for a connector (declared in `pom.xml` but zero flow usage), skip Mode-B and Mode-C for that connector. Keep it in the plan under a `pom-only` section so Phase 2 still runs the pin script. Do NOT invent any other pre-Mode-B/C short-circuit — for every connector with real usage, run Mode-B / Mode-C unconditionally; the "no rewrites" verdict falls out of Step 12's plan synthesis when the per-symbol diffs against Mode-B / Mode-C JSONs come back empty.

**Why Mode-B exists.** The Mode-A summary returns only top-level operation names — no attribute lists, no child elements. Without per-op detail the plan would have to guess NEW-side attribute renames (e.g. `bucketName` → `bucket`) and child-vs-attribute placement (e.g. `<s3:content>` is a childElement in NEW `putObject`, not an attribute) — those guesses only surface at `mvn` time. **Mode-B output shape** — each `tmp/connector-metadata/<nick>-new-<op>.json` contains:

- `attributes[]` — every attribute the NEW operation accepts, keyed on `.attributeName` (NOT `.name`), with types, `required` flag, and `allowedValues`
- `childElements[]` — every child element the NEW operation accepts (name, prefix, required, attributes)
- `errorTypes[]` — the per-op error catalog
- `.output*` keys — populated when the op declares an output type; consumed by Step 9's DW diff

**Before invoking Mode-B**, intersect `usage.operations_used[]` with `<nick>-new.json .operations[]`:

- Op present in `.operations[]` → run Mode-B on it.
- Op **absent** from `.operations[]` → the op was renamed or removed. Pick the closest rename candidate (Levenshtein-close or same semantic role — e.g. S3 8.x: `createObject` → `putObject`, `readObject` → `getObject`) and run Mode-B on the **candidate**. Log the guessed rename in `tmp/connector-metadata/<nick>-op-renames.json` so Step 12's plan enumerates it explicitly. Never silently skip an op — the flow XML still calls it. A Mode-B call that returns non-zero or empty is itself a strong rename signal (the op likely doesn't exist under that name) — cross-check against `.operations[]` and re-run on the candidate.

**You do not build the routine Mode-B / Mode-C calls by hand.** `describe_missing.mjs --phase bc` (below) works out every call from Mode-A and the usage files and runs them. The runner never guesses renames: for an op absent from Mode-A, run Mode-B yourself on the rename candidate (rule above). The same single-call form serves a one-off describe (Step 16 class 6); `describe_connector.mjs` takes flags, not positional args: Mode-B `<nick>-new --type operation|source --name <name>`; Mode-C `<nick>-new --type connection-provider --name <provider> --config-name <config>`.

**Why Mode-C exists, and the `--name` / `--config-name` discipline (BLOCKER).** The connection element inside `<prefix:config>` (e.g. `<s3:basic-connection>`, `<jms:active-mq-connection>`) can't be derived from the summary — Mode-A reports only the provider's SDK identifier, not its DSL element name. **`--config-name` and `--name` are the connector's SDK-side identifiers, taken from Mode-A `<nick>-new.json`, NEVER from the flow XML:**

- `--config-name` ← `.configs[].name` (single lower-case word — usually literally `"config"` or `"listenerConfig"`)
- `--name` ← `.configs[].connectionProviders[]` entry (single lower-case word — e.g. `"oracle"`, `"connection"`, `"active-mq"`, `"listener"`)

Do NOT pass: the user's XML config identifier (`Warehouse_DB_Config` — those go in `config-ref` at call sites); the OLD DSL provider element name (`basic-connection`, `oracle-connection` — those are what Mode-C **returns** in `.elementName`, not what you send); or anything from `tmp/connector-usage/<nick>.json` `configs_used[]` / `config_providers_used[]` (those are populated from OLD flow XML). **Mode-C output shape** — each `tmp/connector-metadata/<nick>-new-<config>-<provider>.json` contains:

- `.elementName` — the config element name (e.g. `sfdc-config`)
- `.connectionProviders[]` — the connection providers on this config, each with `elementName` (e.g. `basic-connection`), `attributes[]`, and `childElements[]`

Use the `elementName` from this Mode-C file when writing the connection-element rewrite — do not guess from the SDK provider name, and do not read `.elementName` from Mode-A (it isn't there).

**Mandatory fan-out — Mode-B for every USED op / source, Mode-C for every provider the app USES, NO exceptions.** Mode-B is driven by `tmp/connector-usage/<nick>.json`. Mode-C is driven by the providers in `config_providers_used` matched against Mode-A `.configs[].connectionProviders[]` (case- and punctuation-insensitive; an element that extends a provider id counts, e.g. http `listenerConnection` ↔ provider `listener`). The sibling providers are only there for the provider-rename check below, and a used provider whose Mode-C `elementName` equals the element the flows already use proves there is no rename, so they are skipped (Kafka producer-only app: 1 file, not 14). **The runner widens automatically — never trim it by hand:** when a used provider's `elementName` differs from the flows' element, it describes every provider of that config (a second pass), and when any `config_providers_used` entry matches no Mode-A provider (a removed or renamed provider element) or the list is empty, or the flows declare a config (`config_elems_used`) none of whose providers matched (an implicit connection), it describes every (config, provider) pair as before. Do not "sample one op per connector". Skipping the fan-out leaves Step 12 blind on attribute renames and required-attribute additions; Step 16's retry loop then burns its whole budget guessing.

Run the runner once, after enumeration has written every `tmp/connector-usage/*.json` and Mode-A exists for each used connector:

```bash
node <skill-dir>/scripts/describe_missing.mjs --phase bc
```

It computes the expected files with the same code the coverage gate uses (`lib/metadata-coverage.mjs`), so what it writes is exactly what the gate checks. It skips `not_in_use` connectors and any file that already parses as JSON, runs the rest through a capped pool, and retries failures once serially. Ops or sources in the usage file that are absent from Mode-A are reported as WARN (renamed or removed): follow the rename rule above and record the candidate in `<nick>-op-renames.json`. Exit 0 means every expected file is present; exit 1 means some calls still failed (see `tmp/describe-logs/`) or, with no log, that `MISSING` rows remain after the last pass (re-run `--phase bc`); exit 2 means a prerequisite is missing (no usage files, or a connector with no parseable Mode-A: re-run Step 7a for it).

**Post-condition (self-check) — must pass before Step 7 declares "done".** Do not defer this to Step 11.5:

```bash
node <skill-dir>/scripts/verify_metadata_coverage.mjs || { echo "❌ Mode-B/C fan-out incomplete — run describe_missing.mjs --phase bc again until coverage passes"; exit 1; }
```

If `verify_metadata_coverage.mjs` prints FAIL rows, run `describe_missing.mjs --phase bc` again. It only re-invokes describe for files that are missing.

**After Mode-B / Mode-C complete**, run these mandatory diffs (they feed Step 12's Phase-C completeness checklist):

- Mode-B `.attributes[].attributeName` (NOT `.name`) vs `usage.usage_sites[].attributes_set` keys → attribute renames
- `usage.errorTypes_caught[]` vs Mode-B `.errorTypes[]` ∪ Mode-A `.errorTypes[]` → error-type renames (**mandatory**, not opportunistic — deferring these to build-time self-correction consumes retry budget)
- **Mode-C `.connectionProviders[].elementName` (the set the runner and gate require, see the fan-out above) vs the OLD flow's `<prefix:config>` connection-element local-name → provider-element rename.** This is the provider element's OWN name changing, not its child-tree — the child-tree bullet below yields zero residue when the provider's children are unchanged, so it will NOT catch this. Test = **set membership after case-normalizing** (Mode-C `elementName` is kebab-case, `usage.config_providers_used[]` is camelCase — fold both to one form before comparing, else a connector that did NOT rename false-positives): if the OLD local-name is **absent from the union of the NEW `elementName`s on disk** for that connector (the runner has already described every provider of any config whose used provider's `elementName` differs from the old name, so the union is complete exactly when it matters), the provider was renamed → plan the `<prefix:config>` child rewrite to the surviving element. A missed provider rename is a guaranteed `process-classes` XSD failure.
- Mode-C child-tree diff — **recursive**, at BOTH scopes:
  - `.childElements[]` (config-level, walked recursively into every nested `.childElements[]` / `.containedElements[]`) vs OLD flow config-child tree
  - `.connectionProviders[].childElements[]` (provider-level, walked recursively) vs OLD flow provider-child tree
  Catches reparenting between config ↔ provider (e.g. `mule-db-connector` 1.16.x moves `<db:pooling-profile>` from `<db:config>` child to `<db:oracle-connection>` child) AND catches nested-structure diffs like `<vm:queues><vm:queue …/></vm:queues>` where the whole subtree lives under a config-level child, not a provider. Do not stop at the top-level names — a rename or restructure two levels deep will be missed.

Every diff residue MUST appear in Step 12's plan (`tmp/upgrade-plan.md`) as an explicit per-symbol edit.

- Describe connector operations for version changes
- Identify changes to operations, configs, error types
- Flag impacts on flows and configuration components

---

## Step 8: Check Custom Java Compatibility

> If timing mode is on, first run: `node <skill-dir>/scripts/step_timer.mjs mark 8`

**No scripts, and nothing deterministic here.** Unlike the connector steps (Mode-A/B/C metadata → mechanical per-symbol rewrites) or even DataWeave (Step 9's fixed pattern catalog), custom Java in a Mule app has **no machine-readable contract and no canonical fix**. There is no describe, no XSD, no `tmp/*.json` to diff against. The agent reads the app's own Java **source** directly at plan-synthesis time (Step 12) with the `Read` tool and reasons about each site using its own knowledge of the Java migration. The bar for this step is **functional correctness**: an upgraded app that invokes custom Java classes must still compile *and* behave the same at runtime — not merely produce a green `mvn package`.

**Run this step only when the upgrade crosses a Java version boundary — the one deterministic gate here. Run this gate FIRST, before reading any app file:**

```bash
node <skill-dir>/scripts/java_boundary.mjs .
```

It compares `java.from` and `java.to` in `tmp/upgrade-targets.json`, writes `tmp/java-boundary.json` and prints `verdict=skip|run|unknown`:

- **`skip`** (`targetJava == currentJava`, e.g. a Mule-runtime-only bump that keeps the app on the same Java) → **no Java version boundary is crossed, so no version-introduced breaking changes are possible.** Record "skipped — Java unchanged (`<currentJava>` → `<targetJava>`)" for the plan and move on. **Run no other Step 8 command**: do not read `src/main/java`, Spring bean files, `log4j2.xml` or flow XML, and do not run the `find`/`grep` below. Connector and Spring-module version risks are not Java risks; they come from the Step 7 metadata and belong in the plan's Known risks (Step 12), not here. (This skill never downgrades; a lower target also reports `skip`.)
- **`run`** (`targetJava > currentJava`) → do the FIX/FLAG analysis below.
- **`unknown`** (a version missing from `tmp/upgrade-targets.json`) → treat as `run`.

**Flag only what actually changes between `currentJava` and `targetJava`.** Each breakage below is anchored to the Java version that introduced it — flag a hit only when that version falls **inside the source→target span**. This self-gates for any span without a hardcoded ceiling: an 8→17 move crosses the Java 11 removals *and* the 16/17 encapsulation; an 11→17 move only the latter; and a change introduced *above* `targetJava` (e.g. the UTF-8-default flip at Java 18) is out of span and must not be flagged. Don't chase generic "behavior might drift" concerns that aren't tied to a concrete removed/encapsulated/deprecated API at a known version.

**Why a green build is not enough here.** Only the source-compile surfaces (below) are caught by `mvn`. The majority of custom-Java breakage — reflection blocked by module encapsulation, a Spring bean that fails to instantiate, a serialization graph that no longer round-trips, a security provider that was removed — surfaces **only at deploy/runtime**, which a `-DskipTests` build never exercises. So this step splits into two dispositions:

- **Fix** — surfaces the agent can read and rewrite. Propose the concrete edit in the plan.
- **Flag** — runtime-only surfaces the skill can neither verify nor safely auto-edit. Record them as operator-attention items so the user knows, at the approval gate, that build-success does not prove these are safe.

**Scope — the app's own source and flow touchpoints, never opaque jars.** The opaque `customLibraries[]` jars from Step 5 are pre-compiled binaries the skill can't read or fix; they already have their own operator-confirmation path (Step 5a → plan §Custom / non-connector libraries → Step 12.4). Do **not** re-examine or make compatibility claims about them here.

First, find what exists. If there is no custom Java source and no `<java:*>` / `java!` / `<spring:bean>` usage, this step is a no-op — record "none — no custom Java in app" for the plan and continue:

```bash
find src/main/java src/test/java -name '*.java' 2>/dev/null
grep -rlE '<java:(invoke|new|invoke-static)|java!|<spring:bean' src/main/mule src/main/resources 2>/dev/null
```

### 8a. FIX surfaces — read the source and propose edits

Read every `.java` under `src/main/java/**` and `src/test/java/**` (test Java breaks the Step 17 MUnit run just as surely as main Java breaks the Step 16 build), plus the classes reached from flows via `<java:invoke>` / `<java:new>` / `<java:invoke-static>` and from DataWeave `java!` callouts into app classes. The three that actually bite a Mule app — each flagged only if its version falls inside the `currentJava`→`targetJava` span:

1. **Removed JDK / Java EE modules (JEP 320, gone in Java 11)** — `import javax.xml.bind.*` (JAXB), `javax.xml.ws.*`/`javax.jws.*` (JAX-WS), `javax.activation.*`, `javax.annotation.*`, `javax.xml.soap.*`, `javax.transaction.*`, CORBA (`org.omg.*`). Compiles on 8, fails on 11+ with `package … does not exist`. Fix = add the standalone `jakarta.*` dependency (or migrate the namespace). **Record the exact coordinate in the plan — the dependency add is a Step 15.4 edit.**
2. **Restricted JDK internals (JEP 396/403, encapsulated in Java 16/17)** — `sun.*`, `com.sun.*` internal, `jdk.internal.*` (`sun.misc.Unsafe`, `BASE64Encoder`, `sun.security.*`). May compile but throw `InaccessibleObjectException` at runtime. Prefer the public replacement (`BASE64Encoder` → `java.util.Base64`, `Unsafe` → `VarHandle`); only when none exists, record the `--add-opens`/`--add-exports` (runtime config, not `pom.xml`).
3. **Locale default (JEP 252, Java 9+)** — `SimpleDateFormat` / `DateTimeFormatter` / `NumberFormat` **without an explicit `Locale`** picks up CLDR data; month/day names and separators drift. Pin the `Locale`. (The related UTF-8-default flip, JEP 400, lands at Java 18 — flag it only if `targetJava >= 18`.)
4. **Removed / deprecated-for-removal methods** — `Class.newInstance()` → `getDeclaredConstructor().newInstance()`; boxed-primitive constructors `new Integer(…)` → `Integer.valueOf(…)`; `Thread.stop`/`Thread.destroy`, `Runtime`/`System.runFinalizersOnExit()`, and the removed `SecurityManager.check*` variants → the documented replacement. Most of these compile-warn rather than hard-fail at ≤17, so rank them below (1)/(2); still record them.

This is a **memory aid, not an allow-list** — reason about *any* API the file uses that changed between source and target Java, not only the four above. For each hit, record in Step 12's plan: **`file:line`** · **the problematic line** · **category (removed package / restricted internal / deprecated method / locale)** · **proposed fix**. Never claim "no custom-Java impact" without having read the files the `find`/`grep` above turned up.

### 8b. FLAG surfaces — runtime-only, operator must confirm

These involve custom Java but fail (if they fail) only when the app deploys or runs — a compile-clean, `-DskipTests` build will not catch them, and the skill has no way to verify them. Record each occurrence as a **Known risk / operator-attention** bullet in the plan, with the `file:line` and why it might break — do **not** auto-edit:

- **Reflection into JDK modules** — `setAccessible(true)` on `java.*` members, cross-module `Field`/`Method` access: throws `InaccessibleObjectException` at runtime on Java 16/17+ even though it compiles. Note the `--add-opens` / `--add-exports` the app would need (these belong in the app's launch/runtime config, not `pom.xml`).
- **Spring beans instantiated by class** — `<spring:bean class="…">` in `src/main/resources/**` and imported bean files: the class must load and construct on the target Java; a constructor that trips an 8a pattern fails at context startup.
- **Serializable state crossing a boundary** — objects persisted to Object Store, put on a VM queue, or replicated in a cluster: a serialization graph referencing removed `javax.*` types, or a changed `serialVersionUID`, breaks deserialization of already-persisted data after the upgrade.
- **Custom security / crypto / TLS Java** — a custom `java.security.Provider`, hardcoded algorithm/provider names, custom `KeyStore`/`TrustManager`: Java 17 removed and re-ordered providers and disabled weak algorithms; behavior can change silently.
- **Custom logging appenders** — a Java `log4j2` appender class referenced from `log4j2.xml`: compiled against the old Java, loaded at startup.

This step is **discovery only** — read and flag, but make **no edits** (Phase 1 writes nothing to project files). 8a findings become the plan's "Custom Java downstream impact" section; 8b findings fold into the plan's "Known risks / operator-attention items" section. The actual 8a source rewrites and dependency additions happen in Step 15.4; 8b items are surfaced to the operator at the Step 12.4 gate.

- Identify custom Java in the app (`src/main/java`, `src/test/java`, `<java:*>` flow calls, `java!`, Spring beans)
- Flag potential Java version incompatibilities against the target Java — fix the readable source, flag the runtime-only surfaces

---

## Step 9: Check DataWeave Compatibility

> If timing mode is on, first run: `node <skill-dir>/scripts/step_timer.mjs mark 9`

**No scripts for this step.** The agent reads DW sources directly at plan-synthesis time (Step 12) using the `Read` tool. Compare symbols against Mode-B `.output*` keys from `tmp/connector-metadata/<nick>-new-<op>.json`:

- Symbols present in Mode-B → no change
- Symbols absent, sibling present → propose a rewrite in the plan
- Symbols absent AND Mode-B has NO `.output*` keys → mark as `SITE FLAGGED FOR OPERATOR`

Sources to read:
- Every `<ee:transform>` block under `src/main/mule/**/*.xml`
- Every inline `#[...]` expression under `src/main/mule/**/*.xml`

**Java 17 upgrade patterns — check every DW file (inline + `.dwl` under `src/main/resources/**`) for these eight, and add each hit to the plan under "DataWeave downstream impact":**

1. **`as Number` / `as Integer` on external strings** — Java 17's `NumberFormat` rejects thousands separators and whitespace that Java 8 tolerated. Wrap with a `sanitizeNumeric()` helper (strip `,` and trim) before the cast.
2. **`sizeOf(x as Object)` / `keysOf(x as Object)` / any `as Object` on a Map or Array** — the `as Object` cast used to opaque-wrap the value; Java 17 + newer DW rejects it. Drop the cast.
3. **`now() + <Number>` / `<DateTime> + <Number>`** — implicit Number→Period coercion is gone. Convert to an explicit period literal, e.g. `now() + |P7D|` or `now() + |PT1H|`.
4. **`formatDate(x, pattern)` / `parseDate(s, pattern)` without `{locale: ...}`** — JEP 252 flipped the default locale provider to CLDR; month/day names drift. Add `{locale: "en-US"}` (or the app's canonical locale) explicitly.
5. **Hardcoded reliance on `Charset.defaultCharset()`** or reading/writing files without an explicit charset — JEP 400 flipped the JVM default to UTF-8. Pin the charset explicitly on every read/write.
6. **`dw::Runtime::run(..., engine: "javascript")` or any Nashorn callout** — JEP 372 removed Nashorn. Rewrite in native DW (`reduce`, `map`, etc.); if the logic genuinely needs a JVM callout, use `java!` and audit that path against pattern 7.
7. **`java!` prefix into `sun.*` / `jdk.internal.*` / any encapsulated JDK internals** — JEP 403 hard-blocks reflective access to JDK internals. Rewrite using DataWeave native representations (locale as `{language, country}` map, timezone as canonical ID string).
8. **Three-letter timezone identifiers** (`"PST"`, `"CST"`, `"EST"`, `"PST8PDT"`) — tzdb drift + ambiguous mappings. Replace with canonical IANA IDs (`"America/Los_Angeles"`, `"America/Chicago"`, `"America/New_York"`).

The model already knows the fix for each pattern from public Java-17 migration guides — you don't need a bundled scanner script. Read each DW source with the `Read` tool, apply the checklist inline, and record every hit as `file:line — pattern-N — proposed fix` in Step 12's plan.

The connector-specific coercion checks (`as Number` on a connector op's payload, `now() as String` for a connector attribute, `error.errorType.identifier` against Mode-B error catalog) also happen during this same read pass — no separate scan.

This step is **discovery only** — grep/read the DW sources, flag every mismatch, but make **no edits** here (Phase 1 writes nothing to project files). Findings roll into the plan's "DataWeave downstream impact" section, authored in Step 12; the actual DW rewrites happen in Step 15.

- Identify DataWeave scripts in flows
- Check for Java version incompatibilities
- Flag deprecated functions or syntax

---

## Step 10: Check MUnit Compatibility

> If timing mode is on, first run: `node <skill-dir>/scripts/step_timer.mjs mark 10`

**No scripts for this step.** The agent reads every `src/test/munit/**/*.xml` directly at plan-synthesis time (Step 12) using the `Read` tool. For each operation the plan will rewrite, flag:

- `<munit-tools:mock-when processor="<old-op>">` → rename plan entry
- `<munit-tools:then-return>` payload shapes → schema-mismatch flag
- `<munit-tools:assert-that>` reading op-response fields → cross-reference DW flags
- `<on-error-propagate type="...">` in MUnit error paths → apply error-type map from the plan

This step is **discovery only** — grep/read the tests and flag every mismatch, but make **no edits** here. Findings roll into the plan's "MUnit downstream impact" section, authored in Step 12. Actual test edits happen in Step 15 and are validated by Step 17 (`mvn test`).

- Identify MUnit test files
- Check for connector operation changes that impact tests
- Flag test configurations that need updates
- Identify mock/assertion changes needed

---

## Step 11: Get Plugin Versions

Resolve the target **Mule Maven Plugin (MMP)** and **MUnit** versions the upgraded app should adopt. Both follow the same two-part model: the **version** is resolved live (deterministic, never hardcoded); the **compatibility envelope** for that version is read from release notes.

**First, check whether the app uses MUnit at all** — an app with no MUnit has no MUnit version sites to bump and no MUnit envelope to check, so the MUnit lookups below are skipped for it (the MMP lookup and the MMP envelope check always run):

```bash
node <skill-dir>/scripts/detect_munit.mjs .
```

It prints `hasMunit=true|false` and writes `tmp/munit-presence.json`. `true` when the app pom or any local ancestor pom mentions a `munit*` artifact or `munit.*` property, or `src/test/munit` holds a suite. **`hasMunit=false` → skip the MUnit curl in 11a and the MUnit release-notes read in 11b (the MMP compatibility check in 11b still runs)**; record "MUnit: skipped — app has no MUnit" for the plan. Anything else → run Step 11 as written.

### 11a — Resolve the latest version (live, deterministic)

> If timing mode is on, first run: `node <skill-dir>/scripts/step_timer.mjs mark 11a`

Both plugins publish every release to Maven metadata, so the newest version is a deterministic lookup — take the `<release>` element (authoritative "latest published"; more reliable than `<latest>`, which can point at a snapshot/RC):

- **MMP** — `https://repository.mulesoft.org/nexus/content/repositories/releases/org/mule/tools/maven/mule-maven-plugin/maven-metadata.xml`
- **MUnit** — `https://repository.mulesoft.org/nexus/content/repositories/releases/com/mulesoft/munit/tools/munit-maven-plugin/maven-metadata.xml`

```bash
curl -s "<metadata-url>" | grep -oE '<release>[^<]+</release>' | sed -E 's/<\/?release>//g'
```

Keeping projects on the **latest** MMP/MUnit is the recommended strategy.

**Write both resolved versions back into `tmp/upgrade-targets.json`.** Step 14's `apply_runtime_bump.mjs` reads `.muleMavenPlugin.to` to bump `<mule.maven.plugin.version>` and `.munit.to` to bump every MUnit version site (the `<munit.version>` property, the `munit-maven-plugin` plugin block, and the `munit-runner` / `munit-tools` dependencies) — set them here so the bumps use the live latest, never a hardcoded pin. **Reuse the values Step 3c already resolved** (`tmp/latest-mmp.txt`, `tmp/latest-munit.txt`) when present — Step 3c only fetches MMP for 3.x apps and MUnit for 2.x apps, so fall back to a fresh fetch when a cache is absent (the app was already on 4.x MMP / 3.x MUnit):

```bash
MMP=$(cat tmp/latest-mmp.txt 2>/dev/null)
[ -z "$MMP" ] && MMP=$(curl -s "https://repository.mulesoft.org/nexus/content/repositories/releases/org/mule/tools/maven/mule-maven-plugin/maven-metadata.xml" | grep -oE '<release>[^<]+</release>' | sed -E 's/<\/?release>//g')
MUNIT=$(cat tmp/latest-munit.txt 2>/dev/null)
[ -z "$MUNIT" ] && MUNIT=$(curl -s "https://repository.mulesoft.org/nexus/content/repositories/releases/com/mulesoft/munit/tools/munit-maven-plugin/maven-metadata.xml" | grep -oE '<release>[^<]+</release>' | sed -E 's/<\/?release>//g')
tmp=$(mktemp); jq --arg m "$MMP" --arg u "$MUNIT" '.muleMavenPlugin = {to: $m} | .munit = {to: $u}' tmp/upgrade-targets.json > "$tmp" && mv "$tmp" tmp/upgrade-targets.json
```

**`hasMunit=false`:** run only the two `MMP` lines (no `MUNIT` lines) and record the skip instead of a version, so `apply_runtime_bump.mjs` does not warn about a missing `munit.to`:

```bash
tmp=$(mktemp); jq --arg m "$MMP" '.muleMavenPlugin = {to: $m} | .munit = {to: null, skipped: true}' tmp/upgrade-targets.json > "$tmp" && mv "$tmp" tmp/upgrade-targets.json
```

### 11b — Determine that version's Java / Maven / Mule compatibility

> If timing mode is on, first run: `node <skill-dir>/scripts/step_timer.mjs mark 11b`

<!--
  KNOWN LIMITATION — no API / machine-readable compat source (verified 2026-08). Maven
  metadata and the plugin POM give the version + compile floor only, not the
  supported Java/Maven/Mule envelope. Release notes are the only authoritative source.
-->

**When `hasMunit=false`, skip only the MUnit release-notes read below** (see the check at the top of Step 11); the MMP release-notes read and the envelope confirmation at the end still apply. Because there is **no API for it today**, the agent reads compatibility from the release-notes pages. These are stable, human-navigable, and self-linking — **do not construct version-specific URLs**; the index page lists every version as a hyperlink, so follow the link it gives you:

- **MMP index:** `https://docs.mulesoft.com/release-notes/mule-maven-plugin/mule-maven-plugin-release-notes` — lists each `Mule Maven Plugin <x.y.z> Release Notes` link (and marks deprecated ones). Follow the link for the MMP version resolved in 11a; **skip any entry tagged "Deprecated."** Read its *Hardware and Software Requirements* for: supported **Java** versions and supported **Maven** range.
- **MUnit index:** `https://docs.mulesoft.com/release-notes/munit/munit-release-notes` — lists each `MUnit <x.y.z> Release Notes` link (and marks deprecated ones). Follow the link for the MUnit version resolved in 11a; **skip any entry tagged "Deprecated."** Read its *Compatibility* table for: supported **OpenJDK** versions, supported **Maven** range, supported **Mule runtime** range.
- If the version resolved in 11a has **no page in the index yet** (published to Maven before its release notes), use the newest non-deprecated page that is older than it and say so in the plan.

**Shape-sanity guard (the extraction is prose-read, so validate it).** After reading, confirm the extracted values are well-formed before trusting them: Java list is a non-empty subset of the known set (`8, 11, 17, 21, …`); Maven value is a valid range; Mule value is a valid version constraint. If the read comes back **empty or malformed**, do **not** guess or proceed — stop and surface it for the user to confirm.

**Reference values (verified against MUnit 3.7.7 / MMP 4.10.5 release notes, 2026-12 — a sanity check for the shape guard above, NOT a substitute for reading the resolved version's page):**

- MUnit 3.7.7 → OpenJDK **8, 11, 17, 21** · Maven **3.9.0–3.10.0** · Mule runtime **≥ 4.3**
- MMP 4.10.5 → Java **8, 11, 17, 21** · Maven **3.9.0–3.10.0**

If a release-notes read fails (page unreachable, or the shape guard rejects it), stop and surface it as above — do not fall back to these reference values silently.

Confirm the target Java and Mule (`.java.to` / `.mule.to` in `tmp/upgrade-targets.json`) fall inside the resolved envelope (the MMP envelope only, when MUnit was skipped). Record the resolved versions + compat for use by Step 12 (plan) and the Maven pre-req range check.

### 11c — Deployment-target runtime tags (detect only)

> If timing mode is on, first run: `node <skill-dir>/scripts/step_timer.mjs mark 11c`

`<app.runtime>` is what the app builds against; the runtime a **deployment asks for** is a separate `<muleVersion>` in each `mule-maven-plugin` deployment block (`runtimeFabricDeployment`, `cloudhub2Deployment`, `cloudHubDeployment`, …). Left stale, the upgraded app builds on the target but deploys onto the old runtime. Their formats differ per target and are partly unknowable offline, so the skill **never derives** a new value — it detects here, the operator supplies the value at Step 12.4, and Step 14 writes exactly that:

```bash
node <skill-dir>/scripts/detect_deployment_targets.mjs .
```

It writes `tmp/deployment-targets.json` and prints one line per tag plus `needsDecision=<n>`. **Exit 1** means a missing/invalid `tmp/upgrade-targets.json` (Step 6.5 hasn't written `.mule.to` / `.java.to`), a missing `pom.xml`, or a failed write — stop, fix the cause and re-run; if it still fails, tell the operator the deployment tags could not be checked and list that in the final summary (do not silently skip the step). Formats it recognizes (anything else is `unknown`, never edited):

- **CloudHub 2.0 / Runtime Fabric image tag** `M.m.p:BUILD[e][-javaNN]` — e.g. `4.9.24:18-java17` (LTS), `4.13.2:19e-java17` (Edge). `BUILD` is a per-patch image build number that **cannot be derived** — the operator must copy it from Runtime Manager. No `-javaNN` suffix and no `<javaVersion>` element means Java 8. A **bare** `M.m.p` on these targets defaults to Java 8 unless `<javaVersion>` is set (the skill checks the tag, `<javaVersion>` and the element only — it does not evaluate `<releaseChannel>`). A CloudHub 1.0 semantic tag on an RTF/CH2/ARM/standalone element is `stale` (those elements don't take it).
- **CloudHub 1.0 semantic** `M.m[-e]-javaNN` — e.g. `4.9-java17` (LTS), `4.9-e-java17` (Edge); floats to the latest patch of the line, so `4.9-java17` is already aligned with any `4.9.x` / Java 17 target.
- **Exact** `M.m.p`, and pre-4.5 **date-stamped** `M.m.p-YYYYMMDD`.
- `${app.runtime}` is aligned (Step 14 bumps the property), as is a `${x}` chain that ends there. `${app.runtime}:BUILD-javaNN` is checked as if it already carried the target version (aligned when the rest matches; the build number can't be verified). Any other `${prop}` is resolved against the pom's own properties (top level first, then the tag's own profile, following `${a}` → `${b}` chains; a write goes to the property that holds the literal, never an intermediate link, and to **every** definition of it — top level and each profile — since the active profile can't be known offline and a bump should leave all environments on the same version). One the pom doesn't define (parent POM, or CI / `-D` supplied) is `unresolved` — report it, never edit it.
- A tag asking for a runtime **newer** than the target (e.g. `4.9.24:18-java17` vs. target `4.9.22`) is `newer`: reported in the plan and as an INFO at Step 14, never prompted for (setting it would downgrade).
- **Known limitation:** only this `pom.xml` is scanned. Deployment blocks or properties defined in a `<parent>` POM are not (the script prints a `note:` when a `<parent>` exists) — check the parent's `mule-maven-plugin` configuration by hand.

Read-only: nothing is written to the pom here. `needsDecision=0` → Step 12.4's deployment question is skipped.

---

## Step 11.5: Verify Metadata Coverage (gate)

> If timing mode is on, first run: `node <skill-dir>/scripts/step_timer.mjs mark 11.5`

Run the coverage gate before touching Step 12. It cross-references every used op / source in `tmp/connector-usage/*.json`, and the (config, provider) pairs the app uses (plus every pair of a config whose used provider may have been renamed), against the Mode-A / Mode-B / Mode-C JSONs on disk and refuses to advance the plan if any required describe is missing.

```bash
node <skill-dir>/scripts/verify_metadata_coverage.mjs
```

Behavior:

- **FAIL** (exit 1) — a required Mode-B or Mode-C JSON is missing on disk for an op/provider that IS present in Mode-A. Run `node <skill-dir>/scripts/describe_missing.mjs --phase bc` to describe the missing files, then re-run this gate.
- **WARN** — an op/provider appears in `usage_sites` but is NOT in Mode-A `.operations[]` / `.configs[].connectionProviders[]`. Usually a rename or removal; Step 7 should have written `<nick>-op-renames.json` with the candidate. Non-fatal by default — pass `--strict` to fail on WARN rows too.
- **INFO** — the connector is `not_in_use`, OR a config has zero declared providers in Mode-A (D7 fallback). Phase C consumes Mode-A `.configs[]` directly for the empty-provider case; no Mode-C is required.

Do not proceed to Step 12 until this gate exits 0. A blind plan built on a missing per-op describe silently ships a "no rewrites needed" verdict for whatever the missing JSON would have revealed.

---

## Step 12: Present Plan & Get Approval

This is the plan-authoring step and the hard approval gate. No CLI calls, no scripts — the LLM reads the metadata + usage JSON already on disk and writes an explicit, **mechanical, per-symbol** change list to `tmp/upgrade-plan.md`. Everything Execution will do to the project must appear in this file so the user can approve or reject each edit before it touches the working tree. The plan MUST describe **exactly which `file:line` changes to what** — never intent ("update the s3 operations").

Concrete flow for this step:

### 12.0 Cross-check discovery against Maven (soft gate)

> If timing mode is on, first run: `node <skill-dir>/scripts/step_timer.mjs mark 12.0`

Before authoring the plan, confirm the static POM walk (Step 5) discovered the **right current versions** by asking Maven what each connector actually resolves to. The walk is deliberately local — it does **not** follow `<scope>import</scope>` BOMs or transitive pulls — so a connector whose real version lives in an imported BOM can be silently mislabeled (right value, wrong owner), and a Step 14 edit to the discovered site would then no-op. `mvn dependency:tree` is the one authority on the *resolved value*; this check diffs it against `connectors.json`.

```bash
# Reads tmp/connectors.json; runs `mvn dependency:tree` scoped to the connector GAVs.
# Piggybacks on the warm Maven state from the Step 3 baseline build.
node <skill-dir>/scripts/verify_dependency_tree.mjs . --against=existing
```

Exit codes: **0** every connector resolves to the discovered version (proceed); **1** operational error (Maven missing / tree build failed / `connectors.json` unreadable) — resolve it, this is a real stop (if `authFailureSuspected` or `networkTimeoutSuspected` is `true`, handle it as the script table describes); **2** one or more mismatches. This gate is **SOFT** — a mismatch does **not** halt the workflow, because nothing has been written yet. Instead:

- Read `tmp/dep-tree-verify-existing.json`. For each entry in `mismatches[]` (our value ≠ Maven's) and `resolvedOnlyByTree[]` (we couldn't resolve it locally but Maven did — the source is outside the editable local chain), record the connector, our discovered value/owner, Maven's resolved value, and the `likelyCause` (imported BOM / transitive / stale `~/.m2`).
- Fold each into the plan's **Known risks / operator-attention items** section as an explicit line, and annotate the affected connector's **Owned by** cell with `— Maven resolves from outside the local chain (see risks)`. This tells the operator, at the approval gate, that a Step 14/18 edit to the discovered site may not take.
- Do **not** auto-proceed past a mismatch silently: the operator decides at the Step 12.4 gate whether the discrepancy is acceptable (e.g. an intentionally BOM-managed connector) or a blocker.

Entries in `missingFromTree[]` (declared but pruned from the resolved tree — e.g. provided by the runtime) are informational; note them only if they concern a connector the plan intends to bump.

### 12.1 Completeness checklist (run BEFORE authoring the plan)

> If timing mode is on, first run: `node <skill-dir>/scripts/step_timer.mjs mark 12.1`

Every connector must have all four artifacts on disk, fully cross-checked against usage, before a plan is presented:

- [ ] `tmp/connector-choices/<nick>-new.json` — drafted GAV
- [ ] `tmp/connector-metadata/<nick>-new.json` — Mode-A summary
- [ ] `tmp/connector-metadata/<nick>-new-<op>.json` — Mode-B per-op **for every op in `usage.operations_used[]` that intersects `new.operations[]`**
- [ ] `tmp/connector-metadata/<nick>-new-<config>-<provider>.json` — Mode-C **for each (config, provider) pair the app uses** (plus all pairs of a config when the used provider's `elementName` changed; all pairs when usage cannot be mapped)
- [ ] Every file flagged by the Step 3.5 hygiene scan is enumerated in the plan's §Flow-XML hygiene section (or the scan was clean and the section says so)

Step 11.5's `verify_metadata_coverage.mjs` gate already ran the mechanical version of this presence check; if it exited 0 the artifacts are all present. If any artifact is missing, loop back to Step 5/6/7 and do **not** present a partial plan. Step 7's mandatory diffs (attribute-rename, error-type, provider-element set-membership, recursive child-tree) must already be complete — this checklist confirms their residues all landed as plan bullets below. **If any diff surfaces a symbol the plan does not enumerate, that plan is incomplete — go back to Step 7, re-describe, and re-synthesize.** "Build breaks after the skill claims success" is almost always metadata-present-but-ignored.

### 12.2 Resolve renames from the data you already have

> If timing mode is on, first run: `node <skill-dir>/scripts/step_timer.mjs mark 12.2`

**Do not defer to Step 16.** Every WARN row emitted by Step 11.5 is a rename signal (`WARN <nick>/<op-or-provider> — not in Mode-A ...`). For each WARN:
   - **Op renames**: cross-reference `tmp/connector-metadata/<nick>-new.json` `.operations[]` (all new op names). Pick the semantically closest match to the old op name and confirm by reading its Mode-B `tmp/connector-metadata/<nick>-new-<newOp>.json` `.attributes[]` — does the new op accept the attributes the flow XML sets on the old element? If yes, encode the rewrite as a plan bullet: `Rewrite <ns>:<oldOp> → <ns>:<newOp>` with attribute deltas listed inline (renamed, removed, newly-required).
   - **Provider renames**: cross-reference Mode-A `.configs[].connectionProviders[]` (all new provider names for that config) and read the Mode-C describe `tmp/connector-metadata/<nick>-new-<config>-<newProvider>.json` for each candidate. Pick the new provider whose attributes best cover what the flow XML sets on the old provider element (grep the flow XML: `grep -c 'ns:oldProvider' src/main/mule/*.xml` and then list its attributes). Emit `Rewrite <ns>:<oldProvider> → <ns>:<newProvider>` with attribute deltas.
   - The LLM already has every input needed — old names (from `tmp/connector-usage/<nick>.json` `.config_providers_used[]` / `.operations_used[]`), new names (from Mode-A `.operations[]` / Mode-A `.configs[].connectionProviders[]`), and per-target attribute shape (from Mode-B / Mode-C JSONs). No new script, no new AskUserQuestion — just synthesize the rename bullets into `tmp/upgrade-plan.md` before presenting it. Halt via `AskUserQuestion` only if a match is genuinely ambiguous (2+ new candidates with equal attribute coverage).
   - **Required-attribute additions** — beyond renames, diff each used op / provider / config's Mode-B/Mode-C `.attributes[]` where `required: true` against the attributes actually set on the corresponding element in flow XML. For every new-required attribute not present in the current flow XML:
     - If `.default` is set → emit `Add <ns>:<element> @<attr>="<default>"` (Example: crypto 2.x `<crypto:jce-config>` now requires `type` with `.default = "JCEKS"` → plan bullet `Add crypto:jce-config @type="JCEKS"`).
     - Else if `.type == "enum"` → pick `.values[0]` and note it in the bullet as `(picked first enum value; verify)`.
     - Else → surface as an `AskUserQuestion` bullet (`Connector <nick> op/provider <name> requires new attribute <attr> (<type>) — please supply a value`) before finalizing the plan.
   - This catches the "XSD says attribute X is required and you didn't set it" class of failure at plan time using Mode-B/C data you already fetched, instead of letting Step 16 burn retries reverse-engineering enum values from mvn error text.

### 12.3 Author `tmp/upgrade-plan.md`

> If timing mode is on, first run: `node <skill-dir>/scripts/step_timer.mjs mark 12.3`

Write `tmp/upgrade-plan.md` with the rename bullets from 12.2 folded in. Plan **inputs** (all already on disk): `tmp/upgrade-targets.json` (from/to for mule, java, connectors), `tmp/connector-metadata/<nick>-new.json` (Mode-A), `…-new-<op>.json` (Mode-B, with `attributes[]`, `childElements[]`, `errorTypes[]`, `.output*`), `…-new-<config>-<provider>.json` (Mode-C), `tmp/connector-usage/<nick>.json` (usage sites, `attributes_set`, errorTypes caught/raised, `namespace_prefix_changed`). Every section MUST cite the specific JSON file(s) it derives from — reviewers verify a plan by cross-checking citations.

```markdown
# Upgrade Plan — <project-name>

## Targets
- Mule runtime: <from> → <to>
- Java: <from> → <to>

### Connectors

**Connectors (<N>)** — recommended to move to the **latest version supporting Java <targetJava> + Mule <targetMule>**.

| Connector | Current version and Java compatibility | Updated version | Owned by | Notes |
|---|---|---|---|---|
| <name> | <currentVersion> — Java <supportedJava…> | <targetVersion> | <owner> | <note> |

Render this as a single table — one row per connector. **Sort rows so any with a non-`—` Note float to the top.** Column sources (all already on disk — cite, never invent):

- **Connector** — the human-readable connector name (not the internal `<nick>`).
- **Current version and Java compatibility** — `<currentVersion>` + its Java window from `connector-java-compat.json .connectors[].supportedJava` (Step 5b). Keep the version and its Java window in this one column — the Java window is an attribute of that version. Bold `Java 8 only` when `supportedJava == [8]` (no fallback). When `currentVersionDelisted: true`, `supportedJava` is empty — show `<currentVersion> — delisted from Exchange` instead of a blank Java window.
- **Updated version** — `targetVersion` from `target-connectors.json` (Step 6): the latest version supporting **both** the target Java and target Mule. When `changed: false` (current already IS the latest compatible), show the same version and set the Note to `already latest compatible — no change`.
- **Owned by** — provenance from `connectors.json` (Step 5). Key off `resolvedFrom`: `child` → **child**; `parent` → **parent**; `ancestor` → **grandparent+** — **except** when `versionManagedIn` names a POM other than the child's own `pom.xml`: a version-less dependency whose version is managed in an ancestor's `<dependencyManagement>` can report `resolvedFrom: "child"` (the dependency is declared in the child) while the **version** is owned by the POM in `versionManagedIn`, so label it by that POM (`parent` / `grandparent`), not `child`. When `versionManagedIn` is the child's own `pom.xml` (the child manages its own versions), the owner really is `child`. When a `${property}` the version uses is defined in a POM higher still, the plan's "Parent-POM forks" section names that POM (see there). When `versionManagedIn` is present (the `<dependencyManagement>` case), append its basename so the operator sees the exact owning POM — e.g. `parent (parent/pom.xml)`; for a version inherited inline from an ancestor's `<dependencies>`, `versionManagedIn` is null, so just show `parent` / `grandparent`. A non-`child` owner is where the bump will actually be **written**: Step 14's `apply_parent_pom_fork.mjs --phase=edit` writes the new versions into a local copy of that ancestor (fork mode) or into the ancestor in place (direct mode) — rather than editing the child. Surfacing it here lets the operator see, at the approval gate, exactly which shared POMs the upgrade will copy or edit.
- **Notes** — derived deterministically from data already on disk; **never** free-text impression. Empty → `—`. Compose from:
  - MAJOR bump — `major(targetVersion) != major(currentVersion)` (semver on `target-connectors.json`).
  - prefix `<from>` → `<to>` — `usage.namespace_prefix_changed` (Step 7b).
  - operation / config / error-type change — the connector has ≥1 rewrite bullet in the §Operations / §Configs / §error-type sections below (Step 7 diffs).
  - `current is Java 8 only` — `supportedJava == [8]`.
  - `custom — verify manually` — connector was unverifiable on Exchange (custom/private).
  - `current version delisted from Exchange` — `currentVersionDelisted: true` (current Java compat unverified; target resolved from the newest available version).
  - `already latest compatible — no change` — `changed: false`.

**Do NOT repeat the target-Java window per row** (it is constant — every Updated version supports the target by construction; the header states this once). **A `—` Note is only trustworthy after the Step 11.5 coverage gate passed** — it means Step 7's diffs came back empty, not that analysis was skipped.

## Namespace prefix changes
- <nick>: <old-prefix> → <new-prefix>   (source: usage.namespace_prefix_changed)

## Operations
For each op the flow uses:

### <op-name> (op_OLD → op_NEW)
- Kind: straight-match | rename | true-removal
- Sources: usage.operations_used[], per-op JSON (<nick>-new-<op>.json)
- Sites (from usage.usage_sites[]):
  - <file>:<line>   attributes_set: [a="…", b="…"]
- Per-site edit contract:
  - Element rename: <old-prefix>:<old-op> → <new-prefix>:<new-op>
  - Attribute renames:
    - `bucketName` → `bucket`
    - `content`    → PROMOTE TO CHILD ELEMENT `<s3:content>#[payload]</s3:content>`
      (source: <nick>-new-<op>.json .childElements[])
  - Removed attributes:
    - `useVersioning` — dropped
  - New required attributes/children:
    - <name> (required=true, defaultValue=<x>) — insert with default
- Error-type mapping (per-op):
  - S3:BUCKET_NOT_FOUND → S3:NO_SUCH_BUCKET   (source: <nick>-new-<op>.json .errorTypes[])

## Configs / connection providers
For each (config, provider) pair the flow uses (Mode-C exists for each of them; the unused providers are described only when a rename is possible):

### <config-nick> (<config-name>, provider <provider-name>)
- Sources: <nick>-new-<config>-<provider>.json
- Config element:  <old-prefix>:<old-config-element> → <new-prefix>:<.elementName>
- Connection element:  <old-prefix>:<old-connection-element> → <new-prefix>:<.connectionProviders[…].elementName>
- Attribute renames (on the connection element)
- Removed connection attributes / Added required connection attributes-children
- Sites (from usage.usage_sites[])

## Connector-wide error type renames
Enumerated from <nick>-new.json .errorTypes[] (OLD types from usage.errorTypes_caught[] / errorTypes_raised[]):
- <OLD_TYPE> → <NEW_TYPE>
  - **Catch sites (where the edit actually happens):** grep the flow XML for the OLD type — `grep -rn 'type="<OLD_TYPE>"' src/main/mule/*.xml` — and list **every** `<on-error-propagate type="…">` / `<on-error-continue type="…">` `<file>:<line>` that names it. These handler sites are what Step 15 edits, NOT the operation that *raises* the error. Citing only the raise-site (the `<prefix:op>` element) leaves the `on-error-*` handler untouched and the build fails at `process-classes` with `Could not find error '<OLD_TYPE>'`. Enumerate one bullet per catch site.

## DataWeave downstream impact
For every DW consumer that reads output from an op the plan will rewrite:
- Symbol list read from the op's response
- Diff against Mode-B .output* keys:
  - Present in Mode-B: no change
  - Absent, sibling present (probable rename): proposed rewrite (with source citation)
  - Absent AND Mode-B has NO .output* keys: SITE FLAGGED FOR OPERATOR

## Custom Java downstream impact
Findings from Step 8a (read from `src/main/java/**`, `src/test/java/**`, `<java:invoke>`/`<java:new>`/`<java:invoke-static>` targets, and `java!` callouts). One bullet per site the upgrade must edit for the app to compile/run on the target Java, in the format `file:line · problematic line · category · proposed fix`:
- `<file>:<line>` · `<verbatim problematic line>` · <category: removed package / restricted internal / deprecated method / locale> · <proposed fix> (e.g. `src/main/java/com/acme/XmlBinder.java:12 · import javax.xml.bind.*; · removed package (JEP 320, gone in Java 11) · add jakarta.xml.bind:jakarta.xml.bind-api:4.0.x + jaxb-runtime, or migrate to jakarta.*`)
- For any fix that adds a dependency, state the exact coordinate here — the add is applied in Step 15.4.
- (write "none — no custom Java source impact" if Step 8a found nothing; do NOT write this without having read the files `find`/`grep` surfaced)

Step 8b runtime-only surfaces (Spring beans, Serializable state, custom security/TLS, custom log4j appenders, JDK-module reflection) are NOT listed here — they go under §Known risks / operator-attention items because the skill can't verify them and a green build doesn't prove them safe.

## Parent-POM forks (shared ancestor edits)
The ancestor counterpart to the child edits below — lists exactly which shared POMs own a connector version the upgrade will change, and how they will be handled (Step 14). **Do NOT hand-derive this from `connectors.json` and do NOT recall owners from memory** — that is the class of error a free-authored list introduces (a connector reported under the wrong ancestor). Instead render it from the fork script's own owner→connector computation. Run its edit-phase dry-run once (writes nothing — it only reads Step 5's `connectors.json` and Step 6's `target-connectors.json`, both already on disk; no mode is needed yet — the operator picks it in 12.4):

```bash
node <skill-dir>/scripts/apply_parent_pom_fork.mjs . --phase=edit --dry-run >/dev/null
jq -r '.owners[] | "- `\(.pomPath)` (\(.artifactId)) owns: " + (.connectors | join(", ")) + (if .willEdit == false then " — declares the dependency only; its version is set in a POM above, so direct mode leaves this POM unchanged (fork mode still copies it)" else "" end)' tmp/parent-pom-edit-dryrun.json
```

Render **one bullet per `owners[]` entry, verbatim from that JSON** — `pomPath` is the owning POM, `connectors[]` are its `"<artifactId> -> <target>"` bumps. `willEdit: false` (direct mode and the mode-neutral dry-run only) marks an owner that merely declares a dependency whose version a POM above it manages: direct mode snapshots it but writes nothing to it, so never tell the operator it will be edited; the POM that really carries the version is the other `owners[]` entry or a `needsHigherEdit[]` bullet. Do not reassign, merge, or re-label owners; the script already resolved each connector to the POM that actually declares its version (walking `<dependencies>` and `<dependencyManagement>` across the full chain).
- `<pomPath>` (`<artifactId>`) owns: `<connectorA> -> <to>`, `<connectorB> -> <to>`, …
- (when `owners[]` is empty, write "none — every connector is child-owned; no shared parent POM is copied or edited")

When the dry-run's `needsHigherEdit[]` is non-empty, render it with:

```bash
jq -r '.needsHigherEdit[] | "- `\(.connector)`: version property `${\(.property)}` is defined in `\(.definedInPom)`, above `\(.ownerPom)` — editing it in direct mode affects every app that inherits from it"' tmp/parent-pom-edit-dryrun.json
```

Add one such bullet per entry under the owners so the operator sees it before the gate (12.4 asks about it only if they pick direct; fork copies that POM instead — unless the fork check fails, in which case fork is not offered). `owners[]` names only the POM that declares the dependency; a POM above it that defines the version property is NOT in `owners[]` but is still copied (fork: it appears in `copies[]`) or edited (direct: with consent), so these `needsHigherEdit[]` bullets are how the operator learns it will be touched — never leave it out of the plan.

When `owners[]` is non-empty also add the line `Handling: <chosen in the approval step below>` (12.4 replaces it with the operator's choice). Also surface the dry-run's `warnings[]` if any (`jq -r '.warnings[]' tmp/parent-pom-edit-dryrun.json`) — e.g. an ancestor-declared connector with no resolved target — so the operator sees it at the approval gate.

These parent POMs are **shared** — other apps may use them through a relative path. 12.4 asks the operator how to handle them, then rewrites the `Handling:` line from the dry-run re-run with that mode (`--mode=fork|direct --dry-run`, still writes nothing):
- **Direct (recommended):** "The listed shared parent POMs that carry a connector version (every owner not marked as declaring the dependency only) are edited in place. Other apps that use them through a relative path pick up the new connector versions on their next build. Local edits only — no Exchange publish." When `needsHigherEdit[]` is non-empty and the operator consented, append: "`<definedInPom>` (above the parent that manages the dependency) is also edited in place — every app that inherits from it picks up the new version."
- **Fork:** "A local copy of each listed parent POM (`<copies[].destRel>`) is made inside this app and the connector versions are bumped in the copies; the shared parent POMs are never modified. Local edits only — no Exchange publish."

Fork-wide scope means an ancestor also bumps any **other** connector it declares that the app happens to use (e.g. a duplicate the child also pins) — those show under the ancestor here even though nearest-wins keeps the child's copy effective. Running the dry-run now (rather than transcribing provenance) guarantees the plan matches exactly what the edit phase will write.

## pom.xml
These are **always written to the child** (`apply_runtime_bump.mjs`), never copied or edited in an ancestor — even when the property currently lives only in a parent/grandparent (a child override is inserted; Maven nearest-wins makes it effective without mutating the shared POM). The connector table's **Owned by** column covers connectors; this section is child-only.
- <app.runtime>: <from> → <to> (inserted if absent)
- <javaVersion> / java.version / jdk.version: <from> → <to> (each bumped only if present; never inserted)
- maven-compiler-plugin **build-level** config → Java <to>: **Include this bullet only when the run-bump actually touches a build-level level** — i.e. the app compiles Java (`src/main/java`/`src/test/java`) **or** a build-level `maven.compiler.*` is already declared (a property under the project/profile `<properties>`, or an inline `<source>/<target>/<release>` in the `maven-compiler-plugin`). Otherwise **omit it entirely** — a pure flow/DataWeave app with no build-level config gets no compiler line at all. A `maven.compiler.*` found in any other scope — e.g. inside a plugin/deployment `<properties>` such as `cloudHubDeployment` — is NOT the build level, is NOT auto-bumped, and does not count as "declared" here; do not list it as an auto-edit — it reaches the operator through the Step-14 WARN/confirm path (below). When the bullet **is** shown: the level is bumped **in place** wherever it lives (no manual edit, minimal diff, stays in its own scope — e.g. inside a `<profile>`); a declared property or inline level is bumped where it sits; a lone inline `<target>`/`<source>` is completed by converting it to `<release><to></release>` (`release` never coexists with `source`/`target`); and `maven.compiler.release` = <to> is **inserted** when the app has custom Java and no level is declared anywhere.
  - Never auto-bumped. The run-bump `WARN`s each at write time (Step 14) with the exact `tag=value`; **relay every WARN to the operator, ask whether to update each, and apply only the confirmed ones** at the reported location (don't guess). When relaying any such item, describe it **factually** — the exact tag, where it lives (e.g. inside `cloudHubDeployment`), and what it does or doesn't affect — and **never characterize the operator's POM config as "non-standard" or deviant** — it may simply be outside what these scripts auto-own. Covers: test-compile levels (`maven.compiler.testSource/testTarget/testRelease`) or a level set via `<compilerArgs>` / `-source` / `--release`; a stale `maven.compiler.*` inside a plugin/deployment `<properties>` (e.g. `cloudHubDeployment`); a `maven-toolchains-plugin` `<jdk><version>` off-target; a `maven-enforcer-plugin` `<requireJavaVersion>` whose range may reject the target JDK.
- <mule.maven.plugin.version>: bumped to the latest MMP (`.muleMavenPlugin.to`, resolved live in Step 11a)

## pom.xml — deployment targets (mule-maven-plugin)
From `tmp/deployment-targets.json` (Step 11c). One bullet per tag; omit the section entirely when `targets[]` is empty.
- `<element>` [profile `<id>`] `muleVersion` (pom.xml:<line>): `<current>` [= `<resolved>`] — **aligned** (no change) / **stale**: `<reason>` → **`<value the operator supplied at 12.4>`** / **newer than target**: `<reason>` (left as-is, not asked) (written to `${<property>}` when the tag is a reference) / **kept as-is** (operator) / **not changed — reminder** / **unresolved**: `<reason>` (report only) / **unknown format** — review by hand
- Never derived by the skill: each changed value is exactly what the operator supplied. Anything not changed is re-checked and surfaced as a `WARN` at Step 14 and in the final summary.

## mule-artifact.json
- minMuleVersion: <from> → <to-feature-line> (truncated to `x.y.0` — e.g. `4.9.19` → `4.9.0`; declares the app's required features by the MINOR line, matching ACB/Studio and the Introspection Service. The test-runtime hazard this creates is neutralized by the `<runtimeVersion>${app.runtime}</runtimeVersion>` pin in the munit config)
- javaSpecificationVersions: ensure it contains <to> (array inserted if absent, for any target Java)

## pom.xml — munit-maven-plugin
- MUnit versions: `<munit.version>` property / `munit-maven-plugin` plugin / `munit-runner` / `munit-tools` bumped to the latest MUnit (`.munit.to`, resolved live in Step 11a). When Step 11 recorded "MUnit: skipped — app has no MUnit", replace this whole section with `n/a — app has no MUnit (Step 11)`
- <runtimeVersion>: set in every munit block (plugin level and each `<execution>`): inserted as `${app.runtime}` at the plugin level if absent, filled if empty, `${prop}` bumped; a literal pin is never overwritten and is reported as a `warn` (see the Step 14 `munit-maven-plugin <runtimeVersion>` bullet) — forces MUnit's embedded test runtime to the full target patch instead of falling back to the `x.y.0` minMuleVersion floor, which would boot an older runtime and fail JAVA_25-annotated connectors with `EnumConstantNotPresentException`

## xsi:schemaLocation URLs
- apply_connector_pin.mjs will rewrite mule-<connector>.xsd URLs deterministically

## Flow-XML hygiene (from Step 3.5 scan)
For every file the Step 3.5 hygiene scan flagged (latent unbound prefix — fails on 4.9+), one bullet, **including files no other section touches**:
- <file>: add `xmlns:<prefix>="<namespace-uri>"` to root <mule>   (offending prefix: <prefix>; source: Step 3.5 xmllint stderr)
- (write "none — all flow files namespace-well-formed" if the scan was clean)

## Custom / non-connector libraries (operator confirmation required)
Enumerated from `connectors.json .customLibraries[]` (Step 5) — the app's non-connector, non-test/provided, non-platform dependencies (e.g. a shared error-handler jar, a util lib, a direct third-party jar). The skill does **not** upgrade these — there is no Exchange target to resolve — but they were likely compiled against the OLD Java/runtime and may break after the upgrade (`UnsupportedClassVersionError`, `NoSuchMethodError`, or a `ClassCastException` whose stack trace lives entirely in the library's own package, often only at deploy/runtime — a green `-DskipTests` build will not catch it). One bullet per library:
- `<groupId>:<artifactId> <version>` (owned by `<resolvedFrom>`) — confirm it is compatible with Java `<targetJava>` + Mule `<targetMule>`, or supply an updated coordinate. Not auto-upgraded.
- (write "none — no custom/non-connector libraries detected" if `customLibraries[]` is empty)

## Known risks / operator-attention items
- Java-window warnings, DW sites flagged for operator, true-removal ops with no rename target, etc.
- **Baseline ran packaging-only (only when `tmp/baseline-build.json` has `packagingOnly: true`, Step 3c).** The Step 3c baseline built the app with `-DskipTests` because its tests could not run there (`reason` from the file, e.g. MUnit 2.x on Maven 3.9.x), so the app's tests were **not** run on the current versions: there is no pre-upgrade test result to compare with, and **Step 17 is the first real test run**. A Step 17 failure may therefore predate the upgrade; do not assume the upgrade caused it. This applies to the baseline only — Step 17 still runs the real tests on the upgraded MUnit and is not skipped. Write "none" when the baseline ran its tests.
- **Custom-Java runtime-only surfaces (Step 8b)** — Spring beans instantiated by class, Serializable state crossing Object Store / VM / cluster, custom security/crypto/TLS Java, custom log4j2 appenders, and JDK-module reflection (`setAccessible` / `--add-opens`). One bullet per `file:line` with why it may break on the target Java. These compile clean and a `-DskipTests` build will NOT exercise them — the operator must confirm at the Step 12.4 gate that they are safe on Java `<targetJava>`, since build-success does not prove it.
- Dependency-tree cross-check discrepancies (from Step 12.0 `dep-tree-verify-existing.json`): any connector whose Maven-resolved version disagrees with our discovery, or resolves from outside the editable local chain (imported BOM / transitive / stale `~/.m2`) — a Step 14/18 edit to the discovered site may not take. One bullet per mismatch, citing our value, Maven's value, and the likely cause.
```

Authoring rules:

- **Never invent an operation, attribute, or child element.** Every rename claim must have a corresponding entry in a Mode-B / Mode-C JSON on disk.
- **Preserve business intent in the plan.** `doc:name`, DataWeave payloads, `config-ref` values, error-handler shapes are not part of the upgrade; they must survive Execution unchanged. Note it explicitly in the plan when a site has DW / config-ref / doc:name so reviewers can spot an accidental drop.
- **Flag ambiguity.** If an OLD op has no plausible NEW rename target, mark the site as `true-removal — operator attention required`. Do NOT silently guess. If a DW site has no Mode-B `.output*` shape catalog, list every symbol read and flag the site for operator confirmation.

### 12.4 Present and gate

> If timing mode is on, first run: `node <skill-dir>/scripts/step_timer.mjs mark 12.4`

1. **Parent-POM handling (only if the plan's "Parent-POM forks" section has owners, i.e. `jq '.owners | length' tmp/parent-pom-edit-dryrun.json` is non-zero).** A local ancestor POM owns a connector version and is **shared**, so ask exactly one `AskUserQuestion` (header `Parent POM`) before the plan is shown: "A shared parent POM (`<pomPath list>`) owns connector versions this upgrade changes. How should it be handled?"
   - `Edit the shared parent directly (Recommended)` — description: other apps that use this parent through a relative path pick up the new connector versions on their next build and may fail or behave differently; choose this only if you own the parent and are upgrading its other apps too.
   - `Fork a copy into this app` — description: the shared parent POMs are never modified; copies live in this app (`parent-fork/`) and only this app uses the upgraded versions.

   **Check that fork is possible before offering it.** Run `node <skill-dir>/scripts/apply_parent_pom_fork.mjs . --phase=edit --mode=fork --dry-run >/dev/null; echo $?` first (writes only `tmp/parent-pom-edit-dryrun.json`, replacing the Step 12.3 dry-run result; the failing messages also print to stderr because `>/dev/null` hides only stdout). Exit `1` means fork would stop at Step 14 — typically a parent or app `<parent><version>` written as a `${...}` property such as `${revision}` — and by then the child's runtime/plugin properties are already written, so a late stop leaves the app half-modified. In that case do **not** offer `Fork a copy into this app`: read the reasons (there can be several — one per failing POM) from `jq -r '.preflight.checks[] | select(.ok == false) | .message' tmp/parent-pom-edit-dryrun.json`, ask the same `Parent POM` question with only `Edit the shared parent directly` and `Stop — I will fix the reported problem first` (e.g. make a `${...}` parent version a literal, or remove a stray `parent-fork/`), and put every reported message in the question text. `Stop` (or `Other`) ends the upgrade without editing anything.

   Persist the answer so Phase 2 reads it and never re-asks: `jq '.parentPom = {mode: "<fork|direct>"}' tmp/upgrade-targets.json > tmp/upgrade-targets.json.tmp && mv tmp/upgrade-targets.json.tmp tmp/upgrade-targets.json`. Then re-run the dry-run with the choice (`node <skill-dir>/scripts/apply_parent_pom_fork.mjs . --phase=edit --mode=<mode> --dry-run >/dev/null`) and replace the plan's `Handling:` line with the matching sentence from the "Parent-POM forks" section. Skip this sub-step entirely when no ancestor owns a connector.

   **Higher-POM consent (only when the operator chose direct AND the re-run dry-run's `needsHigherEdit[]` is non-empty, i.e. `jq '.needsHigherEdit | length' tmp/parent-pom-edit-dryrun.json` is non-zero).** Ask ONE more `AskUserQuestion` (header `Higher parent`): "The version of `<connector list>` is defined by the property `<property>` in `<definedInPom>`, which sits above the parent (`<ownerPom>`) that manages the dependency. Editing it changes every app that inherits from `<definedInPom>`, not only apps that use `<ownerPom>` directly; they pick up the new version on their next build and may fail or behave differently. How should it be handled?" (list each distinct `definedInPom`/property pair from `needsHigherEdit[]`.)
   - `Edit <definedInPom> directly anyway` — description: the property is changed in place in `<definedInPom>` (snapshotted first; its `<version>` is untouched) and every app inheriting from it is affected.
   - `Fork a copy instead` — description: copies of the parent chain, including `<definedInPom>`, live in this app (`parent-fork/`); no shared POM is modified. **Omit this option when the fork check at the top of this sub-step failed** (fork exits 1 at Step 14).
   - `Stop — I will fix the reported problem first` — **offer this instead of `Fork a copy instead` when the fork check failed**, with the failing messages in the question text: nothing is edited and the upgrade ends. (When fork is available, the operator cancels with `Other`.)

   (The operator can also choose `Other` to cancel the upgrade — stop without editing anything.) On "anyway", persist the consent next to the mode: `jq '.parentPom.allowHigherEdit = true' tmp/upgrade-targets.json > tmp/upgrade-targets.json.tmp && mv tmp/upgrade-targets.json.tmp tmp/upgrade-targets.json`, re-run the dry-run with `--mode=direct --allow-higher-edit --dry-run >/dev/null`, and use the direct `Handling:` sentence with its higher-POM addition. On "Fork a copy instead", persist `jq '.parentPom = {mode: "fork"}' ...` (this also clears any consent) and re-run the dry-run with `--mode=fork`. Never ask this question when `needsHigherEdit[]` is empty.
1b. **Deployment runtime tags (only if `jq '.needsDecision' tmp/deployment-targets.json` is non-zero).** For each `targets[]` entry with `status` `stale` or `unknown` (`newer` entries are not asked about), ask one `AskUserQuestion` (header `Deploy tag`; up to 4 entries per call, one question each) before the plan is shown. Question text, factual and complete: *"`<element>` [profile `<id>`] deploys with `muleVersion` `<current>` [= `<resolved>` via `${<property>}`] (pom.xml:<line>) — `<reason>`. The upgrade targets Mule `<mule.to>` / Java `<java.to>`. Type the correct value (expected shape: `<suggestion.value>` or `<suggestion.template>`), or pick an option."* Then the `suggestion.hint`, and where to get the exact value: Runtime Manager's runtime-version dropdown for that target, or the runtime release notes. Options (the operator types a value through the automatic `Other` entry — there is no separate "enter a value" option, because selecting one would yield no text):
   - `Use <value>` — **only when `suggestion.value` is non-null** (fully derivable, e.g. a CloudHub 1.0 `4.9-java17` or an exact `4.9.22`); never invent a build number.
   - `Keep the current value` — description: deliberate (e.g. that environment is upgraded separately); recorded as an INFO line, no further reminder.
   - `Skip for now — remind me` — description: left unchanged and reported as a WARN at Step 14 and in the final summary.

   When several entries share the same target element type (e.g. two `runtimeFabricDeployment` profiles), first ask once whether to use the same value for all of them. **Validate every typed (`Other`) value** with the script, not by hand — pipe `<id> <value>` lines through a quoted heredoc: `node <skill-dir>/scripts/deployment_decisions.mjs validate . <<'EOF'` / `<id> <typed value>` / `EOF`. A non-empty `warnings` list means a check failed (format, version vs. `<mule.to>`, `-javaNN` vs. `<java.to>`, bare version on an image target, semantic tag on a non-CloudHub-1.0 element): say exactly which, and ask once "write it anyway?" — the operator's confirmed value wins, never block. For a tag that is a `${property}` reference, say the value is written to the property that holds it (and therefore to every place that uses it). `unresolved` entries are not asked about — list them in the plan only.

   Persist the answers so Step 14 reads them and never re-asks — one line per asked entry, again through a quoted heredoc so no quoting can break: `node <skill-dir>/scripts/deployment_decisions.mjs record . <<'EOF'` / `<id> set <value>` / `<id> keep` / `<id> remind` / `EOF`. Exit 1 means a bad line (unknown id, `set` without a value) and nothing was written — fix and re-run. Then update the plan's "deployment targets" section with each decision. **Headless / no operator to answer:** persist nothing — every non-aligned tag stays as-is and is reported as a WARN.
2. `Read` the file `tmp/upgrade-plan.md` (with the rename bullets and the parent-POM handling folded in).
3. Print its full contents inline in the response as fenced markdown so the user can review without opening another file.
4. **Custom-library confirmation (only if `connectors.json .customLibraries[]` is non-empty).** Before the main approval gate, raise these proactively with a dedicated `AskUserQuestion` — the skill can neither verify nor upgrade a non-connector jar, so the operator must make the call while the target Java/Mule is in view. **State the coordinates only — do NOT assert or imply whether they support the target Java/Mule.** You have no compatibility source for these jars (not on Exchange, source not in the workspace, a green `-DskipTests` build will not exercise the library's own bytecode), so any "these support Java N" claim is an unverifiable guess and must not appear — even if you happen to believe it from background knowledge; the whole point of this gate is that the *operator* owns that judgment, not the skill. Phrase the question neutrally, e.g. *"Your app depends on these non-connector libraries the skill can't verify or auto-upgrade: `<list>`. Confirm they work on Java `<targetJava>` + Mule `<targetMule>`, or tell me what to change."* List every `customLibraries[]` coordinate and offer three options: `I've confirmed these are compatible — keep as-is`, `Some need a version change — I'll supply coordinates`, `Not sure — flag and continue at my own risk`. On "supply coordinates," collect them and fold the replacements into the plan's pom.xml section (the operator's explicit version is a normal version edit — not an auto-resolved bump). If `customLibraries[]` is empty, skip this sub-step entirely — do not prompt.
5. Use `AskUserQuestion` with three options (if timing mode is on, run `node <skill-dir>/scripts/step_timer.mjs wait-start` right before asking and `node <skill-dir>/scripts/step_timer.mjs wait-end` right after the answer — also around the custom-library question above; the same applies to every other question in the workflow):
   - `Yes, proceed to Execution`
   - `No, I want to change the plan`
   - `No, cancel the upgrade`
6. **WAIT for the explicit "Yes, proceed to Execution."** before advancing to Step 13.

On `No, change`: collect specifics via a follow-up `AskUserQuestion`, loop back to the affected step (5/6/7/9/10), re-synthesize the plan, re-present. Do NOT rerun Step 1.

On `No, cancel`: stop the workflow. Leave `tmp/` in place for inspection. If timing mode is on, run `node <skill-dir>/scripts/step_timer.mjs report` first.

- Display all version updates
- Show connector version changes
- Show operation/config/error type changes
- Show plugin updates
- Flag blockers
- **⚠️ APPROVAL GATE:** Wait for user approval before proceeding to execution

---

# Phase 2: Execute

## Step 13: Download Target Runtime and Java

> If timing mode is on, first run: `node <skill-dir>/scripts/step_timer.mjs mark 13`

Ensure the **finalized target** Mule Runtime and target JDK are present on disk before the build. Both are driven by the approved target in `tmp/upgrade-targets.json` (`.mule.to` = full Mule version, `.java.to` = Java major) — never a hardcoded pair. Each resolver checks the local install dir first and only downloads when the version is absent. **A version can be downloaded only if `anypoint-cli-v4 dx mule runtime list` returns it** — that list is the sole source of truth for what is downloadable, so the target must always be one it offers (Step 4 already resolves the target against this same list).

```bash
# Target JDK — reads the target Java MAJOR from tmp/upgrade-targets.json.
node <skill-dir>/scripts/resolve_jdk.mjs "$(jq -r '.java.to' tmp/upgrade-targets.json)" .

# Target Mule Runtime — reads the full target Mule version from tmp/upgrade-targets.json.
node <skill-dir>/scripts/resolve_runtime.mjs "$(jq -r '.mule.to' tmp/upgrade-targets.json)" .
```

- `resolve_jdk.mjs <major>` reuses an installed JDK of that major under `~/AnypointCodeBuilder/java`, else downloads the build the runtime list names for that major (`dx mule jdk download`). Writes `tmp/resolve-jdk-<major>.json` (`javaHome`). Exit 1 on failure.
- `resolve_runtime.mjs <version>` reuses an installed `mule-enterprise-standalone-<version>` under `~/AnypointCodeBuilder/runtime`, else downloads it (`dx mule runtime download`) — but only if the runtime list offers that version. Writes `tmp/resolve-runtime-<version>.json` (`runtimePath`). Exit 1 on failure.

Neither script sets `JAVA_HOME` or any runtime path — they only ensure the distribution is present and report where. If either exits non-zero, surface its stdout to the user via `AskUserQuestion` and WAIT (a download needs working CLI auth/network). The target JDK resolved here (`tmp/resolve-jdk-<target-java>.json`) is what Step 16's build consumes via the inline `JAVA_HOME=$(jq -r .javaHome ...) mvn` prefix.

> **Scope:** this step provisions the app's **target** runtime/JDK only.

---

## Step 14: Update Files - Versions Only

> If timing mode is on, first run: `node <skill-dir>/scripts/step_timer.mjs mark 14`

Deterministic version rewrites — each script call in its own `Bash` response. Order matters: promote drafts → runtime bump → per-connector pin.

```bash
node <skill-dir>/scripts/promote_new_connector_pins.mjs
node <skill-dir>/scripts/apply_runtime_bump.mjs .
```

`apply_runtime_bump.mjs`'s `applied[]` output reports warnings in two forms: a `status: "warn"` entry (e.g. a MUnit `<runtimeVersion>` pin, with the message in `reason`) and a `"WARN: …"` line inside an entry's `changes[]` (e.g. a stale compiler level, toolchains pin, or enforcer range). Handle every one of both the same way: relay it to the user, ask whether to update it, and apply only the confirmed ones, re-`Read`ing `pom.xml` first. The `"WARN: …"` cases are listed below; the MUnit `warn` entries are described in the Step 14 **`munit-maven-plugin` `<runtimeVersion>`** bullet. Never edit a warned value without asking.

`apply_runtime_bump.mjs` only rewrites versions in `pom.xml` / `mule-artifact.json` — it does not run java. Correct-JDK enforcement comes from **pinning the build to the resolved target JDK inline**: Step 16's `mvn` is invoked as `JAVA_HOME=$(jq -r .javaHome tmp/resolve-jdk-<target-java>.json) mvn ${MVN_SETTINGS:+-s} ${MVN_SETTINGS:+"$MVN_SETTINGS"} -Daether.connector.requestTimeout=120000 -Daether.connector.connectTimeout=30000 -Daether.transport.http.requestTimeout=120000 -Daether.transport.http.connectTimeout=30000 clean package …`, exactly like the baseline build (Step 3c). The user's ambient `JAVA_HOME`/`PATH` is never consulted — the JDK is the one `resolve_jdk.mjs` found-or-installed in Step 13 (under the ACB java dir, or downloaded if absent).

Then per connector:

```bash
for nick in $(jq -r '.connectors[].nick' tmp/upgrade-targets.json); do
  node <skill-dir>/scripts/apply_connector_pin.mjs "$nick" .
done
```

**Reading the loop output — `deferred-to-parent` is NOT a failure.** `apply_connector_pin.mjs` edits the **child** `pom.xml` only. For a connector whose version lives in an ancestor POM (inherited dep, or a version-less child dep managed by an ancestor's `<dependencyManagement>`), the child has nothing to edit — the script consults Step-5 provenance (`resolvedFrom` / `versionManagedIn`) and reports that pin as `"status": "deferred-to-parent"` (with `ownedBy` naming the owning ancestor POM, e.g. `parent/pom.xml`), **not** `error`. Those bumps are owned by `apply_parent_pom_fork.mjs --phase=edit` below (a local copy or the ancestor itself, per the Step 12 mode). A `"status": "error"` here means a genuine **child-owned** write failure — that is the only pin status that should halt Step 14.

**No re-describe here.** Plan Phase already introspected every pinned connector into `tmp/connector-metadata/<nick>-new.json` (Step 7), and that is the file every downstream reader consumes — `apply_connector_pin.mjs` (namespace), `verify_metadata_coverage.mjs` (the coverage gate), and Step 16 classes 1–5. A second describe of the pinned connector (writing the no-suffix `<nick>.json`) is only ever read by Step 16's **class 6** recovery (`xsi:schemaLocation` 404), which almost never fires — so re-describing all N connectors unconditionally here spends N Java-17 CLI calls to populate a file that a green build never opens. **It is therefore done lazily**: Step 16 class 6 re-describes the single failing connector on demand if and only if a schema-URL failure needs the pinned-namespace ground truth. See Step 16 · 16.1 · class 6.

**Then, if any connector is owned by a local ancestor POM (parent/grandparent), write the versions it owns — in a local copy or in place, per the mode the operator chose at Step 12.** The two child writers above only edit the child `pom.xml`; a connector declared on a parent's `<dependencies>`/`<dependencyManagement>` is theirs to no-op — `apply_parent_pom_fork.mjs --phase=edit` owns those. It reads the read-side provenance (`resolvedFrom` / `versionManagedIn` from Step 5), the resolved targets (Step 6) and the mode (`.parentPom.mode` in `tmp/upgrade-targets.json`, written at Step 12 — never re-ask here), and writes the bump into the POM that actually owns it. **Runtime/plugin properties are NOT written to an ancestor** — `app.runtime` / `mule.maven.plugin.version` / Java props are app-scoped and were already written to the child by `apply_runtime_bump.mjs` above (insert-if-absent when the property lives only in an ancestor; Maven nearest-wins makes the child value effective without mutating the shared ancestor). Run it once (it processes the whole chain); add `--allow-higher-edit` **only** when the operator consented at Step 12 (`jq -e '.parentPom.allowHigherEdit == true' tmp/upgrade-targets.json` succeeds — never otherwise):

```bash
node <skill-dir>/scripts/apply_parent_pom_fork.mjs . --phase=edit    # direct mode with persisted consent: append --allow-higher-edit
```

**Fork mode (the shared parents are never written).** The script copies every POM from the app's immediate parent up to and including the topmost ancestor that owns a connector version into `parent-fork/<artifactId>/pom.xml` (only `pom.xml` — sibling files the parent references via `${project.basedir}`/relative paths are NOT copied; the summary warns), drops `<modules>` from the copies, appends `-fork` to each copy's `<version>`, repoints each copy's `<parent>` (version + `<relativePath>`) to the next copy and the app's `<parent>` to the first copy, then applies the connector edits to the copies, deepest-first. Re-running regenerates `parent-fork/` from the true originals (found through the app-`pom.xml` backup) — it never nests `-fork-fork`. It records a sha256 of every original so Step 18 can prove none changed. A `${...}` own/inherited/`<parent>` version that would have to be rewritten is not supported for forking: it exits 1 **before writing anything** — relay the message (manual decision) rather than editing by hand.

**Direct mode (the shared parents are edited in place).** The script snapshots each ancestor it is about to edit into `tmp/pom-backups/` **pristine, before its first write** (create-if-absent, so a re-run keeps the original — unless the shared POM changed since, e.g. after a pull, in which case the old snapshot is stale: a fresh one replaces it and the run warns) and bumps the connector versions in place (including a `${property}` defined in the same owning POM). It does **not** edit a `${property}` defined in a **higher** ancestor than the POM that owns the dependency unless the operator consented at Step 12 (`.parentPom.allowHigherEdit`, passed as `--allow-higher-edit`): without consent the script detects every such connector **before any write**, writes nothing and exits **2** with `needsHigherEdit[]` (`{connector, property, ownerPom, definedInPom}`). Exit 2 at Step 14 is a safety net for a missed gate — **STOP, do not edit, and re-ask the Step 12.4 "Higher parent" question** (persist the answer as described there, then re-run). With consent the higher POM is snapshotted to `tmp/pom-backups/` like every edited ancestor and the property is edited there; it affects **every** app that inherits from that POM. It does **not** touch the ancestor's own `<version>` or the child's `<parent>`, so the local build resolves the new versions via `<relativePath>`.

In both modes the app's own `pom.xml` (fork) or each edited ancestor (direct) is snapshotted to `tmp/pom-backups/` pristine before its first write (create-if-absent), so the snapshot set can never drift from the written set, and the script applies the fork-wide connector scope (bumps **all** connectors declared in an owning ancestor, warning on any it has no target for — never a hard stop) and **verifies** every connector re-resolves to its target from the app's perspective before exiting. Prints a short summary; the full result is written to `tmp/parent-pom-edit.json` (`owners[]`, `copies[]`, `originals[]`, `needsHigherEdit[]`, `backedUp[]`). Step 18's conditional keys off whether `owners[]` was non-empty, so read that file (`jq '.owners' tmp/parent-pom-edit.json`) for the durable record. It touches **connectors only**. A non-zero exit means a precondition or a write didn't hold (exit 2 = direct mode needs the higher-POM consent, see above) — STOP and inspect its `preflight.checks[]` / `verify.checks[]` (each failing check has a `message`, also on stderr) rather than proceeding to the build; do not edit POMs by hand to force the build. If `--phase=edit` exits 1 (or the run is otherwise stopped) AFTER it has written, run `node <skill-dir>/scripts/apply_parent_pom_fork.mjs . --phase=rollback` before doing anything else, then relay the failure message to the operator. **One layout has no automatic path, in either mode:** the parent manages a connector as `${some.property}` but no POM in the parent chain defines that property — only the app's own `<properties>` does. There is no shared POM to edit, so the edit exits 1 ("found nothing to change"), and in fork mode it has already written `parent-fork/` and repointed the app's `<parent>` (the rollback above undoes it). The Step 12.4 fork check cannot see this layout, so it still offers both modes. Do not retry or switch modes: tell the operator the version is app-defined (name the property) and that the skill does not change it, and let them decide how to proceed. When every connector is child-owned it prints a "nothing to do" note and exits 0. **Edit, build, then verify:** the edit runs pre-build so Step 16 tests exactly the versions that ship. **If the build loop (Step 16/17) gives up,** roll the parent-POM change back: `node <skill-dir>/scripts/apply_parent_pom_fork.mjs . --phase=rollback` — fork mode first checks the app-POM backup exists (missing backup with `parent-fork/` present: exit 1, nothing deleted — relay it and repoint `<parent>` by hand), then deletes `parent-fork/` and restores the app's `<parent>` block from the backup; direct mode restores every ancestor from `tmp/pom-backups/` (snapshots are named by a hash of the POM path and mapped back to it by `manifest.json`), but **refuses** any POM that changed since the skill edited it (or whose snapshot has no valid manifest entry) — exit 1, nothing written there, the message names the snapshot to restore by hand; with no mode recorded and nothing to roll back (e.g. an app with no parent POM) it exits 0 as a no-op, so run it unconditionally on a give-up — and revert the child via git, so no shared ancestor is left mutated and no stray fork is left behind.

The fixed order above (promote drafts → runtime bump → per-connector pin → parent-POM edit) **is** the pre-build preparation — no separate validator pass is needed before Step 16's `mvn`. `apply_connector_pin.mjs` owns the `xsi:schemaLocation` rewrite deterministically (one call per connector nickname); never hand-edit those URLs. `apply_runtime_bump.mjs` reads `.mule.to` / `.java.to` from `tmp/upgrade-targets.json` and bumps `pom.xml` plus `mule-artifact.json`:

- **`<app.runtime>`** — always ensured: bumped if present, else **inserted** into `<properties>` (an app that never declared it still gets pinned to the target runtime).
- **Java version properties** — `<javaVersion>`, `java.version`, `jdk.version` are each bumped **only if already present** (never inserted — a POM that doesn't declare a tag shouldn't sprout it).
- **Compiler level (`normalizeCompilerLevel`)** — the maven-compiler-plugin level is bumped to the target Java **in place**, wherever it lives, so the diff is minimal and the level never leaves its scope. The invariant it guarantees: `release` never coexists with `source`/`target` (which maven-compiler-plugin rejects: *"Cannot have both release and target/source"*), and a lone `target`/`source` is completed rather than left half-declared. By case:
    - **Level in the plugin config only** — bumped in the block where it sits (including inside `<execution>`s, `<pluginManagement>`, and `<profile>` compiler blocks, so a profile-scoped level stays profile-scoped): `<release>` bumped; `<source>`+`<target>` both bumped; a **lone `<target>` or `<source>` is converted to `<release><target-java></release>`** (a lone target leaves source at the plugin default, which newer JDKs reject — so a bare `<target>1.8</target>` is fixed automatically, no manual edit).
    - **Level in properties only** — `maven.compiler.release` bumped (stray `source`/`target` props dropped); else `source`/`target` props both set to the target (a missing sibling filled).
    - **Level in BOTH plugin config and properties** (rare, conflict-prone) — collapsed into the property home (inline stripped) so no `release`-beside-`source/target` conflict can result.
    - **Nothing declared + custom Java** (`src/main/java`/`src/test/java`) — `maven.compiler.release` **inserted** = target Java (a `<properties>` block is created if the POM has none), **guarded**: if the level is already set via `<compilerArgs>` (`-source`/`--release`), it is *not* inserted (that would create a javac conflict) — a `WARN` is emitted instead. Pure flow/DataWeave/MUnit-XML apps with no declared level get nothing.
  - Deployment `<target>` inside mule-maven-plugin is never touched (only `maven-compiler-plugin` blocks). **Not auto-bumped — the run-bump emits a `WARN` at write time (Step 14) with the exact value. Relay every WARN to the operator, ask whether to update each, and apply only the confirmed ones at the reported location.** Before applying any confirmed edit, **re-`Read` `pom.xml` first** — `apply_runtime_bump.mjs` has already rewritten it, so edit against the current file. The WARN cases:
      - test-compile levels (`maven.compiler.testSource/testTarget/testRelease`, inline `<testSource>/<testTarget>/<testRelease>`) and a level set via `<compilerArgs>`/`<compilerArgument>` (`-source`/`--release`).
      - a `maven.compiler.{source,target,release}` left stale **inside a plugin/deployment `<properties>`** (e.g. `mule-maven-plugin > cloudHubDeployment > <properties>`) — deployment key/values, not the build level, so never rewritten; the WARN reports the exact `tag=value` for the operator to update if they want.
      - **maven-toolchains-plugin** pinning a `<jdk><version>` that isn't the target Java — the toolchain picks the JDK regardless of `JAVA_HOME`, so a stale pin can silently compile on the old JDK (verify/update the pin).
      - **maven-enforcer-plugin** `<requireJavaVersion>` — its range may reject the target JDK and fail the build; verify the range permits the target Java.
- **Deployment-target `<muleVersion>`** (`mule-maven-plugin` `cloudHubDeployment` / `cloudhub2Deployment` / `runtimeFabricDeployment` / `armDeployment` / `standaloneDeployment`) — **only the values the operator supplied at Step 12.4** (`.deploymentTargets[]`, `decision: "set"`) are written, verbatim, into the matching block (or into the `${property}` it references; `${app.runtime}` is never overwritten). The script never derives a deployment value. Afterwards every deployment tag is re-checked: a `WARN` names each one still not aligned (stale, unknown format, an unresolved CI `${…}`, or `remind`), an `INFO` each one the operator chose to keep, and a `WARN` any supplied value that doesn't look like the target (written anyway — the operator confirmed it). **Relay every deployment-tag WARN to the operator verbatim** (they're in the `scope: "deployment-targets"` entry of the output) and carry them to the Step 20 summary; they never block the build.
- **`<mule.maven.plugin.version>`** — bumped if present, else inserted, to `.muleMavenPlugin.to` (the latest MMP resolved live in Step 11a). If that field is absent from `tmp/upgrade-targets.json`, the property is left unchanged.
- **MUnit versions** (n/a when Step 11 skipped MUnit) — all three sites bumped to `.munit.to` (the latest MUnit resolved live in Step 11a): the `<munit.version>` property (if declared), the `munit-maven-plugin` plugin block, and the `munit-runner` / `munit-tools` dependency blocks. `${property}`-driven versions ride the property bump (a property declared only in a local parent/grandparent gets an overriding declaration in the app's `pom.xml`; the shared ancestor is never written); hardcoded literals in the app pom are rewritten in place. A literal that is the *effective* declaration in a shared parent cannot be fixed from the child: the script prints a `WARN` for it — relay it to the operator. **Do not hand-edit MUnit versions** — this script owns them, same as the connector pins and MMP. If `.munit.to` is absent, the sites are left unchanged.
- **`munit-maven-plugin` `<runtimeVersion>`** — handled in **every** `munit-maven-plugin` block (`pluginManagement` and each profile). At the plugin level: inserted as `${app.runtime}` if absent (a `<configuration>` block is created if the plugin has none), filled with `${app.runtime}` if empty, and a `${prop}` reference has its property bumped to the target. A **literal pin** (a team's deliberate choice) is never overwritten: it is reported as a `status: "warn"` entry (message in `reason`) unless it already equals the target; so is a `<runtimeVersion>` with an unrecognized shape (e.g. attributes). Each `<execution>`'s own `<configuration>` gets the same checks except insertion (a missing one inherits the plugin level). An execution pin overrides the plugin level during `mvn test`, so a stale one keeps tests on the old runtime. An execution pin with an unrecognized shape is a `status: "warn"` entry too. A `pluginManagement` block's stale pin is not warned about when a `<plugins>` block outside `<profiles>` (or in an `activeByDefault` profile) overrides it: at the plugin level whenever such a block exists (it always ends up with its own plugin-level `<runtimeVersion>`), and per execution when that block declares a `<runtimeVersion>` in an execution with the same id. Handle every MUnit `warn` entry through the relay → ask → apply-confirmed process described above. This pins MUnit's embedded test runtime to the full target patch. Without it, MUnit falls back to `minMuleVersion` — which we (correctly) write as the `x.y.0` feature line — and would boot the older `x.y.0` runtime, whose `mule-sdk-api` `JavaVersion` enum can lack newer constants (e.g. `JAVA_25`); connectors compiled against the target patch's `@SupportedJavaVersions` then fail extension-model parsing at deploy with `EnumConstantNotPresentException` and MUnit never runs.
- **`mule-artifact.json`** — `minMuleVersion` set to the **`x.y.0` feature line** (e.g. target `4.9.19` → `minMuleVersion 4.9.0`). This is the platform-correct form: `minMuleVersion` declares the *features* the app needs, scoped to the minor line — ACB and Studio write it the same way, and the Introspection Service depends on it. `<app.runtime>` keeps the full patch version. The test-runtime hazard the floor would otherwise create is neutralized by the `<runtimeVersion>${app.runtime}</runtimeVersion>` pin above. `javaSpecificationVersions` always ensured to contain the target Java (the array is **inserted if absent**).

- Update mule-artifact.json (minMuleVersion, javaSpecificationVersions)
- Update pom.xml (runtime version, Java version, connector versions, plugin versions)
- Apply the parent-POM mode chosen at Step 12 to any ancestor POM that owns a connector version (`apply_parent_pom_fork.mjs --phase=edit`) — fork mode bumps the versions in local copies under `parent-fork/` (shared parents untouched), direct mode edits the owning ancestors in place with their `<version>` left untouched (and a higher POM that defines a connector property only with the operator's explicit consent, `--allow-higher-edit`; exit 2 and nothing written otherwise); verified. Step 18 re-verifies after a green build.

---

## Step 14.5: Verify Pins Took (hard gate)

> If timing mode is on, first run: `node <skill-dir>/scripts/step_timer.mjs mark 14.5`

The writes above are done; now prove Maven actually resolves each connector to its **target** version **before** spending a full build on it. `apply_parent_pom_fork.mjs`'s own verify re-runs the static walk, but the static walk shares the discovery blind spot — it can't see an imported BOM or a stale `~/.m2` overriding a pin. `mvn dependency:tree` is the authority on the resolved value: it answers the one question that matters here — *did the edit take?* This is the acceptance test for Step 14.

```bash
# Reads tmp/target-connectors.json; runs `mvn dependency:tree` against the POMs
# as just written. Must run AFTER Step 14's writes and BEFORE the Step 16 build.
node <skill-dir>/scripts/verify_dependency_tree.mjs . --against=target
```

Exit codes: **0** every connector resolves to its `targetVersion` — proceed to Step 15/16; **1** operational error (Maven missing / tree failed / `target-connectors.json` unreadable) — stop and resolve (if `authFailureSuspected` or `networkTimeoutSuspected` is `true`, handle it as the script table describes; the pins are already written, so after a fix re-run this gate rather than restarting the upgrade); **2** one or more pins did **not** take. Unlike Step 12.0, this gate is **HARD**: on exit 2, **STOP — do not proceed to the build.** A build on wrong versions would pass packaging and hand back a false green, hiding the defect until deploy.

On a mismatch, read `tmp/dep-tree-verify-target.json` and act on `mismatches[]`:
- Each entry names the connector, the `expected` target, what Maven actually `resolved`, and the `likelyCause`. A `managedFrom` value means an imported BOM / `<dependencyManagement>` outside the edited site is winning — the edit hit the wrong POM.
- Fix at the source, then re-run this gate: if the real owner is an ancestor the walk mislabeled, correct provenance and re-run `apply_parent_pom_fork.mjs --phase=edit`; if it's an imported BOM outside the local chain, this is the same class the Step 12.0 soft gate should have surfaced — raise to the operator (the version can't be pinned by editing local POMs; the BOM itself must change or the connector be pinned explicitly in the child).
- `resolvedOnlyByTree[]` / `missingFromTree[]` are informational here; a blocked connector (no `targetVersion`) is intentionally not diffed.

Only advance to Step 15/16 once this gate exits 0 (or the operator has explicitly accepted a documented, unfixable-locally discrepancy).

---

## Step 15: Update Application Code

> If timing mode is on, first run: `node <skill-dir>/scripts/step_timer.mjs mark 15`

Apply the edits enumerated in `tmp/upgrade-plan.md` **mechanically** — no new discoveries, no new choices. Everything that could require user input was resolved during planning. Use `references/llm-prompts.md §1` verbatim as the per-op model prompt (it is self-contained per operation, so it doesn't need to re-open files).

**Global constraints (apply to every edit below):**
- Preserve business intent — `doc:name`, DataWeave payloads, `config-ref` values, error-handler shapes must survive unchanged.
- Never modify unrelated elements.
- Never invent an operation, attribute, or child element that isn't in the plan / Mode-B / Mode-C JSON.
- Never edit `xsi:schemaLocation` — the deterministic `apply_connector_pin.mjs` (Step 14) owns it.
- Never re-open a decision the plan already made — if a decision looks wrong, HALT and route back to Step 12.

### 15.1 Flow-XML edits (plan §Operations + §Configs)

**Per-operation** — for each op in the plan:

1. If the op is `true-removal — operator attention required`, use `AskUserQuestion` at edit time to confirm the manual rewrite path. Never guess a rename here; that decision belongs in the plan.
2. Open `usage_sites[i].file` at its `line` with the `Read` tool (grab ~10 lines each side for context).
3. `Edit` the element in place per the plan's contract: element rename (prefix + local-name); attribute renames from `.attributes[].attributeName`; attribute → child-element promotions from `.childElements[]`; drop removed attributes; insert new-required attributes/children with the plan's default; rewrite `<on-error-propagate type="…">` / `<on-error-continue type="…">` per the plan's error-type map.
4. **Preserve** `doc:name`, DataWeave payloads, `config-ref` values, and other unrelated children.
5. If the namespace prefix changed, update the `xmlns:<oldprefix>` → `xmlns:<newprefix>` binding on the flow's root `<mule>` element. Do NOT touch `xsi:schemaLocation`.


**Per-config** — for each (config, provider) pair in the plan:

1. Rewrite the config element's local-name to the plan's Mode-C `.elementName`.
2. Rewrite the connection element's local-name to the plan's provider `.elementName` from Mode-C.
3. Apply the attribute renames on the connection element from the plan.
4. If the namespace prefix changed, rewrite the config's element prefix — the local-names above are unchanged.

**After all edits above, verify every touched file is namespace-well-formed (per-file gate).** Run this on each file edited in the per-operation and per-config passes above. **`xmllint --noout` alone is not a gate** — it reports an unbound namespace prefix (e.g. `doc:name` with no `xmlns:doc` on the root) as a *warning* and still **exits 0**, so an exit-code / `&& echo ✅` check passes on XML that the Mule 4.9+ build-time AST parser (`mule-maven-plugin` `process-classes`) will reject. Grep the stderr and fail on any namespace error:

```bash
errs="$(xmllint --noout "$file" 2>&1)"
if printf '%s' "$errs" | grep -qE 'namespace error|not defined|not bound'; then
  echo "❌ $file — unbound namespace prefix:"; printf '%s\n' "$errs"; exit 1
fi
```

The defect is any prefixed element or attribute (`<ee:transform>`, `doc:name`, `db:config`, …) whose prefix is not declared on an in-scope ancestor — a latent problem that `mule-maven-plugin` 3.x never parsed at build time but 4.9+ does. The error text names the offending prefix; fix by adding that prefix's `xmlns:<prefix>="<namespace-uri>"` binding to the root `<mule>` element (look the URI up from a working flow file or the connector's Mode-A `.namespace`). A frequently-seen instance is `doc:name` without `xmlns:doc="http://www.mulesoft.org/schema/mule/documentation"`. Never delete the prefixed attribute/element to silence the error.

> **Scope limit (known gap):** this gate only runs on files Step 15 actually edits. A latent unbound prefix in a flow file the plan never touches will slip past it and fail the build at Step 16. The Step 3.5 XML-hygiene gate (Phase 1) is what closes that hole by scanning **every** flow file up front — this per-file gate is the second line of defense on edited files.

### 15.2 DataWeave edits (plan §DataWeave downstream impact)

Apply exactly the DW rewrites enumerated in the plan:
- Sites where the plan proposes a rewrite (Mode-B `.output*` gave a sibling-rename mapping) → apply the `Edit` as written.
- Sites flagged `SITE FLAGGED FOR OPERATOR` → the plan couldn't determine a shape mapping. Surface via `AskUserQuestion` at edit time — do NOT silently rewrite.

Connector-specific hot spots to sanity-check even when the plan didn't flag them: `db:select` column-case flips across driver versions; Java 17 stricter number/date coercion (`as Number`, `now() as String`); `error.errorType.identifier` string content changes (`SFDC:…` → `SALESFORCE:…`, etc.).

### 15.3 MUnit edits (mirror the plan's §Operations + §DataWeave downstream impact + §Connector-wide error type renames)

> **MUnit *version* bumps are NOT here.** The `<munit.version>` property, `munit-maven-plugin`, and `munit-runner`/`munit-tools` dependency versions are bumped deterministically by `apply_runtime_bump.mjs` in Step 14 (from `.munit.to`). This section covers only MUnit **test-content** edits driven by connector op renames / shape changes — never hand-edit a MUnit version here.

MUnit has no dedicated plan section — its edits fall out of the same op renames, output-shape changes, and error-type renames the flow edits use. For every op the plan will rewrite, review each `src/test/munit/**.xml` that references it:
- Update `<munit-tools:mock-when>` `processor` attributes to the NEW element name (e.g. `processor="salesforce:query"`).
- Update mocked `<munit-tools:then-return>` payload shape if Mode-B `.output*` indicates a schema change.
- Update `<munit-tools:assert-that>` expressions that read op-response fields flagged in the plan's DW section.
- Update `<munit-tools:fail>` and `<on-error-propagate type="…">` in MUnit error paths per the plan's error-type map.

`mvn test` (Step 17) is the authoritative gate for these edits.

### 15.4 Custom Java edits (plan §Custom Java downstream impact)

Apply exactly the source rewrites the plan enumerated from Step 8a — no new discoveries, no new choices (everything requiring judgment was resolved during planning). These are ordinary `Edit`s to `.java` files plus any dependency add the plan specified:

- **Source rewrites** — for each `file:line` bullet, `Read` the file for context, then `Edit` the offending API to the plan's proposed replacement (e.g. `javax.xml.bind.*` import → the `jakarta.*` equivalent, `Class.newInstance()` → `getDeclaredConstructor().newInstance()`, `new String(bytes)` → the charset-explicit form). Preserve behavior — a charset/locale fix must pin the value the code relied on implicitly, not an arbitrary one.
- **Dependency adds** — when the plan says a removed JDK module needs a standalone dependency, add the exact `<dependency>` coordinate the plan named to `pom.xml`. This is the only case where Step 15 touches `pom.xml` for a non-version reason; it is still a plan-approved edit, not a discovery.
- **Never edit an 8b (FLAG) item here.** Runtime-only surfaces (Spring beans, Serializable state, security/TLS, log4j appenders, JDK-module reflection) were flagged for the operator, not fixed. If a build/test failure later implicates one, HALT and route back to Step 12 — do not silently rewrite a flagged site.

`mvn clean package` (Step 16) is the gate for `src/main/java` edits; `mvn test` (Step 17) is the gate for `src/test/java` and MUnit-Java edits. A compile-clean build does **not** clear the 8b runtime surfaces — those remain the operator's confirmed risk.

Summary of what Step 15 touches:

- Update flows for connector operation changes (based on Step 7 analysis)
- Update configuration components for config changes
- Update DataWeave scripts for compatibility issues (based on Step 9 analysis)
- Update custom Java classes for version incompatibilities (based on Step 8 analysis)
- Update MUnit test files for connector changes (based on Step 10 analysis)

Use metadata from `describe-connector` to ensure operations, configs, and attributes match new connector versions.

---

## Step 16: Build Loop

> If timing mode is on, run `node <skill-dir>/scripts/step_timer.mjs mark 16` before **each** build attempt — the script numbers the attempts (16#1, 16#2, …). Put the mark in the previous response (the one that applied the fix), never in the response that runs `mvn`.

Bounded recovery loop with a **5-retry** cap. `mvn clean package -DskipTests` BUILD SUCCESS is packaging-only — it validates that (a) XSDs parse, (b) DataWeave compiles, (c) the `.jar` packages. It does NOT execute any flow, hit any external system, or run MUnit. Step 17 (`mvn test`) is the real runtime gate.

- Create the log directory once, before the first attempt: `mkdir -p tmp/mvn-failures` — nothing else creates it, and a `tee` into a missing directory writes no log and makes the step exit non-zero even on `BUILD SUCCESS`. Steps 17 and 18 log there too.
- Refresh the Exchange session credential first (each `Bash` call is a fresh shell, so this is re-run every retry too): `MVN_SETTINGS=$(node scripts/write_maven_settings.mjs | jq -r '.path // empty')`
- Run `JAVA_HOME=$(jq -r .javaHome tmp/resolve-jdk-<target-java>.json) mvn ${MVN_SETTINGS:+-s} ${MVN_SETTINGS:+"$MVN_SETTINGS"} -Daether.connector.requestTimeout=120000 -Daether.connector.connectTimeout=30000 -Daether.transport.http.requestTimeout=120000 -Daether.transport.http.connectTimeout=30000 clean package -DskipTests 2>&1 | tee tmp/mvn-failures/build-<attempt>.log` — set `JAVA_HOME` inline to the target JDK (each `Bash` call is a fresh shell; an earlier `export` does not carry over). Immediately after, run `node scripts/cleanup_maven_settings.mjs "$MVN_SETTINGS"` to remove the temp credential file.
- If BUILD SUCCESS → advance to Step 17.
- If BUILD FAILURE → **do not ad-hoc patch.** Enter the classifier below (16.1). Almost every mvn failure is an XSD/DSL mismatch whose fix is already in the metadata collected during Plan Phase (Mode-A / Mode-B / Mode-C JSON) — structured recovery reuses that data instead of re-guessing. Apply **one** targeted edit, then re-run `mvn` in a NEW response.

### 16.1 Failure classifier — parse, classify, fix from metadata

**Parse the failure** — extract from the Maven output (save the raw output to `tmp/mvn-failures/build-<attempt>.log`):

| Field | Where it appears | Example |
|---|---|---|
| `file` | `[ERROR] Could not load flow: file:.../src/main/mule/<flow>.xml`, or `[ERROR] … error while parsing the given file '<name>.xml'` (the `Full list:` lines below it hold the errors) | `/…/src/main/mule/example.xml`, `global.xml` |
| `line`, `col` | `cvc-*: … [file:line:col]`, `line N column M`, or `SAXParseException; lineNumber: N; columnNumber: M` | `line 23 column 4` |
| `error_code` | `cvc-complex-type.<N>.<N>` / `cvc-enumeration-valid` / `cvc-datatype-valid.1.2.1` | `cvc-complex-type.3.2.2` |
| `element` | The `<prefix:name>` in the message | `<salesforce:basic-connection>` |
| `attribute` | The attribute (if any) named in the message | `securityType` |
| `expected` | For enum/type errors, allowed values | `[BASIC_AUTH, OAUTH_JWT, ...]` |

**Classify** into one of these classes and fix from the cited metadata:

0. **auth failure or network timeout (not a code defect)** — a 401/403 while Maven transfers an artifact, or a timeout reaching a repository. **Classify it before anything else** — save the raw output to the attempt log, then run `node <skill-dir>/scripts/classify_mvn_failure.mjs tmp/mvn-failures/build-<attempt>.log` (JSON: `kind`, `repoId`, `url`, `artifact`, `hint`, plus `timeoutType` for `network-timeout`). It only reads `[ERROR]` lines and unprefixed stack-trace lines (`Caused by: …`), not `[INFO]` / `[WARNING]` chatter, so the harmless `401`s Maven logs on healthy builds (`(401 kB at 2.0 MB/s)`, `flows.xml:[401,25]`, an ignored anonymous 401 from an EE repo) are not auth failures. No code edit fixes any of these and **none counts against the 5-retry budget**:
   - `exchange-auth` — the Anypoint CLI session expired (`write_maven_settings.mjs` can only forward whatever credential the live session reports). Tell the user, and ask permission to re-authenticate the Anypoint CLI (the credentials are set as in Prerequisites; the user may need to do it themselves). Retry `mvn` only after they confirm.
   - `mulesoft-ee-auth` / `other-repo-auth` — a **different** repository (e.g. MuleSoft's `private` / `releases-ee` Nexus) rejected the build. Re-logging in does NOT help: those repos need the user's own Enterprise repository credentials in `~/.m2/settings.xml`, and the Exchange token is not accepted there. Stop, show the user the `hint` from the classifier verbatim, and wait. Do not re-authenticate the CLI, and do not create, guess, copy or reuse credentials (see the guardrails in Step 17).
   - `network-timeout` — Maven timed out reaching `repoId` (`url`) for `artifact` (`timeoutType` `read` = it stopped answering, `connect` = it could not be reached). The app is not at fault: edit no source, and spend no retry. Re-run the same `mvn` command once, unchanged, in a NEW response (what was already downloaded is cached, so it resumes where it stopped); the re-run reuses the same `<attempt>` number and overwrites `build-<attempt>.log`. The one re-run is per occurrence: a second consecutive timeout on that same attempt stops here: tell the user it is a network timeout reaching `repoId` (`url`) for `artifact`, show the `hint` verbatim, and ask them to check network, VPN or proxy access to that repository and then resume at this build step (the pom has already been changed, so do not restart the upgrade). If the user gives up, undo any parent-POM change first, as under "Retry cap and halt" below (`apply_parent_pom_fork.mjs . --phase=rollback`). Do not run the Trigger A/B probes: they reach the same repository.
   - `munit-maven-incompat` — MUnit 2.x crashed on Maven 3.9.x (`NullPointerException: modelCacheFactory cannot be null`). Step 16 builds with `-DskipTests`, so the MUnit `test` goal should not run here; if it did, the build is not the one this step assumes. It is a toolchain incompatibility, not a code defect: edit no source, spend no retry, and stop, showing the `hint` verbatim.
1. **attribute-rename** — `cvc-complex-type.3.2.2` "Attribute '<X>' is not allowed to appear in element '<prefix:op>'". Fix source: `tmp/connector-metadata/<nick>-new-<op>.json` → `.attributes[].attributeName`. Recovery: find a plausible NEW attribute (Levenshtein-close or same semantic role) and edit the site; if the plan already picked a mapping, apply the plan's. Common case: `http:listener` `method="X"` → `allowedMethods="X"` (the rename applies to the listener **source** only — `http:request` keeps `method`, so do not touch request sites).
2. **missing-required-child** — `cvc-complex-type.2.4.a/b` "Invalid content was found starting with element '…'. One of '{…}' is expected". Fix source: `…-new-<op>.json` → `.childElements[]`. Recovery: an OLD attribute (e.g. `content="#[payload]"`) is now a child element (`<prefix:content>#[payload]</prefix:content>`) — rewrite accordingly.
3. **element-rename** — `cvc-elt.1.a` "Cannot find the declaration of element '<prefix:op>'". Fix source: `<nick>-new.json` → `.operations[]` / `.sources[]`. Recovery: if the plan already picked a rename target, apply it; otherwise the plan missed the rename — go back to Step 12, do NOT guess.
4. **connection-provider element name** — same code shape as (3) but inside a `<prefix:config>` block. Fix source: `…-new-<config>-<provider>.json` → `.elementName` (config) and `.connectionProviders[] | select(.name == "<provider>") | .elementName` (connection). Recovery: rewrite to Mode-C's `.elementName`. Bounded and deterministic — never guess from the SDK identifier.
5. **enum-value** — `cvc-enumeration-valid` "Value '<X>' is not facet-valid with respect to enumeration '[…]'". Fix source: the parsed message carries allowed values; cross-reference the per-op JSON's `.attributes[].allowedValues`. Recovery: pick the NEW enum value that maps to the OLD one (usually a rename — `BASIC` → `BASIC_AUTH`), or `AskUserQuestion` if genuinely ambiguous.
6. **xsi:schemaLocation URL** — `SAXException` "schema_reference.4" or `cvc-elt.1.a` on the `<mule ...>` root, with a `.../current/mule-<name>.xsd` URL that 404s. Fix source: `tmp/connector-versions/<nick>.json` (pinned GAV) + the **pinned-namespace ground truth** for the failing connector. That ground truth is the no-suffix `tmp/connector-metadata/<nick>.json`, which is NOT written up front (Step 14 no longer re-describes every connector). Re-describe the **one** failing connector now, on demand — Java 17+ required, same as Step 7. Pin the JDK **inline** (this is a single one-shot call, not the Step 7 fan-out, and each `Bash` call is a fresh shell — an earlier `export` may not have carried over); the script itself hard-refuses < Java 17:
   ```bash
   JAVA_HOME=$(jq -r .javaHome tmp/resolve-jdk-<target-java>.json) node <skill-dir>/scripts/describe_connector.mjs "<nick>"        # no -new suffix → writes tmp/connector-metadata/<nick>.json
   ```
   Then read `<nick>.json` → `.namespace.uri`. Recovery: re-run `apply_connector_pin.mjs <nick> .` (it reads `<nick>-new.json` for the namespace and rewrites the URL deterministically). Do NOT hand-edit `xsi:schemaLocation`.
7. **pom / plugin / runtime** — anything from the reactor before the app loads (`mule-maven-plugin` not found, `${app.runtime}` unresolved, `javaSpecificationVersions` mismatch, missing artifact in the local repo). Fix source: `tmp/upgrade-targets.json` (`.muleMavenPlugin.to`, the Step 11a MMP); `pom.xml` + `mule-artifact.json`; `tmp/connector-versions/*.json`. Recovery: re-run `apply_runtime_bump.mjs .` (runtime/plugin property wrong) or `apply_connector_pin.mjs <nick> .` (dependency version wrong). Only hand-edit `pom.xml` when both scripts report `not-found`.
8. **unknown / other** — doesn't fit the classes above. Fix source: cross-reference `tmp/connector-metadata/*.json` + `tmp/connector-versions/*.json` with Mule 4 XSD/DSL semantics. Recovery: revisit whichever earlier phase's output the failure implicates; log reasoning in `tmp/mvn-failures/build-<attempt>-notes.md`, never in the build log (the repeat guard reads it). Fall through to `AskUserQuestion` only once the 5-retry budget is exhausted OR the same knowledge-based edit has already failed once.

Apply **one** targeted edit per retry (one `Edit`, or the ONE script re-run named in the recovery step) — do not batch. Re-run `mvn clean package` in a NEW response. On success → Step 17; on failure → increment the retry counter and re-parse.

### Repeat guard — stop rebuilding an unchanged failure

After every failed build that is **not** class 0 (auth or network timeout), and before choosing an edit, run `node <skill-dir>/scripts/fingerprint_mvn_failure.mjs tmp/mvn-failures/build-<attempt>.log` (JSON: `verdict`, `occurrence`, `kind`, `summary`, `hint`). It compares this attempt's errors with the previous attempt's — same failing goal, file, line, column and message — and keeps its state in `tmp/mvn-failures/fingerprints.jsonl`. Act on `verdict`:

- `new` → the failure is new or changed. Fewer errors, a moved line or a different element all count as progress. Fix it as usual.
- `repeat` → the same failure as the previous attempt, so the last edit did not touch it. Run the escalation probe for this symptom (Trigger A or B below) if you have not run it yet, then make ONE edit that differs from the last one — never the same edit again. If no different edit is backed by the metadata or the plan (a recovery that already ran verbatim and has nothing further to try: the Mode-C `.elementName` rewrite of class 4, the script re-runs of classes 6 and 7, or a Trigger C plan directive already applied when re-synthesis is not authorised), do not guess: HALT via `AskUserQuestion` as for `halt`, even on the second occurrence.
- `halt` → the same failure three attempts in a row (only reported for XSD parse failures). Stop and HALT by calling `AskUserQuestion` (not a plain-text list of options) with the items listed under "Retry cap and halt", whether or not both escalation probes have run: this overrides the "MANDATORY" probe rule in the next section (if timing mode is on, run `node <skill-dir>/scripts/step_timer.mjs report` first).
- `none` → no comparable error text in the log. Only the retry cap applies.

In Step 16 the guard only ends the loop earlier. The 5-retry cap is unchanged and every attempt that is not class 0 still counts against it. A class 0 failure (auth or network timeout) is not a retry, so it does not take an attempt number: after fixing the credentials (or, for a network timeout, for the unchanged re-run), run the next build as the same `<attempt>` (it overwrites `build-<attempt>.log`) and the comparison with the previous attempt carries on unbroken. Only count real failures that are not class 0 when numbering. (If a class 0 attempt was numbered anyway, the gap only restarts the count at 1: a missed `halt`, never a wrong one.) Other failures can come back as `repeat` but never `halt`, because their `[ERROR]` lines do not name the failing element: the cap, or a `repeat` with no supported different edit, ends those loops.

### Diagnostic escalation ladder — MANDATORY on opaque failures

The repeat guard above takes precedence: when it reports `halt` (or a `repeat` with no supported different edit), HALT even if a probe below has not run yet.

A "guess-fix-retry" loop that only reads the terse mvn line burns retries when the error message doesn't point at the offending file. Two failure modes are especially opaque and MUST trigger an escalation probe **before** the next code edit — not after a wasted retry.

**Trigger A — XSD "invalid content" on a pinned connector's operation/element.**
Symptom: `cvc-complex-type.2.4.a: Invalid content was found starting with element '<ns>:<op>'`.
Meaning: the flow XML calls an op that the *resolved* XSD doesn't declare. The pom pin may not have taken effect (stale local repo, transitive pin from parent POM, `current/` alias resolving to old version).

Before editing anything, run:
```bash
MVN_SETTINGS=$(node scripts/write_maven_settings.mjs | jq -r '.path // empty')
mvn ${MVN_SETTINGS:+-s} ${MVN_SETTINGS:+"$MVN_SETTINGS"} -Daether.connector.requestTimeout=120000 -Daether.connector.connectTimeout=30000 -Daether.transport.http.requestTimeout=120000 -Daether.transport.http.connectTimeout=30000 dependency:tree -Dincludes=<groupId>:<artifactId> 2>&1 | tail -20
node scripts/cleanup_maven_settings.mjs "$MVN_SETTINGS"
```
- If the probe's output has an `[ERROR]` line with `Could not transfer … from/to <repoId> (<url>): …` ending in `timed out` (`Read timed out`, `Connect timed out`, `Connection timed out`, `Operation timed out`), the probe hit a network timeout, not a version problem. Re-run this probe once, unchanged. If it times out again, stop as class 0's `network-timeout` does: tell the user it is a network timeout reaching that `repoId` (`url`), ask them to check network, VPN or proxy access to it, and resume at this build step afterwards. The probe still has to run before the next fix attempt.
- If the command itself fails with `status code: 401` / `ReasonPhrase: Unauthorized` / `Not authorized to access` → stop here, this is an expired Anypoint CLI session, not a stale/renamed op. Ask the user for permission to re-authenticate the Anypoint CLI, then re-run this probe.
- If the resolved version ≠ the pinned version → `rm -rf ~/.m2/repository/<groupPath>/<artifactId>/<staleVer>` then re-run the same `dependency:tree` probe with `-U` added.
- If versions match → the operation was genuinely renamed. Re-read the connector's Mode-B / `<nick>-op-renames.json` and apply the rename to the flow XML.

**Trigger B — opaque `ClassCastException` / `NullPointerException` with no app file in the stack.**
Symptom: `java.lang.ClassCastException: class java.lang.String cannot be cast to class java.lang.Integer` (or similar) and the stack trace lives entirely inside `org.mule.runtime.*` / `com.mulesoft.*` classes — no file/line in `src/main/mule/`.

Before editing anything, re-run with debug and grep for the failure frame + bean context:
```bash
MVN_SETTINGS=$(node scripts/write_maven_settings.mjs | jq -r '.path // empty')
mvn ${MVN_SETTINGS:+-s} ${MVN_SETTINGS:+"$MVN_SETTINGS"} -Daether.connector.requestTimeout=120000 -Daether.connector.connectTimeout=30000 -Daether.transport.http.requestTimeout=120000 -Daether.transport.http.connectTimeout=30000 clean package -DskipTests -X 2>&1 | grep -B 20 -A 3 'ClassCastException\|NullPointerException\|timed out' \
  | tee tmp/mvn-failures/build-<attempt>-debug.log
node scripts/cleanup_maven_settings.mjs "$MVN_SETTINGS"
```
If the debug log has an `[ERROR]` line with `Could not transfer … from/to <repoId> (<url>): …` ending in `timed out` (`Read timed out`, `Connect timed out`, `Connection timed out`, `Operation timed out`; the `grep` keeps these), the debug run hit a network timeout, not a probe result. Ignore `timed out` on `[DEBUG]` / `[WARNING]` lines: those are transfers Maven recovered from. Re-run this probe once, unchanged. If it times out again, stop as class 0's `network-timeout` does: tell the user it is a network timeout reaching that `repoId` (`url`), ask them to check network, VPN or proxy access to it, and resume at this build step afterwards. The probe still has to run before the next fix attempt.

Then scan the preceding 20 lines for `Creating bean` / `parsing element` / `BeanDefinition` — those name the flow-XML element being constructed (e.g. `db:pooling-profile`, `http:listener-connection`). That element is where the fix lives. Common cause: a `${property}` placeholder on an attribute the new connector version now types as `xs:int`/`xs:boolean` — quote-strip or wrap in `${int(...)}` per the Mode-B `.attributes[].type`.

**Both probes are cheap (single mvn invocation, no code changes) and MUST run before the third retry** — otherwise the loop hits its 5-retry cap while still guessing.

**Trigger C — XSD error on an element/attribute that the plan already anticipated.**
Symptom, either:
- `cvc-complex-type.2.4.a: Invalid content ... element '<ns>:<name>'` AND grep shows `Rewrite <ns>:<name> →` in `tmp/upgrade-plan.md`; OR
- `cvc-complex-type.4: Attribute '<attr>' must appear on element '<ns>:<name>'` AND grep shows `Add <ns>:<name> @<attr>=` in `tmp/upgrade-plan.md`.

Do NOT re-analyze from XSD error text and do NOT guess an enum value. `grep -A2 "Rewrite <ns>:<name>\|Add <ns>:<name>" tmp/upgrade-plan.md` for the target directive, then apply that edit verbatim. The plan was written with Mode-B/C metadata already in hand (Step 12 sub-step 2) — trust it. If the plan bullet is missing but the WARN was present in Step 11.5 (or the attribute was declared `required: true` in the Mode-B/C JSON), that's a Step 12 skip; loop back to Step 12 and re-synthesize the plan (do not paper over it with a guess in Step 16).

### Retry cap and halt

- Retry budget: **5 build failures max** (log-and-diagnostic pass counts as ½ retry — see the classifier in 16.1).
- If BUILD FAILURE persists after 5 real edit-retries with both escalation probes run, HALT via `AskUserQuestion` (if timing mode is on, run `node <skill-dir>/scripts/step_timer.mjs report` first) with:
  1. First 30 lines of the last three `tmp/mvn-failures/build-<N>.log`
  2. Dependency-tree excerpt (Trigger A) or debug stack frame (Trigger B), whichever ran
  3. Classifications applied per retry
  4. 2–4 candidate next actions (typically: pin a different connector version, revert one flow-XML edit, request a Mode-C describe of the failing config)
  If the operator gives up instead of continuing, undo any parent-POM change first: `node <skill-dir>/scripts/apply_parent_pom_fork.mjs . --phase=rollback` (Step 14 describes it; a safe no-op for an app with no parent POM), so no shared ancestor is left mutated and no stray `parent-fork/` is left behind.

---

## Step 17: MUnit Loop

> If timing mode is on, run `node <skill-dir>/scripts/step_timer.mjs mark 17` before **each** test attempt (numbered 17#1, 17#2, … by the script), in the previous response — never in the response that runs `mvn`. Skip the mark if the loop is skipped.

Runs ONLY after Step 16 reports `BUILD SUCCESS`. `mvn clean package` validates packaging only — MUnit is the authoritative runtime gate.

MUnit runs only when there is **both** a wired plugin **and** at least one suite to run. Check both — the loop's pass gate below treats a missing `MUnit Run Summary` as a FAIL, so entering the loop with zero suites would burn every retry and HALT on a healthy app.

```bash
grep -c 'munit-maven-plugin' pom.xml                    # plugin wired?
find src/test/munit -name '*.xml' 2>/dev/null | wc -l   # suites present?
```

- **plugin count `0`** → no MUnit wired. Log `no runtime validation performed — no munit-maven-plugin declared` and skip the loop.
- **plugin `>= 1` but suite count `0`** → MUnit is wired but there is nothing to run (`mvn clean test` would print "no MUnit suites found" and emit no `MUnit Run Summary`). This is **not** a failure. Log `no runtime validation performed — munit-maven-plugin declared but no suites under src/test/munit` and skip the loop.
- **plugin `>= 1` and suite `>= 1`** → MUnit has suites to run. Enter the loop.

**Prefer `mvn clean test` over bare `mvn test`.** `clean` reduces stale-cache reuse, but it does NOT guarantee the `Skipping execution of munit because it has already been run` line disappears — MUnit binds its `test` execution more than once in the reactor, so a genuine run and a later `Skipping…` line routinely co-exist in the same log. `Skipping…` on its own is NOT a failure.

**The pass gate is the totals block of the `MUnit Run Summary`, nothing else — not `BUILD SUCCESS`, not the absence of `Skipping…`, not a `Tests run:` line.** The summary MUnit prints at the end of the run looks like this:

```
[INFO] MUnit Run Summary - Product: MULE_EE, Version: 4.9.22
[INFO]  >> a-test-suite.xml test result: Tests: 3, Errors: 0, Failures: 0, Skipped: 0
[INFO]  >> b-test-suite.xml test result: Tests: 2, Errors: 0, Failures: 1, Skipped: 0
[INFO] 	 --- b-flow-returns-tier <<< FAILED
[INFO]  > Tests:   	5
[INFO]  > Errors:  	0
[INFO]  > Failures:	1
[INFO]  > Skipped: 	0
```

Grep the WHOLE log (`grep -nE 'MUnit Run Summary|> (Tests|Errors|Failures|Skipped):[[:space:]]*[0-9]' <log>`), never judge from the tail. The pattern is not anchored on `[INFO]` on purpose: a log written with ANSI color (`-Dstyle.color=always`, or a `.mvn/maven.config` that forces it) wraps the level in escape codes, and the per-suite ` >> ` lines still do not match. Read the run totals ONLY from the ` > Tests:` / ` > Errors:` / ` > Failures:` lines after `MUnit Run Summary`. **Do not gate on `Tests run:` lines**: MUnit prints one per suite (not a run total), in two different formats (`Tests run: N, Failures: N, Errors: N…` and `Tests run: N - Failed: N - Errors: N…`), so reading one of them judges a single suite. A log can hold more than one `MUnit Run Summary` (one per module in a multi-module build): **every** block must satisfy the gate, and a FAIL in any block fails the run. MUnit passes ONLY when the summary shows `> Tests:` ≥ 1, `> Errors:` 0 and `> Failures:` 0. It is a FAIL when there is NO `MUnit Run Summary` at all, or the totals show `> Tests: 0`, or `> Errors:`/`> Failures:` > 0 — even if the build says `BUILD SUCCESS`. The `>>` lines name the failing suites and the `---` lines the failing tests; a `Run failed to start:` line right after the summary header means the runtime never booted (not a test-XML failure). A trailing `Skipping execution of munit` line with a real `MUnit Run Summary` earlier in the log IS a pass.

**One `mvn clean test` per response.** Save every run's output to `tmp/mvn-failures/munit-<attempt>.log`. On failure, **classify first**: `node <skill-dir>/scripts/classify_mvn_failure.mjs tmp/mvn-failures/munit-<attempt>.log`.

- `exchange-auth` → Step 16.1 class 0: the Anypoint CLI session expired. Ask permission to re-authenticate the Anypoint CLI and retry; no retry spent, so the retry reuses the same `munit-<attempt>` number (it overwrites that log).
- `mulesoft-ee-auth` → the EE runtime MUnit boots needs artifacts only MuleSoft's private/EE Nexus serves (`mule-core-ee` → `licm`, runtime BOMs). Outside ACB/Studio, Maven can only get them with the user's own Enterprise repository credentials. **No retry is spent.** Try the Anypoint Code Builder runtime first — the one Step 13 already installed — because it needs no credentials:
  ```bash
  RT=$(jq -r '.runtimePath // empty' tmp/resolve-runtime-<target-mule>.json 2>/dev/null)   # <target-mule> = .mule.to in tmp/upgrade-targets.json
  # the MUnit plugin rejects a distribution without version.txt (ACB writes the same file); only touch an existing dir
  [ -d "$RT" ] && { [ -f "$RT/version.txt" ] || printf '%s' "<target-mule>" > "$RT/version.txt"; }
  JAVA_HOME=$(jq -r .javaHome tmp/resolve-jdk-<target-java>.json) mvn ${MVN_SETTINGS:+-s} ${MVN_SETTINGS:+"$MVN_SETTINGS"} -Daether.connector.requestTimeout=120000 -Daether.connector.connectTimeout=30000 -Daether.transport.http.requestTimeout=120000 -Daether.transport.http.connectTimeout=30000 -DruntimeLocalDistribution="$RT" clean test 2>&1 | tee tmp/mvn-failures/munit-<attempt>-local.log
  ```
  This is a one-time substitute run of the same attempt, not a new attempt. If it passes the gate, continue. If `runtimePath` is missing, or it fails again with `mulesoft-ee-auth` / `other-repo-auth`, **stop**: show the user the classifier's `hint` verbatim, report that MUnit could not be verified, and wait. Do not loop.
- `other-repo-auth` → stop and show the `hint` verbatim (a repository the skill does not know rejected the build). No retry spent.
- `munit-maven-incompat` → the MUnit plugin that ran is still **2.x**, which cannot run on Maven 3.9.x (`NullPointerException: modelCacheFactory cannot be null`): a toolchain failure, not a failing test, so none of the MUnit classes below apply and **no retry is spent**. The Step 14 MUnit bump should have moved it to 3.x or later — it also overrides a version property declared only in a local parent/grandparent, so what remains is a declaration it cannot write: check `grep -n 'munit' pom.xml` and the parent POM chain for a literal version in a shared parent POM (Step 14 prints a `WARN` for it), or a version managed by a remote parent/BOM that no local pom shows. Show the classifier's `hint` verbatim and that finding, and ask. Do not retry, and do not skip the MUnit tests.

  > **AskUserQuestion** — header `MUnit version`, question *"MUnit still runs as 2.x, which cannot run on Maven 3.9.x, and the skill cannot change the declaration that selects it ({where it is declared, from the check above}). How do you want to proceed?"*
  > Options:
  > - **I've fixed the version declaration — retry** — the user raised the MUnit version to 3.x or later where it is declared (for example in the shared parent POM) and says so. Re-run this Step 17 attempt once; it spends no retry. If it fails the same way, ask again.
  > - **Stop the upgrade** — the user will update the parent POM or BOM first.
- `network-timeout` → Maven timed out reaching `repoId` (`url`) for `artifact` (`timeoutType` `read` = it stopped answering, `connect` = it could not be reached): not a failing test, so none of the MUnit classes below apply and **no retry is spent**. Re-run the same `mvn clean test` once, unchanged, in a NEW response (what was already downloaded is cached; it reuses the same `munit-<attempt>` number and overwrites that log). If it times out again, stop: tell the user it is a network timeout reaching `repoId` (`url`) for `artifact`, show the `hint` verbatim, and ask them to check network, VPN or proxy access to that repository and then resume at this Step 17 attempt (the pom has already been changed, so do not restart the upgrade). If the user gives up, undo any parent-POM change first (`apply_parent_pom_fork.mjs . --phase=rollback`, as under Step 16's "Retry cap and halt"). Do not skip the MUnit tests or switch Maven to offline mode to get past it.
- `none` → not a credential or network problem; use the MUnit classes below.

**Credential guardrails (hard rules — an agent improvising here makes it worse).** When MUnit cannot get the Enterprise artifacts: do NOT put the Exchange/Anypoint token, a Connected App secret, or any value you found elsewhere into a `<server>` entry for an MuleSoft Nexus repo (it is rejected, and it plants a credential that does not belong there); do NOT search `settings.xml` files, Nexus config or the environment for Enterprise credentials; do NOT switch Maven to offline mode or skip/disable the MUnit plugin to get a green run (the packaging-only baseline in Step 3c is a different thing: the user approves it, it applies to the pre-upgrade baseline only, and it is never a way to pass this loop); do NOT edit `~/.m2/settings.xml` or `pom.xml` with guessed values. Credential setup belongs to the user, who obtains Enterprise repository credentials through MuleSoft Support (an Enterprise license is required).

**Spend a retry only on a recognised failure.** A retry is spent only when the log matches one of the five MUnit classes below (an `MUnit Run Summary` with failures, or a mock/assertion error naming a processor, attribute, enum value or field). A failure that matches none of them and has no `MUnit Run Summary` (dependency resolution, JVM/runtime boot errors, anything unclassified) is not test XML to be "fixed": stop after that single attempt, show the first 30 lines of the log, and ask the user via `AskUserQuestion`. Otherwise apply the same recovery approach as Step 16's classifier (16.1), but the applicable classes are narrower — MUnit failures are always inside test XML, not flow XML. The five MUnit-specific classes:

1. **attribute-rename** on `<munit-tools:mock-when processor="<prefix:op>">` — an unknown mock attribute. Fix source: `tmp/connector-metadata/<nick>-new-<op>.json` `.attributes[].attributeName`.
2. **element-rename** on `<munit-tools:mock-when processor="<prefix:oldOp>">` — the `processor` attribute names an op that no longer exists. Fix source: `<nick>-new.json` `.operations[]`; apply the plan's rename mapping.
3. **connection-provider element name** — same shape as element-rename, but inside a `<munit-tools:mock-when processor="<prefix:config>">` referring to a connection-provider element. Fix source: `…-new-<config>-<provider>.json` `.elementName`.
4. **enum-value** on a mocked payload — `<munit-tools:then-return>` returns a constant that's no longer a valid enum value. Fix source: per-op `.attributes[].allowedValues`.
5. **assertion-shape** — `<munit-tools:assert-that>` reads a field the NEW op no longer emits. Fix source: cross-reference Mode-B `.output*` keys, rewrite the JSONPath / DW read.

MUnit failures classify against the same Mode-B `.attributes[] / .childElements[] / .output*` JSON as flow-XML failures.

**Avoid rebuilding an unchanged failure.** After a recognised failure (not an auth failure or network timeout), run `node <skill-dir>/scripts/fingerprint_mvn_failure.mjs tmp/mvn-failures/munit-<attempt>.log` and act on its `verdict`. Unlike Step 16's "Repeat guard", this loop never HALTs on a repeat and has no Trigger A/B probes: `new` → fix as usual; `repeat` → the last edit did not change the failure, so make ONE edit that differs from the last. Before you do, compare the failing assertion or error in this log with the previous one by eye: the fingerprint can miss a change in an assertion shape it does not capture, and if the text differs this is progress, so fix it as `new`. If it really is the same and no different edit is backed by the metadata or the plan, do not HALT early: make a different edit anyway, even a less-supported one, and never repeat the last edit; the 6-attempt cap ends the loop. If the failing run was the `-local` substitute run above, use `munit-<attempt>-local.log`. The Step 17 fingerprint compares the `[ERROR]` lines, the `MUnit Run Summary` suite result lines, the failing test names (`--- <test> <<< FAILED`), the totals and the assertion text (`Expected:` / `but:`, `Caused by`, schema errors), and it has been checked against a real failed-assertion log (MUnit 3.7.6) and one embedded-container error log: it never reports `halt`, and the 6-attempt budget below is the only stop.

**Retry budget: 6 attempts.** MUnit failures are more diffuse than XSD/DSL failures (test authoring style varies, and one op change often touches multiple mocks), so the budget is looser than Step 16's 5-retry cap. After the 6th failed `mvn clean test`, HALT via `AskUserQuestion` (if timing mode is on, run `node <skill-dir>/scripts/step_timer.mjs report` first) with the last three `tmp/mvn-failures/munit-<attempt>.log` excerpts (first 30 lines each), classifications, edits applied, and 2–4 candidate next actions.

Do NOT attempt a 7th retry without user direction. Treat repeated failures as a signal that the plan missed a Mode-B / Mode-C detail, not as noise to retry through.

- Refresh the Exchange session credential first: `MVN_SETTINGS=$(node scripts/write_maven_settings.mjs | jq -r '.path // empty')`
- Run `JAVA_HOME=$(jq -r .javaHome tmp/resolve-jdk-<target-java>.json) mvn ${MVN_SETTINGS:+-s} ${MVN_SETTINGS:+"$MVN_SETTINGS"} -Daether.connector.requestTimeout=120000 -Daether.connector.connectTimeout=30000 -Daether.transport.http.requestTimeout=120000 -Daether.transport.http.connectTimeout=30000 clean test 2>&1 | tee tmp/mvn-failures/munit-<attempt>.log` — pin the MUnit run to the resolved target JDK inline, same as Steps 3c and 16; the log feeds the classifier above
- Confirm every `MUnit Run Summary` block's totals show `> Tests:` ≥ 1, `> Errors:` 0, `> Failures:` 0 — `BUILD SUCCESS` alone is not a pass, and a per-suite `Tests run:` line is not the run total
- Run `node scripts/cleanup_maven_settings.mjs "$MVN_SETTINGS"` to remove the plaintext credential from /tmp
- Fix MUnit tests
- Repeat, within the 6-attempt cap, until the MUnit gate passes

---

## Step 18: Verify the Parent-POM Changes

> If timing mode is on, first run: `node <skill-dir>/scripts/step_timer.mjs mark 18`

**Conditional:** Only relevant when Step 14's `apply_parent_pom_fork.mjs --phase=edit` reported one or more owning ancestors — i.e. its output `owners[]` was non-empty (`jq '.owners | length' tmp/parent-pom-edit.json`). If the app is child-only, the edit phase printed "nothing to do"; skip to Step 19.

At this point the build is **green** (Steps 16/17 passed) against the connector/runtime versions Step 14 wrote — into the app's local copies of the parent POMs (fork mode) or into the shared parents in place (direct mode). Everything was written in Step 14, **before** the build, so the verify below **writes no POM**, and no `<version>` is bumped and no `<parent>` is repointed here. Run it with the mode read from `tmp/upgrade-targets.json` (`.parentPom.mode`):

```bash
node <skill-dir>/scripts/apply_parent_pom_fork.mjs . --phase=verify    # direct mode with persisted consent: append --allow-higher-edit
```

Prints a short summary; the full result is written to `tmp/parent-pom-verify.json`. It re-resolves every ancestor-owned connector from the app's perspective and, per mode:
- **Fork:** each original ancestor POM is byte-identical to the sha256 recorded at copy time (Step 14, `tmp/parent-pom-edit.json` `originals[]`), the app's `<parent>` chain resolves through the `parent-fork/` copies in order, and the app's `<parent><version>` is the fork copy's version.
- **Direct:** no ancestor's own `<version>` moved from its Step-14 snapshot — including a higher POM edited with the operator's consent (pass `--allow-higher-edit` when it was persisted so that POM is checked too).

A non-zero exit means a precondition does not hold (e.g. an original was modified, the app no longer resolves through the copies) — each failing check has a `message` (also on stderr). Relay it to the operator; do **not** hand-edit POMs or versions to get past it. Run Step 14's `--phase=rollback` if the operator wants the change undone.

**Confirm with a re-build.** The script's check is a *static* verify (it re-resolves the chain and checks the originals' hashes), not a compile. Since every other mutating step ends in a build gate, close this one too — re-run the build once, pinned to the target JDK exactly as in Step 16, and require `BUILD SUCCESS` before cleanup:

```bash
mkdir -p tmp/mvn-failures
MVN_SETTINGS=$(node scripts/write_maven_settings.mjs | jq -r '.path // empty')
JAVA_HOME=$(jq -r .javaHome tmp/resolve-jdk-<target-java>.json) mvn ${MVN_SETTINGS:+-s} ${MVN_SETTINGS:+"$MVN_SETTINGS"} -Daether.connector.requestTimeout=120000 -Daether.connector.connectTimeout=30000 -Daether.transport.http.requestTimeout=120000 -Daether.transport.http.connectTimeout=30000 clean package 2>&1 | tee tmp/mvn-failures/confirm-build.log
node scripts/cleanup_maven_settings.mjs "$MVN_SETTINGS"
```

This catches a `<parent>`/`<relativePath>` link that verifies statically but won't actually resolve (e.g. `<relativePath>` not pointing at the copied ancestor, or a sibling GAV mismatch). If it fails, fix the `<parent>`/`<relativePath>` link — do **not** hand-edit versions — and re-run before proceeding to Step 19. If it fails with a `network-timeout` (`node <skill-dir>/scripts/classify_mvn_failure.mjs tmp/mvn-failures/confirm-build.log`), that is not a link problem: re-run once unchanged (overwriting that log), and if it times out again, stop: tell the user it is a network timeout reaching `repoId` (`url`) for `artifact`, show the `hint` verbatim, and ask them to check network, VPN or proxy access to that repository and then resume at this confirm build (the pom has already been changed, so do not restart the upgrade). If the user gives up, undo the parent-POM change first with `apply_parent_pom_fork.mjs . --phase=rollback`, as under Step 16's "Retry cap and halt".

Then tell the operator plainly, per mode (Step 20 carries the same text into the final summary):
- **Fork:** the fork is **local to this app** — `parent-fork/<artifactId>/pom.xml` for each copied POM (list them from `jq -r '.copies[].destRel' tmp/parent-pom-edit.json`). The shared parent POMs were not modified, so other apps keep resolving the old versions. To share this upgrade with other apps, **promote the copy to the real parent** (copy its connector changes into the shared parent POM or publish it) — the skill does **not** publish or do that.
- **Direct:** each shared parent POM named in the edit result's `IN PLACE` warning (`jq -r '.warnings[]' tmp/parent-pom-edit.json` — only POMs where a version really changed; an owner that merely declares the dependency was snapshotted but not modified) was **edited in place**; other apps that use it through a relative path pick up the new connector versions on their next build and may fail or behave differently — upgrade them too.

The skill never runs an `anypoint-cli` / `mvn deploy` publish on the operator's behalf.

---

## Step 19: Clean Up Workspace `tmp/`

> If timing mode is on, first — in its own response, before any `rm` — run `node <skill-dir>/scripts/step_timer.mjs mark 19 && node <skill-dir>/scripts/step_timer.mjs report`. This writes the table; `tmp/` is not involved, so the timing files survive the cleanup. Remember the printed `upgrade-timing.md` path for Step 20.

Delete `tmp/` **only** after Step 16 reported `BUILD SUCCESS` and Step 17 recorded its MUnit verdict — the state files are useful for diagnosing failures, so do not clean them up mid-flight.

Run the two removals as **two separate responses**, one `rm` each — never chain them into one command, and never bundle with `mvn` or the completion signal. Both targets are gitignored, so a denial is harmless.

```bash
rm -r tmp/
```

Then, in a separate response, the ephemeral fast-xml-parser install from Step 7. Resolve the same physical path the install used (`pwd -P`), so the `rm -rf` targets the dir the package actually landed in:

```bash
rm -rf "$(dirname "$(cd "<skill-dir>" && pwd -P)")/node_modules"
```

---

## Step 20: Declare Completion

**Its own response.** No `mvn`, no `rm`, no other tool calls. This response's only job is the three-line summary (plus the conditional lines below). Preconditions:

1. Step 16 last returned `BUILD SUCCESS` on the upgraded project.
2. Step 17 either recorded `mvn test` passed OR wrote a `no runtime validation performed — …` skip note (no plugin, or plugin wired but no suites).
3. Step 19's two cleanup removals (`rm -r tmp/`, then `rm -rf` the ephemeral `node_modules`) each already ran in their own previous response.

Emit exactly three lines (plus the conditional deployment-tag and timing lines at the end of this list):

1. `BUILD SUCCESS` with the path to `target/<project>-*.jar`.
2. MUnit verdict from Step 17 (`mvn test: all passing` OR the exact `no runtime validation performed — …` skip note Step 17 logged: no plugin, or plugin wired but no suites under `src/test/munit`).
3. One-line from-to summary: `Mule <from> → <to>, Java <from> → <to>, connectors: <C> of <total> updated` — read the from/to values from `tmp/upgrade-targets.json` (`.mule.from`/`.mule.to`, `.java.from`/`.java.to`) before Step 19 removed it, or from your locked target in Step 4c. **`<C>` is the count of connectors that actually changed version** (`target-connectors.json .connectors[] | changed == true`) and `<total>` is all connectors in scope — so an already-latest connector (e.g. `email 1.8.0 → 1.8.0`, `changed == false`) is counted in `<total>` but not in `<C>`, and the number can never read as if every connector was bumped. Capture both counts from `target-connectors.json` **before** Step 19 removes `tmp/`. When `<C>` equals `<total>` (everything changed) this naturally reads `N of N updated`.
4. **Only when Step 14 left a deployment-tag `WARN`** (`scope: "deployment-targets"` in its output — capture it before Step 19 removes `tmp/`): `Deployment tags still to update before deploying: <element>[@profile] muleVersion=<current> (target <mule.to>/Java <java.to>), …`. Omit when every deployment tag is aligned, written or explicitly kept.
5. **Only when timing mode is on:** `Timing: <path to upgrade-timing.md>` (the path Step 19's `report` printed). Omit this line entirely in a normal run.

Do NOT include per-file diffs, "what was done" recaps, or speculative "next steps" — the user can read the diff.

Present final summary:
- Target versions achieved (Java, Mule Runtime)
- Connectors updated (count and versions)
- Build status: SUCCESS
- Tests status: ALL PASSING
- Deployment tags (only when any remained not aligned): each `WARN` from Step 14's deployment-targets entry — the tag, its current value and the target it should match
- Parent POM (only when Step 18 ran; capture the mode and `copies[].destRel` / `owners[].pomPath` before Step 19 removes `tmp/`): **fork** — the fork is local to this app (name the `parent-fork/<artifactId>/` directories and the copied POMs); sharing the upgrade with other apps means promoting the copy to the real parent, which the skill does not do. **direct** — say plainly which shared parent POM(s) were edited in place (those named in the `IN PLACE` warning of `tmp/parent-pom-edit.json`, not every `owners[].pomPath`) and that other apps using it will pick up the new connector versions on their next build. When `needsHigherEdit[]` in `tmp/parent-pom-edit.json` was non-empty (operator consented), name each `definedInPom` that was edited and say it affects **every** app that inherits from it, not only apps using the direct parent.
- Next steps: review changes, commit, deploy

---

## Troubleshooting

**anypoint-cli-v4 not found:** `npm install -g anypoint-cli-v4-public`

**DX plugin not found:** `anypoint-cli-v4 plugins:install @salesforce/anypoint-cli-dx-mule-plugin`

**Runtime path required:** first use of `dx mule describe-connector` or related commands prompts for runtime location. The path is saved to `~/.mule-dx/config.json`.

**Parent POM not available:** the parent POM must be accessible locally to resolve inherited versions. Do **not** attempt to download it — ask the user to make it available locally, then re-run Step 2.

**Connector not in Exchange:** cannot upgrade automatically. Flag as blocker and inform user.

**Build fails after version update:** review connector operation changes from describe-connector output. Update flow XML to match new operation signatures.

**MUnit tests fail:** update test mocks and assertions to match new connector operation signatures and response shapes.

---

## Quick Reference

`<skill-dir>` below is the absolute path you were given in the "skill is now active" message. Use it consistently — do not construct relative `../scripts/...` paths.

```bash
# Step 1 — validate prerequisites (writes tmp/upgrade-prereqs.json; non-zero exit => STOP)
node <skill-dir>/scripts/validate_prerequisites.mjs .

# Step 2a — detect current Mule Runtime version (writes tmp/current-mule-version.json)
node <skill-dir>/scripts/detect_current_mule_version.mjs .
# When Step 2a needs a prompt (or Step 3a correction): persist the user's answer (sets belowFloor if < 4.3)
node <skill-dir>/scripts/detect_current_mule_version.mjs . --user-version <v>

# Step 2b — detect current Java version (writes tmp/current-java-version.json)
node <skill-dir>/scripts/detect_current_java_version.mjs .
# When Step 2b needs a prompt (or Step 3a correction): persist the user's answer
node <skill-dir>/scripts/detect_current_java_version.mjs . --user-version <n>

# Step 3b — ensure the current Java JDK is available (writes tmp/resolve-jdk-<major>.json)
# MAY download over the network; pass --no-download to only detect an installed JDK.
node <skill-dir>/scripts/resolve_jdk.mjs <current-java-major> .

# Step 3c — detect current MMP version (writes tmp/current-mmp.json; needsPluginBump=true when MMP is 3.x)
# 3.x can't run on Maven 3.9+ → Step 3c bumps MMP to latest 4.x for the baseline build only.
node <skill-dir>/scripts/detect_current_mmp_version.mjs .

# Step 3c — detect current MUnit version (writes tmp/current-munit.json; needsMunitBump=true when MUnit is 2.x)
# 2.x crashes on Maven 3.9.x → Step 3c swaps in the latest 3.x for the baseline build only
# (set_munit_version.mjs, one shared backup/revert of pom.xml with MMP Case B), or builds packaging-only (-DskipTests)
# after the user agrees. Each step is its own Bash call; values live in tmp/ files (latest-mmp.txt, latest-munit.txt),
# never in shell variables. Full three-call recipe and retry rules: Step 3c.
node <skill-dir>/scripts/detect_current_munit_version.mjs .

# Step 3c — baseline build on the resolved JAVA_HOME (must be BUILD SUCCESS)
MVN_SETTINGS=$(node <skill-dir>/scripts/write_maven_settings.mjs | jq -r '.path // empty')
JAVA_HOME=$(jq -r .javaHome tmp/resolve-jdk-<major>.json) mvn ${MVN_SETTINGS:+-s} ${MVN_SETTINGS:+"$MVN_SETTINGS"} -Daether.connector.requestTimeout=120000 -Daether.connector.connectTimeout=30000 -Daether.transport.http.requestTimeout=120000 -Daether.transport.http.connectTimeout=30000 clean package 2>&1 | tee tmp/baseline-build.log
node <skill-dir>/scripts/cleanup_maven_settings.mjs "$MVN_SETTINGS"

# Step 4 — recommend a target (writes tmp/target-versions.json)
node <skill-dir>/scripts/resolve_target_versions.mjs .

# Step 4 — validate a user-requested target (only when the user named one; never invent one)
TARGET_MULE=<user-requested-mule> node <skill-dir>/scripts/resolve_target_versions.mjs .

# Step 5a — extract connector deps from the POM + local parent chain
# (writes tmp/connectors.json; advisory, always exits 0 — branch on connectors[]/needsUserPrompt)
node <skill-dir>/scripts/extract_connectors.mjs .

# Step 5b — check the CURRENT version's Java support in Exchange
# (writes tmp/connector-java-compat.json; non-zero exit => STOP)
node <skill-dir>/scripts/check_connector_java_compat.mjs .

# Step 6 — resolve the LATEST target-compatible version per connector
# (reads the target from tmp/target-versions.json options[0]; writes tmp/target-connectors.json; non-zero exit => STOP)
node <skill-dir>/scripts/resolve_target_connectors.mjs .

# Step 6 — resolve against a user-confirmed target instead of options[0]
# (use the confirmed pair from tmp/target-versions.json — never invent versions)
TARGET_MULE=<confirmed-mule> TARGET_JAVA=<confirmed-java> node <skill-dir>/scripts/resolve_target_connectors.mjs .

# Step 6.5 — bridge: write tmp/connector-choices/<nick>-new.json + tmp/upgrade-targets.json (Write/jq), then sanity-check
jq -e '.mule.to and .java.to and (.connectors|type=="array")' tmp/upgrade-targets.json

# Step 7 prereq — register a Mule >=4.9 runtime substrate for describe (reuse mule.to if >=4.9)
SUBSTRATE=$(jq -r 'if (.mule.to | split(".") | map(tonumber)) as $v | ($v[0] > 4 or ($v[0] == 4 and $v[1] >= 9)) then .mule.to else "4.9.19" end' tmp/upgrade-targets.json)
node <skill-dir>/scripts/resolve_runtime.mjs "$SUBSTRATE" .
anypoint-cli-v4 dx mule runtime path --set "$(jq -r .runtimePath tmp/resolve-runtime-$SUBSTRATE.json)"

# Step 7a — Mode-A summary describe of every used connector (Java 17+ required)
node <skill-dir>/scripts/describe_missing.mjs --phase a <nick1> <nick2> ...

# Step 7b — enumerate connector usage from flow XML (parser-preferred, grep fallback rc=3)
node <skill-dir>/scripts/enumerate_usage_xml.mjs <nick> .
node <skill-dir>/scripts/enumerate_usage.mjs <nick> .

# Step 7b — Mode-B (used ops/sources) and Mode-C (the providers the app uses; a config's whole set when a rename is possible) describe
node <skill-dir>/scripts/describe_missing.mjs --phase bc

# Step 8 — gate: verdict=skip => run no other Step 8 command
node <skill-dir>/scripts/java_boundary.mjs .

# Step 11 — MUnit presence: hasMunit=false => skip the MUnit version lookup (11a) and MUnit release-notes read (11b); MMP envelope check still runs
node <skill-dir>/scripts/detect_munit.mjs .

# Step 11.5 — coverage gate (exit 1 => re-run missing describes)
node <skill-dir>/scripts/verify_metadata_coverage.mjs

# Step 12.0 — SOFT gate: cross-check discovery vs Maven (exit 2 => annotate plan + raise at approval, don't halt)
node <skill-dir>/scripts/verify_dependency_tree.mjs . --against=existing

# Step 13 — ensure the TARGET JDK + Mule Runtime are present (check local dir, else download)
# both read the finalized target from tmp/upgrade-targets.json; non-zero exit => surface stdout & WAIT
node <skill-dir>/scripts/resolve_jdk.mjs "$(jq -r '.java.to' tmp/upgrade-targets.json)" .
node <skill-dir>/scripts/resolve_runtime.mjs "$(jq -r '.mule.to' tmp/upgrade-targets.json)" .

# Step 14 — deterministic version rewrites
node <skill-dir>/scripts/promote_new_connector_pins.mjs
node <skill-dir>/scripts/apply_runtime_bump.mjs .
node <skill-dir>/scripts/apply_connector_pin.mjs <nick> .

# Step 14.5 — HARD gate: verify pins took before the build (exit 2 => STOP, don't build)
node <skill-dir>/scripts/verify_dependency_tree.mjs . --against=target
```
