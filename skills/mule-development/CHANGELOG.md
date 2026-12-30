# Changelog

All notable changes to `@salesforce/mulesoft-vibes-skills` are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [1.9.11]

### Added

- **`agent-network`** (new, draft): project-level skill for any Agent Network project (`agent-network.yaml` + `exchange.json`). Owns scaffolding, `project build` and its network-wide error codes, `run-local` (including `LOCAL_MODELWALLET_CHECK` and the gateway-restart caveat), opening the local control center on request (port read from `.deployment/local/local-deploy.json`), `exchange.json` dependencies, variables and secrets, and the publish/deploy approval gate. `scripts/fetch-schemas.sh` downloads the published `agent-fabric-schema` jar into a local cache (JSON schemas and `model-router-*.yaml` examples) instead of vendoring them. Documents that a variable is only seen as declared when it has a `description`; without one `project build` fails with 1009.
- **`model-router`** (new, draft): authors, debugs and connects Agent Network model routers (`modelRouters`). References cover the router language, router build errors (1053 to 1063, 1097), harness `configure`, trace debugging and `view-logs`, and LLM references, provider assets and model selection. Project-level steps (build, run-local, control center, publish, deploy) are delegated to `agent-network`. `agent-network/scripts/fetch-asset.sh` downloads an Exchange asset file (defaults fit provider llm-metadata; classifier, packaging, type and dependency shape are parameters). Requires substitutions of unavailable models to be reported, never silent.

### Fixed

- **`upgrade-mule-app`** — `editMunitRuntimeVersion` now checks each `<execution>`'s own `<configuration>` as well as the plugin-level one (W-25370646). Maven gives the execution-level `<runtimeVersion>` precedence when that execution runs, so during `mvn test` MUnit used it instead of the value the skill had just set. Previously only the first `<runtimeVersion>` in the block was looked at, and the skill could report success while `mvn test` still booted the old runtime. Now a `${prop}` in an execution is bumped, an empty one is filled, and a literal pin is left untouched and reported as a `warn` entry. A plugin-level literal pin that differs from the target is now a `warn` too (it was a silent no-op), and a `<runtimeVersion>` with attributes is no longer mistaken for a missing one (it is a `warn` at both levels). A stale pin in a `pluginManagement` block is not warned about when a `<plugins>` block outside `<profiles>` (or in an `activeByDefault` profile) overrides it — at the plugin level whenever such a block exists, and for an execution when that block's execution with the same id has its own `<runtimeVersion>`. When the only `<runtimeVersion>` is at the execution level, a plugin-level `${app.runtime}` is now inserted as well.
- **`upgrade-mule-app`** — `editMunitRuntimeVersion` now sets `<runtimeVersion>` in every `munit-maven-plugin` block, not just the first. An app that declares the plugin in `pluginManagement` and in several default-active profiles (e.g. `DeploymentToExchange` and `DeploymentToCloudHubOrLocal`) previously got the edit in the first block only, so MUnit booted the `minMuleVersion` floor runtime (4.9.0 instead of 4.9.22) and failed with `EnumConstantNotPresentException: JAVA_25` or ran 0 tests. Each edited block is reported in the log; literal pins and `${prop}` references behave as before.
- **`upgrade-mule-app`** — apps that share a parent POM through a relative path (`<relativePath>` or the default `../pom.xml`) now upgrade cleanly. When a shared parent owns connector versions, the plan asks whether to fork a copy into the app (`parent-fork/`, original untouched) or edit the parent in place, and asks for consent before touching a POM above the one that owns the dependency. The existing `apply_parent_pom_fork.mjs` was reworked to do this: it now applies the choice before the build, verifies it after, and rolls it back if the build is abandoned. `app.runtime`, the Maven plugin version and Java settings are still always written to the app, never to a shared parent.
- **`upgrade-mule-app`** — a 401 during the Step 3c baseline build is no longer always reported as an expired Anypoint session. Step 3c now classifies the failure with `classify_mvn_failure.mjs` first, so a 401 from another repository (e.g. a MuleSoft Enterprise repository) is reported as that repository rejecting the build, not as an Anypoint CLI session that re-authenticating can fix. The classifier also reads unprefixed stack-trace lines (`Caused by: …`), so failures raised by a plugin's embedded process are no longer missed.
- **`upgrade-mule-app`** — an app on MUnit 2.x no longer stops at the Step 3c baseline build. MUnit 2.x crashes on the required Maven 3.9.x (`NullPointerException: modelCacheFactory cannot be null`), which the skill reported as a generic baseline failure. Step 3c now runs the baseline tests on the latest MUnit 3.x for that build only (new `detect_current_munit_version.mjs` and `set_munit_version.mjs`), then reverts the pom and checks it against a checksum of the original. When that swap is not possible, or the tests fail on MUnit 3.x, it offers a packaging-only baseline (`-DskipTests`) instead of stopping. `classify_mvn_failure.mjs` gains the kind `munit-maven-incompat`. MUnit declared inside a `<profile>` is detected and swapped as well. A MUnit version defined only in a shared parent POM is overridden from the app pom's top-level `<properties>` (never a profile's), in Step 3c and in the Step 14 bump; the parent is never written.
- **`upgrade-mule-app`** — a stalled Maven download no longer hangs the build for 30 minutes and gets blamed on the app. Every `mvn` the skill runs now sets a 120 s idle read timeout and a 30 s connect timeout (`-Daether.connector.*` for Maven 3.9, `-Daether.transport.http.*` for Maven 3.10). `classify_mvn_failure.mjs` and `verify_dependency_tree.mjs` report a timeout as a network problem naming the repository, URL and artifact. The baseline stops with that message, and later builds spend no fix attempt: they re-run once, then stop.
- **`upgrade-mule-app`** — deployment `<muleVersion>` tags in `mule-maven-plugin` blocks no longer stay stale after the runtime bump (W-24949451). Step 11c detects each tag (RTF/CH2 image tag `M.m.p:BUILD[e][-javaNN]`, CH1 `M.m[-e]-javaNN`, exact or dated), follows `${property}` chains to every definition (top level and each profile), and classifies it as aligned, stale, newer, unresolved or unknown. For stale or unknown tags the plan asks the operator for the value and writes exactly what they supplied; the skill never derives a build number. A tag that asks for a version newer than the target is reported, not prompted for. Decisions are validated and recorded by the new `deployment_decisions.mjs`. Tags that live only in a parent POM are not scanned; the detect script says so.

