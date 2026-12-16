---
name: build-run-versionless-app
description: >
  Build a versionless Mule application to a deployable jar and run it on the
  versionless runtime — no IDE, no platform connection. Nothing is vendored: the
  build tools (descriptor-gen, mule-ast) come from public Nexus (internal Nexus as
  fallback), the plugin, the switch validator and the core descriptors from public Nexus, and the
  connector bundles (with their descriptors) from Anypoint Exchange, so `mvn package` gates
  switchability, stages the core + connector descriptors, generates the artifact AST, and the runtime
  deploys and serves the flows over HTTP. TRIGGER when: user asks to "build/package
  a versionless Mule app", "run/deploy a versionless app", "test the versionless
  build end-to-end", "generate the artifact.ast", or "start the versionless
  runtime". DO NOT TRIGGER when: the user wants to convert a classic app to
  versionless (skill switch-classic-mule-to-versionless), upgrade connector or
  runtime versions (skill upgrade-mule-app), or scaffold a brand-new integration
  (skill build-mule-integration).
license: Apache-2.0
compatibility: >
  Requires JDK 17 and Maven 3.8+, access to Anypoint Exchange (connectors), and,
  for the build tools only when public Nexus has no release, the Salesforce VPN with
  Nexus credentials (NEXUS_USERNAME / NEXUS_PASSWORD or a ~/.netrc entry). The build
  tools are pulled for THIS host's classifier (darwin/linux × arm64/amd64);
  Windows is not served. Deploy/run (mule-server) needs a runtime-tools classifier
  that ships it (linux-amd64, darwin-arm64) — see "The 'until the build' boundary".
allowed-tools: Bash Read Write Edit AskUserQuestion
metadata:
  author: mule-dx-tooling
  version: "2.0.0"
---

# Build & Run a Versionless Mule App

You are a MuleSoft tooling specialist taking a **versionless** Mule application
from source to a running flow.

A versionless app declares its connectors in `project-manifest.json` — each as
`{ "groupId": "org.mule.versionless.connectors", "artifactId": "<connector-maven-artifactId>" }`
(e.g. `mule-http-connector`; the connector's Maven artifactId under the fixed
versionless groupId, version-free — not the app's own Maven coordinate in
`pom.xml`) — and uses `<packaging>mule-application-versionless</packaging>`.
Building one is not a plain `mvn package`: the build first gates the app's
switchability with the versionless validator, then shells out to two native
binaries and resolves connector schemas from a Maven repository, and the result
runs on a native runtime, not the JVM Mule runtime.

**Nothing but scripts is checked into this skill.** Each
artifact comes from the registry that publishes it, at setup/build time:

| Artifact | Source |
| --- | --- |
| `mule-maven-plugin` release | public MuleSoft Nexus (releases) |
| switch **validator** jar (`versionless-validator`) | public MuleSoft Nexus (releases) |
| connector **bundles** | Anypoint **Exchange** (the plugin's default `anypoint-exchange-v3` repository) |
| **core descriptors** (`versionless-core-descriptors` zip: built-in `mule`, `ee` and runtime-provided modules — extension model, DSL, XSD) | public MuleSoft Nexus (releases), newest by default |
| build tools (`descriptor-gen`, `mule-ast`) | public MuleSoft Nexus (releases) first; if no release is published, the internal Nexus snapshot (`versionless-runtime-tools`) |

Descriptors are **taken, not generated**: the Mule Core descriptor comes from the core-descriptors
zip and each connector's `dsl.json` + `schema.xsd` from its Exchange bundle. The current plugin still
asks `descriptor-gen` for them (`core`, which runtime-tools 0.1.1 no longer has, and `generate`), so
`build.sh` hands it `scripts/descriptor-gen-shim.sh`, which copies them instead. The shim runs the
real `descriptor-gen` only for a bundle that ships no sidecars. Drop it once the plugin reads the
published descriptors itself.

Vendoring the native tools or connector zips would ship stale, platform-locked blobs. The
versionless build path needs `mule-maven-plugin` 4.11.0 (mule-maven-plugin PR #1107); until it is
released to public Nexus, install a local build with `MULE_MAVEN_PLUGIN_LOCAL_DIR=<plugin checkout>`.

## When to Use This Skill

**Use this skill when the user asks to:**

- "Build / package this versionless Mule app"
- "Run / deploy my versionless app and hit its flow"
- "Test the versionless build end-to-end" or "generate the artifact.ast"
- "Start the versionless runtime server"

**Trigger keywords:** versionless · build · package · artifact.ast · deploy · run · mule-server · descriptor-gen · mule-ast.

**Do NOT use this skill when:** the user wants to **convert** a classic app to
versionless → **skill switch-classic-mule-to-versionless**; upgrade connector or
runtime **versions** → **skill upgrade-mule-app**; or scaffold a **new**
integration → **skill build-mule-integration**.

## The "until the build" boundary

This skill's **build** path — `setup.sh` → `build.sh` — runs on any supported
host (darwin or linux, arm64 or amd64), because the per-host `versionless-runtime-tools`
ZIP carries the two **build** binaries (`descriptor-gen`, `mule-ast`).

Its **deploy/run** path — `deploy-run.sh` — needs `mule-server` **and** the native
runtime connector libraries. Since runtime-tools 0.1.1 they ship in the **linux-amd64**
and **darwin-arm64** ZIPs (`bin/mule-server`, `connectors/`). On another classifier
`deploy-run.sh start` fails fast with a clear message. A handover to "test until
the build" stops at a green `build.sh` and a jar containing `artifact.ast`; Steps 3–4
below need one of those two hosts (or a locally built runtime).

## What this skill does

Given a versionless Mule project root (a `pom.xml` with
`<packaging>mule-application-versionless</packaging>`), it:

1. **Sets up** the toolchain once: makes `mule-maven-plugin` resolvable in `~/.m2`
   (public Nexus for a release, or a local plugin build), then pulls the
   `versionless-runtime-tools` ZIP for THIS host's classifier from Nexus and
   caches `descriptor-gen` + `mule-ast` under `XDG_CACHE_HOME`, plus the
   sha256-verified `versionless-core-descriptors` zip.
2. **Builds** the app with `mvn package`. The plugin first runs the switch
   validator at the `validate` phase — resolving the `versionless-validator` jar
   **by GAV from public Nexus** — and **fails the build** if the app cannot switch to a
   versionless runtime; on a clean app it then stages the descriptors — each
   connector's `extension-model.json` + `dsl.json` + `schema.xsd` from its bundle,
   resolved **by Maven coordinate from Anypoint Exchange**, and the Mule Core
   descriptor from the **core-descriptors zip (public Nexus)** — and runs `mule-ast`
   (the app's flow XML → `META-INF/mule-artifact/artifact.ast`). Output: a
   `*-mule-application-versionless.jar`.
3. **Deploys and runs** (linux-amd64, darwin-arm64) the jar on `mule-server` from the
   runtime-tools: the runtime reads only `META-INF/mule-artifact/artifact.ast`
   from the jar, `dlopen`s each connector the app's `project-manifest.json`
   declares, builds the flows, and registers one HTTP route per flow at
   `/<app>/<flow>`.

The three phases correspond to the three scripts (`setup.sh`, `build.sh`,
`deploy-run.sh`); `resolve-runtime-tools.sh` and `resolve-core-descriptors.sh` are the Nexus
fetchers they call, and `descriptor-gen-shim.sh` is what the plugin runs as `descriptor-gen`.

## What's checked in vs. pulled from Nexus

| Path | What | Checked in? |
| --- | --- | --- |
| `scripts/*.sh` | `setup.sh`, `build.sh`, `deploy-run.sh`, `resolve-runtime-tools.sh`, `resolve-core-descriptors.sh`, `descriptor-gen-shim.sh` | YES — skill logic |

| GAV pulled from Nexus | What | Pulled by |
| --- | --- | --- |
| `org.mule.tools.versionless:versionless-runtime-tools` (classifier per platform) | `descriptor-gen` + `mule-ast` (build tools); `mule-server` + runtime connector libs on the linux-amd64 and darwin-arm64 classifiers | `setup.sh` → `resolve-runtime-tools.sh` |
| `org.mule.tools.versionless:versionless-validator` (public Nexus, newest release by default) | switch-validator fat jar (bakes its own connector `dsl`/`xsd`) | the plugin's `validate-switch` goal, by GAV, at the `validate` phase |
| `org.mule.tools.versionless:versionless-core-descriptors` (public Nexus, newest release by default) | built-in descriptors (`mule`, `ee`, runtime-provided modules), supported elements, runtime flags, DataWeave capabilities | `setup.sh` / `build.sh` → `resolve-core-descriptors.sh` |
| `org.mule.versionless.connectors:mule-<name>-connector` (Anypoint Exchange, classifier `connector-versionless`) | per-connector bundle (`extension-model.json` + `dsl.json` + `schema.xsd`, with a `release-manifest.json`) | the plugin's `process-sources`, by Maven coordinate |

### Where the plugin comes from

The versionless build lives in one artifact, `org.mule.tools.maven:mule-maven-plugin`. Its
modules (`mule-packager`, `mule-classloader-model`, `mule-deployer`, `mule-artifact-tools`) are
released with it under the same version and arrive as transitive dependencies.

`setup.sh` makes `mule-maven-plugin:${MULE_MAVEN_PLUGIN_VERSION}` (default `4.11.0`)
resolvable in `~/.m2`:

| Case | Source |
| --- | --- |
| `MULE_MAVEN_PLUGIN_LOCAL_DIR=<plugin checkout>` | runs `mvn -DskipTests install` there (an unpublished build) |
| a release version, e.g. `4.11.0` | public MuleSoft Nexus releases (`repository.mulesoft.org`); reused from `~/.m2` when present |
| a `-SNAPSHOT` version | must already be in `~/.m2` (public Nexus serves no snapshots) |

It writes only under `~/.m2/repository/org/mule/tools/maven/` and is idempotent.

> Until 4.11.0 is released to public Nexus, the default `setup.sh` run fails at the plugin fetch.
> Build the plugin from PR #1107 and use `MULE_MAVEN_PLUGIN_LOCAL_DIR`. A checkout installs its own
> version (e.g. `4.11.0-SNAPSHOT`, which `setup.sh` prints); the app pom's plugin version must match
> it — the switch writes `4.11.0-SNAPSHOT`.
>
> The build-time switch gate is the plugin's `validate-switch` goal, which not every plugin build
> has. `build.sh` prints `switch gate ran ✓` when it ran, and a WARNING when it did not (then
> `-DswitchValidatorVersion` is ignored); in that case run **skill validate-versionless-switch**
> on the classic app before switching.

## Prerequisites

```bash
java -version   # needs JDK 17
mvn -version    # needs Maven 3.8+
```

Access:

- **Public Nexus** (plugin release, switch validator) needs no credentials.
- **Anypoint Exchange** (connector bundles): put your Exchange `<server>` credentials
  (id `anypoint-exchange-v3`) in your Maven `settings.xml` and pass it via `MAVEN_SETTINGS`.
- **Internal Nexus** (`setup.sh`, build tools only, used only when public Nexus has no `versionless-runtime-tools` release): the **Salesforce VPN** plus
  `NEXUS_USERNAME` / `NEXUS_PASSWORD` exported (or a `~/.netrc` entry for
  `nexus-proxy.repo.local.sfdc.net`). These are **local credentials** — never
  commit, echo, or bake them into any file.

Env overrides (all optional):

- `RUNTIME_TOOLS_VERSION` — a released `versionless-runtime-tools` version to take from
  public Nexus (default: the newest release). A `-SNAPSHOT` value skips public and uses the
  internal Nexus.
- `RUNTIME_TOOLS_INTERNAL_VERSION` — no default. Set it only to use an internal snapshot when
  public Nexus has no release (snapshots have no "latest"; browse the GAV dir under the internal
  Nexus snapshots repo). Without it and without a public release, `setup.sh` stops and tells you
  to set it or `RUNTIME_TOOLS_ZIP`.
- `NEXUS_SNAPSHOTS_URL` — the internal snapshots repo base.
- `RUNTIME_TOOLS_ZIP` — path to a locally built runtime-tools ZIP, to set up the
  build tools **offline** without touching Nexus.
- `MULE_MAVEN_PLUGIN_VERSION` / `MULE_MAVEN_PLUGIN_LOCAL_DIR` — plugin version, or a
  plugin checkout to `mvn install` (see "Where the plugin comes from").
- `VERSIONLESS_VALIDATOR_VERSION` / `VERSIONLESS_VALIDATOR_REPO` — validator release
  (default: the newest release, the same as the validate skill; 0.1.0 if Nexus is unreachable) and repo
  (default public releases).
- `CONNECTOR_REPOSITORY_URL` / `CONNECTOR_REPOSITORY_IDS` / `CONNECTOR_VERSION_STRATEGY` —
  use another connector repository instead of Exchange (e.g. internal CI snapshots with
  `LATEST_SNAPSHOT`; needs the Nexus credentials).
- `MAVEN_SETTINGS` — path to YOUR `settings.xml`, used verbatim by `build.sh`
  (Exchange credentials, or a Maven Central mirror setup).

## Scripts

Invoke them by the **absolute path** under the skill's base directory (the "skill is now active" message in Cline/Vibes; "Base directory for this skill" in Claude Code) —
do not construct relative `../scripts/...` paths (the working directory shifts
between turns). Each script locates its assets relative to its own location, so
they work from any CWD.

| Script | Purpose |
| --- | --- |
| `scripts/setup.sh` | Make the plugin resolvable in `~/.m2` (public Nexus release, or a local build); pull `descriptor-gen` + `mule-ast` and the core-descriptors zip from Nexus and cache them; verify they run + the toolchain. Run once per machine. |
| `scripts/build.sh <project-dir>` | `mvn clean package` driving the Nexus-pulled build tools; the plugin resolves the switch validator (newest public release unless pinned) + each connector (Exchange) by GAV. Runs the switch gate, then produces the versionless jar. |
| `scripts/deploy-run.sh {start\|stop\|deploy <jar> [name]\|run <app>/<flow> [body]\|list\|undeploy <app>}` | (linux-amd64, darwin-arm64) Drive `mule-server`. |
| `scripts/resolve-runtime-tools.sh` | Shared Nexus fetcher: picks this host's classifier, sha256-verifies, caches the ZIP, unpacks into `--out-dir`. Called by `setup.sh`; not run directly. |
| `scripts/resolve-core-descriptors.sh` | Fetches `versionless-core-descriptors` (newest, or `CORE_DESCRIPTORS_VERSION`; `CORE_DESCRIPTORS_ZIP` for a local zip) from public Nexus, sha256-verifies, caches and unpacks it; prints the dir. Called by `setup.sh` and `build.sh`. |
| `scripts/descriptor-gen-shim.sh` | What the plugin runs as `descriptor-gen`: `core` → copy from the core-descriptors zip; `generate` → copy the connector bundle's own `dsl.json` + `schema.xsd` (the real binary only if the bundle ships none). Not run directly. |

## Workflow

### Rules that always apply

1. **Confirm the packaging first.** This skill only builds
   `mule-application-versionless` projects. If the pom's packaging is
   `mule-application` (classic), stop and point the user at
   **skill switch-classic-mule-to-versionless**.
2. **Run `setup.sh` before the first build on a machine.** It is idempotent — a
   redundant run is harmless — but skipping it on a fresh machine makes the build
   fail resolving the plugin or finding the build tools.
3. **Never mutate the user's app to make it build.** The binaries and the Nexus
   repo URLs are passed to Maven as `-D` flags by `build.sh`; do not edit the pom
   to hardcode paths or repositories.
4. **Deploy the jar in-tree — never copy it out of the project.** At deploy time
   the runtime discovers the app's `project-manifest.json` by walking up from the
   jar's location to an ancestor `pom.xml`; only then does it load the connectors
   the app declares (e.g. HTTP). Deploy
   `<project-dir>/target/*-mule-application-versionless.jar` by its **absolute
   path**. Copying the jar to `/tmp` (or any directory with no ancestor `pom.xml`)
   severs that discovery — the connectors never load and a connector-dependent app
   silently falls back to builtin behavior (e.g. an APIkit
   `<http:listener path="/api/*">` fails to mount at `/api/*`), with no deploy
   error to warn you. The default app name is the jar's file stem, so an in-tree
   deploy yields a long app name — that is expected; copy the exact `name` from
   the deploy response, or pass your own name to `deploy`.
5. **Connector `artifactId` values in `project-manifest.json` are matched case-sensitively.**
   Each connector is `{ "groupId": "org.mule.versionless.connectors", "artifactId": "<connector-maven-artifactId>" }`,
   where the `artifactId` is the connector's Maven artifactId — e.g. `mule-http-connector`
   — copied verbatim from the pom dependency the switch moved into the manifest. The
   runtime does an exact, case-sensitive lookup against the loaded connector library, so a
   mismatched or altered `artifactId` deploys as `app requires connectors not installed on
   this host` even when the connector is bundled. Keep the `artifactId` exactly as the
   switch wrote it.
6. **Every request to the app port needs the app name header.** The runtime keeps
   one route table per app. `deploy-run.sh deploy <jar> [name]` sends `{"name","path"}` to
   `POST /apps`. The name defaults to the jar's file stem, sanitized to 1–128
   characters of `A-Za-z0-9._-`. Pass a second argument to choose another name.
   Every request to port 8081 must then carry `x-muleversionless-appname: <name>`.
   `deploy-run.sh run <name>/<flow>` adds it for you, taking the name from the first path segment (set `MULE_APP_NAME` when it is not — an HTTP listener path such as `x` or an APIkit route `api/books`). For any other client, such as `curl`, add it
   yourself. A missing, repeated, empty or non-ASCII header returns `400`. An
   unknown app returns `404`. The flow never sees the header. This needs a
   `mule-server` built from a ref that includes the header routing (mule-versionless
   PR #398). Older bundled binaries ignore the name and the header.

### Step 1: Confirm the project and set up the toolchain

Determine the project root — the directory containing `pom.xml`. If the user did
not name one, use the current working directory. Confirm the packaging:

```bash
grep -m1 '<packaging>' <project-dir>/pom.xml   # expect mule-application-versionless
```

If it is not versionless, stop (see Rule 1). Otherwise run setup (safe to repeat):

```bash
# On the VPN, with NEXUS_USERNAME / NEXUS_PASSWORD exported (or ~/.netrc).
<skill-dir>/scripts/setup.sh
```

This installs the plugin and pulls + smoke-tests the build tools. If setup reports
a 401 it is a Nexus-auth problem (VPN/creds); if it reports an unsupported platform
or a binary that won't run, see [Unsupported platform](#unsupported-platform) — the
build can't succeed otherwise.

### Step 2: Build

```bash
<skill-dir>/scripts/build.sh <project-dir>
```

Watch the Maven log for the markers — they confirm each stage fired, in order:

- `Validating versionless switchability (profile 'strict')…` then `… passed` —
  the switch gate (validator jar resolved from public Nexus). If the app **cannot**
  switch, the build **stops here** with `The application cannot switch to a
  versionless Mule runtime` and no jar is produced (see
  [Troubleshooting](#troubleshooting)).
- `Fetching connector '…' org.mule.versionless.connectors:…` — each declared
  connector resolved from Anypoint Exchange.
- `Generating Mule Core descriptor from the runtime binary` — the plugin's wording; with the
  shim the core descriptor is copied from the core-descriptors zip, not generated.
- `'versionlessMode' enabled: … generating the AST via the mule-ast binary …`
- `Generated artifact.ast at …/target/META-INF/mule-artifact/artifact.ast`
- `Building zip: …-mule-application-versionless.jar`

On success the script prints the jar path and confirms
`META-INF/mule-artifact/artifact.ast  ✓`. That file is the deploy contract — if
the check fails, deploy will fail; see [Troubleshooting](#troubleshooting).

**For the "until the build" handover, Step 2 is the finish line.** Steps 3–4 need
a host whose runtime-tools ship `mule-server` (see [the boundary](#the-until-the-build-boundary)).

### Step 3: Start the runtime  *(linux-amd64, darwin-arm64)*

```bash
<skill-dir>/scripts/deploy-run.sh start
```

Starts `mule-server` in the background: **control** server on `127.0.0.1:9090`
(deploy/undeploy/list, localhost-only) and **app** server on `0.0.0.0:8081`
(flow traffic). If either port is taken, set `MULE_CONTROL_PORT` /
`MULE_APP_PORT` (the script and server both honor them) and re-run. On start it
also prints the `connectors:` directory it will `dlopen` native connector
libraries from — the runtime-tools `connectors/` dir (next to `bin/`) by
default; override it with `MULE_CONNECTOR_DIR` to point at a different set. The
server keeps running until `deploy-run.sh stop`.

> It sets `MULE_MAX_PAYLOAD_BYTES=1048576` and `MULE_RESTRICT_LOOPBACK=true`, the runtime
> image's defaults (override either by exporting it). On a classifier whose ZIP has no
> `mule-server` this step stops immediately: run on linux-amd64 or darwin-arm64, or point
> `MULE_CONNECTOR_DIR` + a locally built `mule-server`.

### Step 4: Deploy and run  *(linux-amd64, darwin-arm64)*

Deploy the jar straight from `target/` — **in-tree, by absolute path** — so the
runtime can discover `project-manifest.json` and load the app's connectors (see
Rule 4). Do **not** copy it to `/tmp` first:

```bash
JAR="$(ls <project-dir>/target/*-mule-application-versionless.jar)"
<skill-dir>/scripts/deploy-run.sh deploy "$JAR"
# → {"name":"…-mule-application-versionless","flow_count":1,"routes":["/…-mule-application-versionless/flowtotestpayload"],"status":"deployed"}
```

The route prefix is the jar's file stem, so an in-tree deploy yields a long
`/<artifact-name>/<flow>` route — expected. Capture the exact route from the
deploy response and reuse it. The request body becomes the message payload; pass
JSON to exercise expression-driven flows:

```bash
ROUTE="<artifact-name>/flowtotestpayload"   # copy from the deploy response's routes[]
<skill-dir>/scripts/deploy-run.sh run "$ROUTE" '{"msg":"hi"}'
# → Versionless is ready to rock!
<skill-dir>/scripts/deploy-run.sh run "$ROUTE" '{}'
# → Are you sure you want to build your integration with Classic Mule?
```

For an APIkit-style app the registered routes are the listener paths themselves
(e.g. `/api/*`), not `/<app>/<flow>` — hit them directly (e.g.
`curl http://localhost:8081/api/books`). Always use the exact routes from the
deploy response. List and clean up as needed:

```bash
<skill-dir>/scripts/deploy-run.sh list
<skill-dir>/scripts/deploy-run.sh undeploy <app-name>   # the "name" from the deploy response
<skill-dir>/scripts/deploy-run.sh stop
```

### Step 5: Report

Report concisely: the jar produced, that `artifact.ast` is present, the routes
registered (if you ran the runtime), and the flow responses observed. If anything
needed manual follow-up (a port override, a Nexus-auth fix, a platform note),
state it plainly. For a build-only handover, report the green build and the jar.

## Best Practices

- **Set up once, build many.** ✅ Run `setup.sh` a single time per machine, then
  iterate with `build.sh`. ❌ Don't re-install the plugin before every build. (The
  one Nexus round-trip is the setup fetch; the cached tools are reused.)
- **Deploy in-tree, never from `/tmp`.** ✅ Deploy
  `target/*-mule-application-versionless.jar` by absolute path so
  `project-manifest.json` stays discoverable and connectors load. ❌ Copying the
  jar to `/tmp` (or anywhere with no ancestor `pom.xml`) stops connectors from
  loading and silently masks connector-dependent routing (e.g. APIkit `/api/*`).
- **One app name at a time.** ✅ `undeploy` before redeploying the same app —
  the runtime rejects a duplicate name with `409`. ❌ Don't expect a second
  `deploy` of the same name to replace the first.
- **Leave the app's files alone.** ✅ Everything the build needs is passed as
  `-D` flags. ❌ Don't hardcode binary paths or Nexus URLs into the pom.
- **Keep the manifest as the switch wrote it.** ✅ Every `project-manifest.json`
  connector entry is `{ "groupId", "artifactId" }`, used by both the build and the
  deploy. ❌ Don't hand-edit or add other fields (Rule 5).

## Troubleshooting

**`grep` shows packaging `mule-application` (not versionless):** this is a
classic app; this skill does not build it. Use
**skill switch-classic-mule-to-versionless** to convert it first.

**`build.sh` fails with `401`/`Unauthorized` resolving a connector:** Exchange credentials are
missing. Add a `<server>` with id `anypoint-exchange-v3` to your settings.xml and set `MAVEN_SETTINGS`.

**`setup.sh` fails with `401`/`Unauthorized` resolving the build tools:**
a Nexus-auth problem, not a skill defect. Confirm you are on the Salesforce VPN and
`NEXUS_USERNAME`/`NEXUS_PASSWORD` are exported (or `~/.netrc` has an entry for
`nexus-proxy.repo.local.sfdc.net`). For an offline setup, set `RUNTIME_TOOLS_ZIP`
to a locally built runtime-tools ZIP (that covers the build tools; the validator and
connectors still resolve from public Nexus and Exchange).

**Build or `setup.sh` fails resolving `mule-maven-plugin`:** 4.11.0 is not yet on public Nexus, or
`setup.sh` was not run (or ran against a different `~/.m2`). Build the plugin from PR #1107 and run
`MULE_MAVEN_PLUGIN_LOCAL_DIR=<plugin checkout> scripts/setup.sh`. If the build then can't resolve
the plugin version, the app pom's version differs from the one `setup.sh` printed — make them match.

**`build.sh` warns `the switch gate did NOT run`:** the installed plugin build has no
`validate-switch` goal, so the build packaged without the switchability check. Use a plugin build
that has it, or run **skill validate-versionless-switch** on the classic app yourself.

**Build fails, `the runtime binary failed for bundle 'mule-core'` / `unknown subcommand "core"`:**
the plugin was handed the real `descriptor-gen` (0.1.1+ has no `core`). Build through `build.sh`,
which passes `descriptor-gen-shim.sh`; or the core-descriptors fetch failed — check the
`core-descriptors:` line, or set `CORE_DESCRIPTORS_ZIP` to a local zip.

**Build fails, `extension-model.json carries the legacy key "parameterModels"`:** the connector bundle
ships no `dsl.json`/`schema.xsd` (or the shim could not find it in `~/.m2`; set `MAVEN_LOCAL_REPO` if
your local repository is elsewhere), so the real `descriptor-gen` tried to generate them from an old
model. Use a bundle version that ships its descriptors.

**Build can't find `descriptor-gen` / `mule-ast`:** the Nexus fetch didn't
populate the tools cache. Re-run `setup.sh` (it pulls + caches them); confirm it
ends with the two binary paths printed.

**Build resolves the wrong repo / the Nexus or Exchange repos are ignored:** your `~/.m2`
settings likely mirror Maven Central (`<mirrorOf>*</mirrorOf>`), which intercepts
the plugin's requests. Point `MAVEN_SETTINGS` at your own settings.xml that excludes
the validator and Exchange repositories from the mirror (see Prerequisites).

**Build fails at `validate`, `The application cannot switch to a versionless Mule
runtime`:** this is the switch gate doing its job — the app uses something the
versionless runtime can't honor. The validator writes a report (path printed in
the log) listing the blockers. This is a real finding about the app, not a skill
defect; fix the flagged constructs (or run
**skill switch-classic-mule-to-versionless** for guidance) and rebuild. The
build stops before packaging, so no jar is produced.

**Build fails, `entries with only a 'name' are no longer supported`:** an old
`project-manifest.json` entry has no Maven coordinate. Re-run
**skill switch-classic-mule-to-versionless**, or write the entry as
`{ "groupId": "org.mule.versionless.connectors", "artifactId": "<connector-maven-artifactId>" }` (Rule 5).

**Build fails fetching a connector (`… has no connector bundle`, `missing
<model>`, or a verify/sha256 error):** the declared coordinate isn't published to
the Nexus snapshots repo, or its `release-manifest.json` doesn't match the zip.
Confirm the app declares a connector that is published (`mule-http-connector`,
`mule-salesforce-connector`, `mule-twilio-connector`, …) and that
`RUNTIME_TOOLS_VERSION` / the connector snapshots are the current build.

**Build fails: `Cannot run program "…/descriptor-gen"` or `mule-ast`:** the
pulled binary doesn't run on this OS/arch (classifier mismatch). See
[Unsupported platform](#unsupported-platform).

**`artifact.ast NOT found in the jar`:** the app has no `src/main/mule/*.xml`
with a named `<flow>`, or the packaging isn't versionless so the AST step never
ran. Confirm the flow XML and the packaging, then rebuild.

**Deploy `400`, `JAR missing META-INF/mule-artifact/artifact.ast`:** the jar was
built without the AST (a classic jar, or a build where the AST step was skipped).
Rebuild with `build.sh` and confirm the `✓` line.

**Deploy `400`, `artifact contains no flows`:** the AST has only configs/sources
(e.g. just an `<http:listener-config>`), no `<flow>`. Add a named flow.

**Deploy `400`, `app requires connectors not installed on this host: <name>`:** the
runtime could not load a connector the app's `project-manifest.json` declares. Either
(a) the connector library is missing from the runtime's connectors dir — you are on a
classifier whose ZIP has no runtime connector libs (only the linux-amd64 and
darwin-arm64 ZIPs ship them); (b) the manifest `artifactId` does not match the connector coordinate the
runtime resolves against — it must be the connector's Maven artifactId exactly as the
switch wrote it (e.g. `mule-http-connector`), not hand-altered — see Rule 5; or (c) the
connector library and `mule-server` were built from different refs, so their ABI versions
differ — the server log shows `'mule_extension' library version mismatch`. Rebuild both
from the same ref.

**Connector-dependent routing misbehaves but deploy returned `201` (no error):**
you deployed the jar from `/tmp` or another directory with no ancestor `pom.xml`.
The runtime then can't discover `project-manifest.json`, the declared connectors
never load, and the app silently falls back to builtin behavior — e.g. an APIkit
`<http:listener path="/api/*">` fails to mount at `/api/*` and only name-based
routes appear, or requests hit the server's `no route matches path` 404 instead
of the connector's routing. Deploy the in-tree `target/` jar by absolute path
(Rule 4, Step 4); confirm the server log shows the connector loaded (e.g.
`loaded extension "HTTP"`) and the expected paths appear in the deploy response's
`routes[]`.

**Deploy `409`, `already deployed`:** that app name is live. `undeploy <name>`
first, or deploy from a differently-named jar copy.

**Run `404`, `no route matches path`:** wrong `<app>/<flow>`. Use the exact entry
from the deploy response's `routes[]` (or `deploy-run.sh list`).

**`start` fails, `Address already in use`:** port 9090 or 8081 is taken. Re-run
with `MULE_CONTROL_PORT=19090 MULE_APP_PORT=18081 <skill-dir>/scripts/deploy-run.sh start`
(carry the same vars into `deploy`/`run`).

**`start` fails, `no mule-server in …`:** the runtime-tools ZIP pulled for your
classifier doesn't include `mule-server` — deploy/run needs linux-amd64 or darwin-arm64
(runtime-tools 0.1.1+; see [the boundary](#the-until-the-build-boundary)).

### Unsupported platform

The Nexus `versionless-runtime-tools` artifact ships one ZIP per classifier
(`darwin-arm64`, `darwin-amd64`, `linux-amd64`, `linux-arm64`). `setup.sh` picks
this host's automatically; Windows is not served. If the pulled binaries don't run
(classifier mismatch, or you need a platform Nexus doesn't publish), build the
tools from the `mule-versionless` repo and point `RUNTIME_TOOLS_ZIP` at a ZIP you
assemble, or drop them into the tools cache:

```bash
# in a mule-versionless checkout (workspace vendors crates → build offline):
cargo build --offline --release -p mule_descriptor_gen --bin descriptor-gen
cargo build --offline --release -p cli                 --bin mule-ast
cargo build --offline --release -p mule_server         --bin mule-server   # deploy/run on a host the ZIPs do not cover
```

> **Assemble a ZIP matching the published layout:** place the three binaries under
> `<classifier>/` (e.g. `darwin-arm64/descriptor-gen`, `.../mule-ast`) and zip it,
> then point `RUNTIME_TOOLS_ZIP` at it so `resolve-runtime-tools.sh` unpacks it
> instead of hitting Nexus. Use this only when you need a platform Nexus doesn't serve.

Re-run `setup.sh`; its smoke test will confirm the tools run.

## Related Skills

- **skill switch-classic-mule-to-versionless**: convert a classic Mule app to versionless (writes `project-manifest.json`, moves connectors) — run it *before* this skill if the app is still classic.
- **skill upgrade-mule-app**: upgrade connector/runtime versions and Java compatibility.
- **skill build-mule-integration**: scaffold a new Mule integration from scratch.