## [1.9.10]

### Added

- **`create-mule-domain-project`** (new): creates a Mule 4 domain project that Anypoint Code Builder treats as a domain. `scripts/scaffold_domain.mjs` writes the same `pom.xml` as ACB's "Create Mule Domain Project" (`<packaging>mule-domain</packaging>`, `mule-maven-plugin` 4.10.3, Exchange repository derived from any control-plane host), plus `mule-artifact.json` and `src/main/mule/mule-domain-config.xml`. It also writes `src/main/resources/domain.properties`, registered through `<configuration-properties>`. Shared resources that the user describes in natural language are created through `manage-global-configurations` in domain mode, and the domain is then `mvn install`ed. The scaffold also creates an empty `src/test/munit` folder, so `mvn install` doesn't fail in `generate-test-sources` once the domain has a connector dependency. Finally, the domain is added to the VS Code workspace with `open_project` (`addToWorkspace: true`) so ACB recognizes it. The skill falls back to defaults when the parent folder or the named sibling apps don't exist yet.
- **`link-mule-domain`** (new): links an application to a domain, or unlinks it, with a dry-run plan and a confirmation gate.
  - **Linking** makes the same edits ACB does:
    - adds a `mule-domain` dependency with `provided` scope;
    - sets shared connectors to `provided` at the domain's version, updating the `${property}` when the version is one;
    - aligns `app.runtime`, `minMuleVersion` and `javaSpecificationVersions` with the domain.
  - **Cross-project validation** reports references the domain resolves, references nothing defines, and app configs that shadow a domain config. It also warns about listener ports that clash with a domain listener.
  - **Unlinking** copies every shared config the app still uses into `global-configs.xml`, following references transitively. It brings the namespaces, the property values (into `<domain>.properties`), the required `global-property` and secure-properties elements, and resource files such as keystores. It removes the domain dependency, puts connectors back at compile scope, and adds the domain's shared libraries to the app.
  - **Unlinking stops with a blocker** when a config cannot be inlined safely:
    - a name collision;
    - `${domain}` placeholders;
    - a property value that conflicts with the app's;
    - a resource file that differs from the app's file at the same path;
    - unresolved `${secure::}` placeholders.
  - `scripts/scan_workspace.mjs` reports each app's domain status: `workspace`, `installed`, `version-mismatch` or `missing`.
- **`manage-global-configurations`**: domain mode, active when pom packaging is `mule-domain`.
  - Targets `mule-domain-config.xml` and `domain.properties`.
  - Puts dependencies (and `<sharedLibraries>`) in the domain pom, and refuses flows and flow-bound elements.
  - Checks the linked apps for usages before a rename or delete, and validates by running `mvn install`.
  - New `references/domain-shared-resources.md`.
  - In an app linked to a domain, it reuses the domain's shared configs instead of creating duplicates.
- **`create-mule-run-config`**: domain-aware run and debug configurations. The new `scripts/resolve_domain_run_plan.mjs`:
  - orders the selected projects with domains before their applications;
  - adds each app's workspace domain and suggests the linked apps of a selected domain;
  - rejects a selection that contains only domains;
  - fails with a clear error when an app's domain is neither in the workspace nor installed in `~/.m2`.
  
  `execute-mule-run-config` and `update-mule-run-config` use the same check, and `execute-mule-run-config` explains how to recover from the runtime's missing-domain error.
- **`build-mule-integration`**: update mode no longer generates flows in a domain project. In an app linked to a domain, it reuses the domain's shared configs.
- **`upgrade-mule-app`** — repeat guard for the Step 16 build loop and the Step 17 MUnit loop (W-24731671). New `scripts/fingerprint_mvn_failure.mjs` compares a failed `mvn` log with the previous attempt's and reports `new`, `repeat` or `halt`. On a repeat the skill makes a different edit instead of rebuilding the same failure; the third identical XSD parse failure halts with `AskUserQuestion`. Other failures and Step 17 can repeat but never halt. In Step 16 a repeat with no supported different edit stops early; in Step 17 only the 6-attempt cap ends the loop. The retry caps (5 and 6) are unchanged.

### Fixed

- **`build-mule-integration`, `upgrade-mule-app`** — `validate_prerequisites.mjs` failed on Windows (and anywhere `JAVA_HOME` is unset) with macOS-only advice (`/usr/libexec/java_home`), which led the agent to invent a JDK path. It now falls back to the JDK bundled with Anypoint Code Builder (`~/AnypointCodeBuilder/java`), checks the version of the JDK it resolved rather than whichever `java` is on PATH, reports the resolved path as `java_home`, and prints platform-specific set-`JAVA_HOME` guidance (PowerShell `$env:JAVA_HOME`/`setx`, macOS, Linux). `describe_connector.mjs` gets the same bundled-JDK fallback for Java 17, no longer depends on `/bin/sh` (absent on Windows), and uses the shared hint. New `lib/jdk.mjs` + `lib/jdk.test.mjs`.
- **`upgrade-mule-app`** — the JVM's `Picked up _JAVA_OPTIONS: ...` banner no longer breaks `describe_connector.mjs`. The Java 17+ gate now finds the `version "..."` line anywhere in `java -version` output, so a valid JDK 17 is no longer rejected as "Java ? detected" when `_JAVA_OPTIONS` or `JAVA_TOOL_OPTIONS` is set. The banner is stripped from the reported describe error, which it previously replaced; when nothing else is left, the script says `no error text` and prints a checklist. SKILL.md's silent-failure debugging advice is updated to match.

## [1.9.9]

### Fixed

- **`upgrade-mule-app`** — `mvn ${MVN_SETTINGS:+-s "$MVN_SETTINGS"}` failed under zsh (the macOS default shell) with "The specified user settings file does not exist" because zsh does not word-split the text inside that expansion, so Maven received one argument `-s /path`. SKILL.md and the comments in `write_maven_settings.mjs` and `lib/maven-settings.mjs` now use `${MVN_SETTINGS:+-s} ${MVN_SETTINGS:+"$MVN_SETTINGS"}`, which gives the same arguments in zsh and bash. New `scripts/skill_mvn_settings_idiom.test.mjs` fails if the old form comes back when run (`node --test`); it is not part of CI or the git hooks.
- **`upgrade-mule-app`** — `describe-connector` (Step 7) failed with no output on newer Mule runtimes because plugins below 1.3.2 bundle an outdated Flow Design Service. Step 1 now requires DX Mule plugin 1.3.2 or later and also reads `anypoint-cli-v4 plugins --core`, so a plugin bundled with a fresh CLI install is checked too. The printed upgrade command is now `anypoint-cli-v4 plugins:install @salesforce/anypoint-cli-dx-mule-plugin`; a global `npm install -g` of the plugin does not change the version the CLI loads.

## [1.9.8]

### Fixed

- **`upgrade-mule-app`** — faster connector metadata step (W-24731666). The first pass of Step 7 failed the coverage gate because SKILL.md described Mode C as used-only while the gate requires it for every Mode-A config × provider pair, and the describe calls ran one at a time. New `scripts/describe_missing.mjs` runs the missing describe calls, up to `min(4, cores/2)` at a time, using the same expected-file list as `verify_metadata_coverage.mjs`; Step 7 and the Step 11.5 remedy now use it. The enumerators also mishandled hyphenated Mode-A names (sources, configs, providers), so those sources and operations got no Mode-B file; they are now matched ignoring kebab/camel spelling. Steps 7a and 7b took 42s–71s instead of 2m 10s–3m 54s on three sample apps.

### Changed

- **`upgrade-mule-app`** — less redundant work per run (W-24731669). Step 5b caches each Exchange describe (`lib/exchange-describe.mjs`) and Step 6 reuses it instead of calling the CLI again. Step 8 starts with `scripts/java_boundary.mjs`, so a Java-unchanged upgrade (e.g. 17 → 17) skips it. Step 11 starts with `scripts/detect_munit.mjs` and skips the MUnit lookups for apps without MUnit. Step 7 describes Mode-C only for the connection providers the app uses (a producer-only Kafka app needs 1 file, not 14), falling back to every provider when a provider rename is possible, a config has no connection child, or the usage can't be mapped. Step 7a now always re-describes Mode-A and clears that connector's Mode-B/C files, so a leftover `tmp/` can't feed stale metadata downstream.

## [1.9.7]

### Added

- **`upgrade-mule-app`** — Step 1 now checks that `~/.m2/settings.xml` defines the MuleSoft releases repository (`https://repository.mulesoft.org/releases/`) and, after one confirmation, adds it. Without it `anypoint-cli-v4 dx mule describe-connector` exits 1 with no output, because a connector's parent POMs live only on that repository. `validate_prerequisites.mjs` reports it as `mulesoftReleasesRepo`, and `describe_connector.mjs` now prints the likely cause and the snippet to add when describe-connector fails with no output and the repo is missing. New `scripts/ensure_mulesoft_releases_repo.mjs` (check by default; `--apply` writes a `settings.xml.bak-<timestamp>` backup first, adds a dedicated profile activated through `<activeProfiles>`, and creates `~/.m2/repository` when missing). A repo already declared in an active profile, or a catch-all `<mirror>`, counts as covered and nothing is written.

### Fixed

- **`secure-mule-app`** — Step 3 downloaded the outdated `secure-properties-tool.jar` (from the `4.4` docs path), built for pre-JDK 17 connectors. It now uses `secure-properties-tool-j17.jar` from `https://docs.mulesoft.com/mule-runtime/latest/_attachments/secure-properties-tool-j17.jar`, and the encrypt command in Step 8 points at the same file. `curl` now uses `-f` so an HTTP error is not saved as a "JAR". Both download paths now check the result with `unzip -tq`, so a `wget` error page or truncated file is rejected. A previously cached `secure-properties-tool.jar` is ignored and the new file is fetched.
- **`manage-global-configurations`** — the `properties-patterns.md` encrypt example used `--key`/`--value` flags, which the tool rejects ("Invalid arguments"); key and value are positional arguments.
- **`upgrade-mule-app`** — Step 1 now fails fast when there is no Anypoint session or only an Anypoint Code Builder sign-in, which the CLI does not share, telling the user to authenticate the Anypoint CLI instead of letting later CLI and Maven calls fail opaquely. `validate_prerequisites.mjs` reports it as `anypointSession`.
- **`upgrade-mule-app`** — Duplicate `<server><id>` entries in `~/.m2/settings.xml` are now detected and reported (`duplicateServerIds` from `validate_prerequisites.mjs` and `write_maven_settings.mjs`) before any `mvn` call. Maven only warns about them, and a stale duplicate can shadow the correct credential without an explicit 401. The skill reports them and never edits the user's file.

## [1.9.6]

### Added

- **`upgrade-mule-app`** — opt-in per-step timing (debug mode, W-24731668). Only when the user asks to run the skill with timing: Step 1 runs `scripts/step_timer.mjs init`, each step/sub-step runs `mark <step>` (Steps 16/17 are numbered per attempt by the script), every question to the user (e.g. Step 3a, Step 12.4) is bracketed with `wait-start`/`wait-end` so user wait is reported as its own row, and `report` (Step 19 and every STOP/HALT/cancel) writes the per-step table. Marks fired less than 1s apart are merged into one row (`8 + 9 + 10`) because their times cannot be split. `describe_connector.mjs` also appends each CLI call's duration. Output is `upgrade-timing.jsonl` (raw marks) and `upgrade-timing.md` (table) in the app directory, outside `tmp/`; the Step 20 summary gains a fourth `Timing:` line only in this mode. New `lib/step-timing.mjs`, with tests. Normal runs are unchanged, except that a leftover `upgrade-timing.jsonl` from an earlier timed run can still receive `describe_connector` records.

### Fixed

- **`upgrade-mule-app`** — Steps 16 and 17 now tell *whose* credential Maven rejected before deciding what to do. A 401/403 from MuleSoft's private or Enterprise Nexus repos (`mulesoft-private`, `releases-ee`) used to be treated as an expired Exchange session (Step 16.1 class 0) or as a broken test (Step 17), so the skill asked for a re-login that could not help, or spent up to 6 MUnit retries and then halted without saying why. The new `scripts/classify_mvn_failure.mjs` (backed by `classifyMavenFailure()` in `lib/maven-settings.mjs`) reads the failing `[ERROR]` lines and returns `exchange-auth`, `mulesoft-ee-auth`, `other-repo-auth` or `none`, with the repository id and URL. A credential failure now stops without spending a retry and shows the user which `<server>` entry is missing.

### Changed

- **`upgrade-mule-app`** — Step 17 retries a `mulesoft-ee-auth` failure once with the Anypoint Code Builder runtime that Step 13 already installed (`-DruntimeLocalDistribution`, writing `version.txt` like the ACB MUnit extension does), which needs no Enterprise credentials; if that also fails it stops and reports that MUnit could not be verified. A retry is now spent only on the five recognised MUnit failure classes, and Step 17 gains hard guardrails: never reuse the Exchange token for an Enterprise repo, never search for credentials, never switch Maven offline.

## [1.9.5] - 2026-10-30

### Changed

- **`build-mule-integration`, `upgrade-mule-app`, `manage-api-version`** — the "anypoint-cli-v4 not found" install guidance (`SKILL.md` prerequisites and troubleshooting, and the `validate_prerequisites.mjs` error messages) now says `npm install -g anypoint-cli-v4-public` instead of `npm install -g @mulesoft/anypoint-cli-v4`, which is not the published package name.

### Fixed

- **`upgrade-mule-app`** — Step 1 (`validate_prerequisites.mjs`) now spawns its `anypoint-cli-v4` / `mvn` probes with `shell: process.platform === 'win32'`. On Windows both resolve to `.cmd` shims that `spawnSync` cannot find by bare name without a shell, so every prerequisite check failed with `ENOENT` and reported the tools as missing. Behavior on macOS/Linux is unchanged.

## [1.9.4] - 2026-10-29

### Added

- **`build-mule-integration`** — Step 1 (`validate_prerequisites.mjs`) now verifies that `anypoint-cli-v4` is logged in (via `anypoint-cli-v4 account:user:describe`) and hard-fails (exit 1) when it is not, with explicit fix instructions (`anypoint-cli-v4 login`, `ANYPOINT_USERNAME` / `ANYPOINT_PASSWORD`, or `anypoint-cli-v4 conf username|password`). Previously an unauthenticated CLI passed the prerequisite check and only failed later at the first Exchange or `describe-connector` call. On success it prints the logged-in user.

### Fixed

- **`build-mule-integration`** — the helper scripts now spawn `anypoint-cli-v4` with `shell: process.platform === 'win32'` instead of `shell: false` (`lib/anypoint.mjs`, `describe_connector.mjs`, `get_latest_connector.mjs`, `search_templates.mjs`). On Windows the npm-installed CLI is a `.cmd` shim that cannot be launched without a shell, so every CLI call failed with `ENOENT`. Behavior on macOS/Linux is unchanged.

## [1.9.3]

### Added

- The published tarball now also ships every skill under `skills/<skill>/`, alongside the existing flat `<skill>/` layout. MuleSoft Vibes 2.0's npm skills updater requires `<package>/skills/`, while MuleSoft Vibes 1.0 reads the flat package root, so both layouts ship until Vibes 1.0 is retired. The nested copy is generated at pack time by `pack-skills-layout.mjs` (npm `prepack`) and removed afterwards (`postpack`); skill folders in the repo are unchanged. Unpacked size roughly doubles (~1.4 MB → ~2.8 MB).

### Changed

- **`upgrade-mule-app`** — the minimum DX Mule plugin version enforced at Step 1 (`validate_prerequisites.mjs`) rises from **1.3.0** to **1.3.1**. Below 1.3.1, `describe-connector`'s (Step 7) session-token auth exits 0 with an empty/failed response for some connectors instead of erroring — a second, independent failure mode on top of the 1.3.0 `dx mule jdk download` floor from [1.9.1] (W-24595327). 1.3.1 is a strict superset of 1.3.0, so the single floor now covers both. `describe_connector.mjs` also correlates an unexplained describe failure with an outdated plugin reactively (`checkDxPluginVersion()`), in case the plugin was installed/upgraded after Step 1 ran.
- **`upgrade-mule-app`** — every direct `mvn` invocation the skill makes (Steps 3c, 16, 17, and `verify_dependency_tree.mjs`) now runs with `-s <path>` pointing at a fresh copy of `~/.m2/settings.xml` with the `anypoint-exchange-v3` session credential refreshed from the live `anypoint-cli-v4` session (Connected App > bearer token). New script: `scripts/write_maven_settings.mjs` / `lib/maven-settings.mjs`. When the CLI session is empty, it falls back to the `anypoint-exchange-v3` credential in Anypoint Code Builder's own `acb_settings.xml` (under `~/AnypointCodeBuilder/.tmp/<pid>/`, most recently modified wins), covering users who only ever signed in through the ACB IDE UI. `lib/maven-settings.mjs` also exports `looksLikeAuthFailure()`, used by `verify_dependency_tree.mjs` (`authFailureSuspected` field) and in Steps 3c/16/17's retry classifiers, so a `401`/`Unauthorized` is recognized as an expired session — not a code defect — and the skill asks permission to run `anypoint-cli-v4 login` instead of burning a retry on an edit.

## [1.9.2] - 2026-09-16

### Changed

- **`build-mule-integration`** — **BREAKING: the bundled helper scripts are now Node (`*.mjs`, ESM, zero npm deps) instead of bash.** All eleven scripts move from `scripts/*.sh` to `scripts/*.mjs` and are invoked as `node scripts/<name>.mjs ...` rather than `bash scripts/<name>.sh ...` — any automation or muscle-memory that called the `.sh` files directly must update. The port is OS-agnostic (no bash/`jq`/coreutils dependency) and behavior-preserving: each Node script produces byte-identical output to the bash original it replaces, verified by a `.sh`↔`.mjs` parity suite in the agent-evaluation lab. Shared logic extracted into a new `lib/*.mjs` (Exchange ranking, template ranking, POM editing, nearest-match, platform/anypoint helpers, fs utilities).
- **`build-mule-integration`** — the template-search path is ported to Node along with everything else: `scripts/search_templates.sh` → `scripts/search_templates.mjs`, and `references/template-project-creation.md` now documents `node scripts/search_templates.mjs ...` (its Step 1b / Exchange / Local template flows are otherwise unchanged). Template functionality is preserved end-to-end — only the implementation language changed.
- **`build-mule-integration`** — SKILL.md body refreshed to the current lab version: all script invocations use the `node scripts/<name>.mjs` form, and the update-mode + Step-8 `mule-artifact.json` alignment guidance (`write_mule_artifact_env`) is included.

### Added

- **`build-mule-integration`** — `lib/template-rank.mjs` (Node port of the `search_templates` jq ranking pipeline: `type==template` filter, highest-version dedup, private-first ordering, token-overlap scoring) and `scripts/write_mule_artifact_env.mjs` (writes the validated `minMuleVersion` / `javaSpecificationVersions` into the generated project's `mule-artifact.json` right after `dx mule project create`).
- `package.json` `files` array now includes `*/lib/**` so the shared `lib/*.mjs` modules ship in the published tarball (the Node scripts `import` from `../lib/*.mjs`).

### Removed

- **`build-mule-integration`** — all `scripts/*.sh` bash helpers (`build_deps`, `build_gav`, `commit_connectors`, `describe_connector`, `get_latest_connector`, `maybe_add_http_connector`, `pick_connector`, `search_templates`, `validate_before_build`, `validate_prerequisites`) and `scripts/write_mule_artifact_env.sh`, superseded by the `.mjs` equivalents.
- **`build-mule-integration`** — `scripts/_suggest_nearest.py`, the Python fuzzy nearest-match helper. Its only consumer (`validate_before_build`) now uses `lib/nearest.mjs`, so the Python dependency is gone.

## [1.9.1] - 2026-09-08

### Changed

- **`upgrade-mule-app`** — Step 1 now enforces a minimum DX Mule plugin version. `validate_prerequisites.mjs` reads the installed `@salesforce/anypoint-cli-dx-mule-plugin` version from `anypoint-cli-v4 plugins` and hard-fails (exit 1) when it is below **1.3.0**, the floor at which `dx mule jdk download` exists — the subcommand the skill uses to auto-provision the source and target JDKs (Steps 3b/13). An older plugin previously passed the `dx --help` presence check and only failed later at JDK-download time; it now stops up front with the fix command (`npm install -g @salesforce/anypoint-cli-dx-mule-plugin@latest`). New output fields `dxPluginVersion` and `dxPluginInRange` in `tmp/upgrade-prereqs.json`.

## [1.9.0] - 2026-08-27

### Added

- **`upgrade-mule-app`** — new skill that upgrades a Mule application's Java and Mule Runtime version end to end. Detects the current versions, resolves a compatible target (runtime, JDK, and connector versions from live Maven metadata), and updates `pom.xml`, `mule-artifact.json`, and inherited parent POMs. Beyond bumping versions it remediates the source impact of newer connectors — renamed or removed operations, changed attributes, and error-type changes — across flow XML, DataWeave, MUnit tests, and custom-Java (`.java`) sources.

## [1.8.4] - 2026-08-10

### Fixed

- **`build-agent-broker-project`** and **`translate-agent-broker-old-to-new-project`** — Removed the incorrect claim that connection ids (`context.connections.<id>`) and broker ids (keys under `brokers:`) are restricted by the V2 schema to `^[a-z0-9_]+$` (lowercase/digits/non-trailing-underscore only) and that camelCase or kebab-case "fails lint." The schema does not enforce a snake_case-only format on these keys — any valid YAML identifier validates. The skills now frame snake_case as a readability convention and preserve the one genuine invariant: an `.agent` target (`a2a://`, `mcp://`, `llm://`, `brokers://`) must match its corresponding `agent-network.yaml` key exactly. Affects `canonical-example.md` item 0, `gotchas.md` naming conventions, and the converter's connection/broker translation notes, template comments, and example annotations.

### Changed

- **`build-agent-broker-project`** — Updated the Step 9 deploy/gateway guidance to the current Anypoint CLI Agent Fabric plugin (v1.2.10) gateway model: single-gateway mode (`-g/--gateway`, default `agent-network-gw`) is the recommended path, with separate ingress/egress (`-i/--ingress-gw` + `-e/--egress-gw`) as the alternate mode. Replaces the stale separate-gateway-only defaults (`agent-network-ingress-gw` / `agent-network-egress-gw`).

## [1.8.3] - 2026-07-13

### Fixed

- **`manage-api-version`** — Step 9's rescaffold (`mvn clean package -DskipTests`) required a manual approval click in the VS Code Vibes/Agentforce UI even when the exact command was allowlisted, because the model was emitting it as `cd <projectDir> && mvn clean package -DskipTests 2>&1`. The `2>&1` stream redirection is flagged as an unsafe operator by the extension's command-approval layer (`A4dSafeCommandsController.containsUnsafeOperators()`), which forces manual approval unconditionally, before any allowlist pattern is even consulted. Step 9 now explicitly instructs the agent never to append `2>&1` or any other redirection/pipe to the `mvn` invocation — the tool call already captures full stdout/stderr, so the redirection was redundant as well as harmful. Also made explicit that this rescaffold step must run immediately with no user confirmation prompt, matching the real Anypoint Studio behavior where rescaffolding fires automatically on a `pom.xml` change or a Project Properties → API Specs tab edit and is never a user-facing decision.

### Changed

- Added `cd ...` and an exact-match `mvn clean package -DskipTests` line to the local `a4d_safe_commands` allowlist (developer machine config, not part of this repo) so the two sub-commands produced by Step 9 — split independently by the extension's `parseMultiCommand()` — both auto-approve once the `2>&1` redirection is removed.

## [1.8.2] - 2026-07-13

### Fixed

- **`manage-api-version`** — Step 7c ("present available versions and handle selection") told the agent to display the version list and prompt as plain narrated chat text, then separately invoke the `AskUserQuestion` tool for the actual interactive selection — producing two renderings of the same question in the VS Code Vibes/Agentforce UI (one plain-text, one interactive). Step 7c is rewritten so the version list and prompt are presented *only* via a single `AskUserQuestion` tool call per API, with the version list as the tool's `options`; the skill no longer narrates the same content as chat text before or after the tool call.

## [1.8.1] - 2026-07-13

### Fixed

- **`manage-api-version`** — fixed a false-negative bug in version discovery (Steps 5, 6, 7b). The skill previously relied solely on `anypoint-cli-v4 exchange asset describe <groupId>/<artifactId>/<currentVersion>` and its `otherVersions` field to enumerate an asset's available versions. That field is anchored to the queried version and has been observed to return empty when the queried version is not the latest published version on Exchange — exactly the case CHECK ALL/CHECK SPECIFIC/CHANGE hit every time, since they query from whatever version is currently pinned in `pom.xml`. This caused the skill to report "no updates available" or "only one version published" even when newer versions genuinely existed. Version discovery now uses `anypoint-cli-v4 exchange asset list <artifactId> --output json` filtered to the target `groupId`/`assetId` as the primary lookup — an asset-identity-scoped query with no version-anchoring failure mode, matching the pattern already used by `build-mule-integration/scripts/search_templates.sh` and `manage-global-configurations/scripts/get_latest_connector.sh`. The old `describe`-based lookup is retained only as a degraded fallback when `list` itself fails, with an explicit caveat surfaced to the user that the resulting list may be incomplete.

### Changed

- **`manage-api-version`** — added a bundled `scripts/fetch_versions.sh` helper and rewired the Version Discovery procedure (Steps 5, 6, 7b) to call it once per operation instead of looping and invoking `anypoint-cli-v4` once per API dependency. Each direct CLI invocation pays a full Node cold start plus a network round trip; the new script fires the Exchange lookup for every target API **in parallel** and returns a single JSON array, cutting wall-clock time roughly N-fold on projects with multiple API dependencies. Same pattern already used by `build-mule-integration/scripts/search_templates.sh` and `manage-global-configurations/scripts/get_latest_connector.sh`.

## [1.8.0] - 2026-06-30

### Added

- **`manage-api-version`** — new skill for reading, checking, and updating API spec dependency versions in a Mule project. Reads `<{artifactId}.version>` properties from `pom.xml`, queries Anypoint Exchange for available versions via `anypoint-cli-v4 exchange asset describe`, and applies version changes followed by an automatic `mvn clean package -DskipTests` rescaffold. Supports four paths: display all versions, display specific versions, check all APIs for newer versions, and a full interactive change flow with semver-sorted version selection, pom.xml backup/restore on failure, and batched multi-API updates in a single Maven pass.

## [1.7.0] - 2026-07-16

### Added

- **`author-governance-ruleset`** — new skill that authors valid Anypoint API Governance rulesets (Validation Profile 1.0 YAML) using the `anypoint-cli-v4 governance:ruleset` CLI for model discovery, validation, and simplification. Force-installs the latest governance plugin, resolves domain language to canonical target classes, discovers classes/properties/constraints per domain, then writes, validates (`validate-authoring`), and simplifies the ruleset before presenting it. Covers OpenAPI, RAML, AsyncAPI, MCP servers, Anypoint API instances, and API projects; enforces the single-specKind rule and never guesses class/property names or constraint compatibility.

## 1.6.1 — 2026-07-15

### Changed

- **`build-agent-broker-project`** and **`translate-agent-broker-old-to-new-project`** — enforce snake_case for connection IDs and broker IDs in skill code examples per the V2 schema (`^[a-z0-9_]+$`). Prior examples emitted camelCase / kebab-case which the ACB linter rejects. Also loosens the `agent_name` rule to "optional, conventionally kebab-case" since the docs mark it optional and the field has no strict format. Verified against the authoritative docs at `mulesoft/docs-code-builder@latest/agent-network/2.0/modules/ROOT`.

## [1.6.0] - 2026-07-02

### Added

- **`generate-bat-tests`** — new skill that generates a runnable BAT (Blackbox API Testing) BDD suite — DataWeave `.dwl` files plus a `bat.yaml` manifest — from a Mule app's source (OpenAPI contract + Mule flow XML), organized by quality dimensions (Accuracy / Robustness / Security / Coverage) and validated by running it against the live HTTP endpoint. BAT is black-box and out-of-process (it hits the deployed API, never imports flows) and has no XSD, so the workflow's gate is "the suite parses AND passes against the running app" rather than a build-time compile. Two-phase workflow with a hard approval gate: Phase 1 reads the source, anchors an endpoint/raise-error allowlist, and drafts a dimension-tagged test inventory for the user to approve; Phase 2 scaffolds the suite, writes the `.dwl` files, statically validates the BAT DSL, and runs `./run-bat.sh` against the endpoint. Bundles four scripts (`validate_prerequisites.sh`, `extract_endpoints.sh`, `scaffold_suite.sh`, `validate_bat_suite.sh`) and reference material (BAT authoring rules, the quality-dimension taxonomy, and canonical `.dwl` + `bat.yaml` examples). Can also extend an existing hand-written BAT baseline as a strict superset. Complements MUnit generation (build-time, in-process, XML) by covering deployed-endpoint functional testing.

## [1.5.0] - 2026-06-25

### Changed
- **`build-mule-integration`** — synced from the agent-evaluation lab to skill v12.2.0 internal tag. Reorders Step 1b options so "I want to generate from scratch without a template." is the first option (default-safe). Adds explicit Steps E5 / L5 continue-or-stop checkpoints at the end of the Exchange and Local sub-flows so the agent always asks the user whether to proceed to connector discovery + flow generation or stop after template setup. Local template format relaxed from `.jar`-only to `.jar` or `.zip` (the underlying `dx:mule:project:create --template-file` CLI accepts both).
- **`build-mule-integration`** — adds an absolute-path / "no relative `../scripts/...`" rule for invoking bundled scripts, plus a "why scripts instead of inline bash" rationale (loss of resolved GAVs across `Bash` tool calls), based on production-run failure analysis.
- **`build-mule-integration`** — Phase 2 step ranges renumbered (Steps 8–17 from 8–18); flow XML generation cross-references corrected (Steps 10/12 instead of 11/13); pre-mvn validation script reference added to the troubleshooting cheatsheet.

## [1.4.0] - 2026-06-23

### Added

- **`generate-connectivity-knowledge`** — new 14-step skill that produces connectivity knowledge for a SaaS API when no dedicated Mule connector exists. Researches the API from user-defined use cases and documentation, generates an OpenAPI 3.0 spec, validates every operation against the live service with auto-fix, and writes a self-contained `connectivity-schema/<apiName>/` folder (`api-reference.md` + `<apiName>.yaml` + `config.properties`). Output feeds the HTTP-fallback branch of `build-mule-integration` so HTTP-Connector flows inherit the same auth, pagination, and entity awareness a dedicated connector would carry.

## [1.3.0] - 2026-06-20

### Added

- **`mulesoft-agent-broker-builder`** — new skill that drives an end-to-end Agent Network V2 (GA, A2A v1.0) build experience: 6-phase guided requirements → asset registration → Agent Script authoring → instruction refinement → topology review, plus optional publish and deploy. CLI-first via the Anypoint CLI Agent Fabric plugin (`agent-network project create/build/publish/deploy/setup-gateways`) with the MuleSoft MCP server as fallback and a graceful no-tool degradation path. Step 0 invokes `agent-network project create` to produce a starter project with the correct `groupId`/`organizationId`, then the skill edits files in place. Bundles a canonical IT Help Investigation example (sourced from the working `stgx-it-investigation-GA-ver` reference) and a gotchas reference covering A2A v1.0 vs v0.3 (`a2a_v03`) backward-compatible card branches, GA echo update events (`a2a:status_update_event` / `a2a:artifact_update_event` with `TASK_STATE_*` enum), compile-error rules for action invocation (A2A bare reference vs `with message =` in executors; MCP `inputs:`/`with`/slot-fill rules), connection authentication (required on `kind: llm`), policies as `{inbound, outbound}` object, subagent-vs-orchestrator decision, CR-18 least-privilege binding, RULE-ASSET-MODE (inline vs Exchange registration), and the full CLI / MCP capability matrix with env-var auth.
- **`mulesoft-agent-broker-v1-to-v2-converter`** — new skill that converts an Agent Network V1 project (`schemaVersion: 1.0.0`) into a V2 project (`agentNetwork: 2.0.0`). Each V1 broker becomes a V2 broker backed by an Agent Script `.agent` file with one orchestrator node — preserves the user's prompt verbatim, does not split into routers/executors/generators. V1 agents land in the `metadata.interfaces.a2a_v03` (back-compat) branch; the broker emits A2A v1.0. Bundles a canonical V1 input (`customer-onboarding-v1`) and matching V2 output, plus a `v2-template.agent` skeleton. For richer multi-node graphs, the skill points users at `mulesoft-agent-broker-builder` as the natural next step.

## [1.2.1] - 2026-06-12

### Changed
- **`build-mule-integration`** — absorbed `create-project-template` as a conditional sub-file (`references/template-project-creation.md`). Template-based project creation (Exchange search, local .jar) is now a branch within Step 1b, loaded only when the user wants a template. `search_templates.sh` moved to `build-mule-integration/scripts/`.
- **`build-mule-integration`** — Step 8 `dx mule project create` example now passes `--skip-environment` for scratch projects to avoid an unnecessary environment-resolution API call.

### Removed
- **`create-project-template`** — removed as standalone skill. Its workflow lives in `build-mule-integration/references/template-project-creation.md`.

## [1.1.1] - 2026-06-09

### Changed

- **`build-mule-integration`** — broader connector-search guidance so private (UUID-groupId) connectors published to a customer's Exchange tenant surface alongside public ones, and the prose now tells the agent to escalate via `AskUserQuestion` when both a public and a private connector match the same system family. Step 3's "Common search terms" table uses broader system names (`salesforce`, `database`, `http`, `netsuite`, `servicenow`, `jms`, `slack`) so private assets whose `assetId` does not share tokens with the public connector still surface.
- **`build-mule-integration`** — Step 16 gains a pre-`mvn` static validator (`scripts/validate_before_build.sh`) that checks the connector error-type allowlist (Cluster D), namespace ↔ `pom.xml` dependency parity (Cluster A2-A5), and canonical XSD URL shape — fast line-numbered diagnostics instead of a 30 s+ Maven failure.
- **`build-mule-integration`** — `scripts/describe_connector.sh` now caches per-connector and per-operation `errorTypes` to `tmp/connector-errors/`, which the new validator reads.
- **`build-mule-integration`** — `scripts/get_latest_connector.sh` ranking/scoring tweaks to keep the broader-term searches stable.

### Added

- **`build-mule-integration`** — `scripts/_suggest_nearest.py`, a fuzzy nearest-match helper invoked by `validate_before_build.sh` to suggest the closest allowed error-type when the user's `namespace:id` miss has no exact match. Reduces time-to-fix on Cluster D validation failures.
- **`build-mule-integration`** — `scripts/.gitattributes` to keep shell script line endings stable across contributor platforms.

## [1.1.0] - 2026-05-18

### Added

- **`develop-pdk-policy`** — new skill that drives the full lifecycle of a custom Flex Gateway policy with the Policy Development Kit (PDK): prerequisite checks, `anypoint-cli-v4 pdk policy-project create`, `make setup` / `build-asset-files` / `build`, local execution via the scaffolded `playground/` (`make run` against a Dockerized Flex Gateway in local-disconnected mode), then `make publish` and `make release` to Anypoint Exchange. Includes an upgrade-PDK runbook and troubleshooting for the most common toolchain failure modes. Lets agents take a developer from "I want a custom policy" through to a released Exchange asset without leaving the IDE.
- **`pdk-templates`** — companion prose-only reference skill bundling 30 vetted, compilable PDK feature templates locally under `templates/`. Pulled from the upstream `mulesoft-mcp-server` `mule-flex-pdk-service` snapshots so the skill works offline with no MCP dependency. Covers JWT (validate + generate), OAuth2 introspection, header/body manipulation, body streaming, rate limiting, spike control, caching, distributed locks, worker variables, control flow, contracts, CORS, IP filtering, JSON/XML validators, outbound HTTP calls, gRPC, DataWeave evaluation, data storage, timers, logging, metadata, policy violations, `stop_iteration`, outbound-policy marker, and PDK unit testing setup. Multi-file bundles (`grpc/`, `dataweave/`, `http_call/`, `stop_iteration/`) ship as subdirectories with explicit destination guidance for each companion file (`Cargo.toml.snippet`, `gcl.yaml`, `build.rs`, `proto/`). Pairs with `develop-pdk-policy`, which owns scaffold/build/publish lifecycle.
- **`pdk-unit`** — new skill that drives the unit-testing workflow for custom Flex Gateway PDK policies: deciding unit vs integration coverage, wiring `src/tests/` (the scaffold ships `tests/` for integration tests but not `src/tests/` for unit tests), writing a first `UnitTestBuilder` test against `crate::configure`, factoring reusable `TestConfig` helpers, mocking HTTP upstreams via closures or `TraceBackend` capture, asserting on status / headers / `PolicyViolation`, and running `make test` / `cargo test`. Bundles six drop-in templates (hello test, config helper, upstream mock, trace-backend capture, violation assertion, `src/tests/` module wiring) under `templates/`. Cross-links to `pdk-templates/templates/unit_testing.md` for the full `pdk-unit` API reference (no duplication) and to `develop-pdk-policy` for scaffold / build / publish lifecycle. Closes the testing gap left by those two skills.
- **`pdk-test`** — new skill that drives the integration-testing workflow for custom Flex Gateway PDK policies: scaffolding `tests/` with `common/` helpers, writing `RequestBuilder` + `assert_response!` tests against a real Flex Gateway instance via `make run`, handling multi-request flows, testing configuration variants, and debugging test failures with `RUST_LOG` and Docker log inspection. Bundles templates for test structure and common patterns.

### Changed

- `package.json` `files` array now includes `*/templates/**` (added alongside `*/references/**`) so the bundled PDK templates ship in the published tarball.

## [1.0.4] - 2026-05-18

### Removed

- **`build-mule-integration`** — dropped the `mule-http-connector:1.11.2` → `1.11.1` pin in `scripts/get_latest_connector.sh`. The 1.11.2 POM has been republished on Exchange with the correct `<parent>` and `<dependencies>`, so the workaround is no longer needed and `get_latest_connector.sh` now passes through whatever Exchange returns.

## [1.0.3] - 2026-05-14

### Changed

- **`build-mule-integration`** — synced with the upstream agent-evaluation lab (v12 of the skill).
  - Surfaces private (UUID-groupId) connectors published to a customer's Exchange tenant as first-class candidates alongside public connectors. The `get_latest_connector.sh` ranking already returned these rows; the prose now tells the agent to treat them as real options instead of noise, and to escalate via `AskUserQuestion` when both a public and a private connector match the same system family.
  - Step 3 "Common search terms" table rewritten with broader system names (`salesforce`, `database`, `http`, `netsuite`, `servicenow`, `jms`, `slack`) instead of narrow `mule-<name>-connector` strings, so private assets whose `assetId` does not share tokens with the public connector still surface.
  - New "Term breadth" guidance under the mandatory-search rule, plus updates to "No HTTP fallback without evidence" explaining UUID-format groupIds.
  - Step 16 gains a pre-`mvn` static validator (`scripts/validate_before_build.sh`) that checks the connector error-type whitelist (Cluster D), namespace ↔ `pom.xml` dependency parity (Cluster A2-A5), and canonical XSD URL shape — fast line-numbered diagnostics instead of a 30 s+ Maven failure.
  - `scripts/describe_connector.sh` now caches per-connector and per-operation `errorTypes` to `tmp/connector-errors/`, which the new validator reads.
  - `scripts/get_latest_connector.sh` ranking/scoring tweaks to keep the broader-term searches stable.

### Fixed

- `package-lock.json` was pinned to `1.0.1` while `package.json` had moved to `1.0.2`; the lock file is now regenerated and consistent with the current package version.

## [1.0.2] - 2026-05-14

### Fixed

- Corrected the spelling of `@salesforce/mulesoft-vibes-skills` in package metadata.

## [1.0.1] - 2026-05-12

### Added

- `repository` field added to `package.json` so the published npm package links back to this repo.

### Fixed

- `release-skills` workflow and an earlier package-name typo.

## [1.0.0] - 2026-05-08

### Added

- Initial public release of `@salesforce/mulesoft-vibes-skills` with the following skills:
  - `build-mule-integration`
  - `create-project-template`
  - `create-mule-run-config` / `update-mule-run-config` / `delete-mule-run-config` / `execute-mule-run-config`
  - `generate-doc-description`
  - `run-system-diagnostics`
  - `secure-mule-app`
- npm publish workflow under `.github/workflows/release-skills.yml`.
