---
name: build-run-versionless-app
description: >
  Build a versionless Mule application to a deployable jar and run it on the
  versionless runtime — no IDE, no platform connection. The only vendored
  artifact is the mule-maven-plugin snapshot (on no remote repo yet); the build
  tools (descriptor-gen, mule-ast), the switch validator, and the connector
  bundles are pulled by GAV from the internal Nexus, so `mvn package` gates
  switchability, generates connector schemas + the artifact AST, and the runtime
  deploys and serves the flows over HTTP. TRIGGER when: user asks to "build/package
  a versionless Mule app", "run/deploy a versionless app", "test the versionless
  build end-to-end", "generate the artifact.ast", or "start the versionless
  runtime". DO NOT TRIGGER when: the user wants to convert a classic app to
  versionless (skill switch-classic-mule-to-versionless), upgrade connector or
  runtime versions (skill upgrade-mule-app), or scaffold a brand-new integration
  (skill build-mule-integration).
license: Apache-2.0
compatibility: >
  Requires JDK 17 and Maven 3.8+, the Salesforce VPN, and Nexus credentials
  (NEXUS_USERNAME / NEXUS_PASSWORD or a ~/.netrc entry). The build tools are
  pulled from Nexus for THIS host's classifier (darwin/linux × arm64/amd64);
  Windows is not served. Deploy/run (mule-server) is a linux-amd64 concern —
  see "The 'until the build' boundary".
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

**Nothing but the `mule-maven-plugin` snapshot is checked into this skill.** The
build tools (`descriptor-gen`, `mule-ast`), the switch **validator** jar, and the
connector **bundles** are all pulled by GAV from the internal Nexus at setup/build
time. That is deliberate: those artifacts are published by the
`nexus-publish-combined` build, and vendoring them would ship stale, platform-
locked blobs. The one exception is the plugin itself, whose versionless build path
lives on an unreleased `4.11.0-SNAPSHOT` that no remote repo serves yet — it can be
checked in **until its PR (mule-maven-plugin#1151) merges and the plugin releases.**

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
runtime connector libraries, which ship **only in the linux-amd64 host-lane ZIP**.
So deploy/run is a **linux-amd64** concern. On a darwin host it is out of scope:
`deploy-run.sh start` fails fast with a clear message. A handover to "test until
the build" therefore stops at a green `build.sh` and a jar containing
`artifact.ast`; Steps 3–4 below are for whoever runs on linux-amd64 (or a locally
built runtime).

## What this skill does

Given a versionless Mule project root (a `pom.xml` with
`<packaging>mule-application-versionless</packaging>`), it:

1. **Sets up** the toolchain once: installs the bundled
   `mule-maven-plugin:4.11.0-SNAPSHOT` into `~/.m2`, then pulls the
   `versionless-runtime-tools` ZIP for THIS host's classifier from Nexus and
   caches `descriptor-gen` + `mule-ast` under `XDG_CACHE_HOME`.
2. **Builds** the app with `mvn package`. The plugin first runs the switch
   validator at the `validate` phase — resolving the `versionless-validator` jar
   **by GAV from Nexus** — and **fails the build** if the app cannot switch to a
   versionless runtime; on a clean app it then drives `descriptor-gen` (each
   connector's `dsl.json` + `schema.xsd`) and `mule-ast` (the app's flow XML →
   `META-INF/mule-artifact/artifact.ast`), with each connector's
   `extension-model.json` resolved **by Maven coordinate from Nexus**. Output: a
   `*-mule-application-versionless.jar`.
3. **(linux-amd64) Deploys and runs** the jar on `mule-server` from the host-lane
   runtime-tools: the runtime reads only `META-INF/mule-artifact/artifact.ast`
   from the jar, `dlopen`s each connector the app's `project-manifest.json`
   declares, builds the flows, and registers one HTTP route per flow at
   `/<app>/<flow>`.

The three phases correspond to the three scripts (`setup.sh`, `build.sh`,
`deploy-run.sh`); `resolve-runtime-tools.sh` is the shared Nexus fetcher they call.

## What's checked in vs. pulled from Nexus

| Path | What | Checked in? |
| --- | --- | --- |
| `m2-plugin/org/mule/tools/maven/**` | `mule-maven-plugin:4.11.0-SNAPSHOT` (5 modules, jar+pom) | **YES** — the one vendored set; the versionless build path lives only in this unreleased snapshot (see "Why the plugin is still vendored") |
| `example-app/` | a ready-to-build versionless demo app | YES — a self-contained test fixture, not a prod artifact |
| `scripts/*.sh` | `setup.sh`, `build.sh`, `deploy-run.sh`, `resolve-runtime-tools.sh` | YES — skill logic |

| GAV pulled from Nexus | What | Pulled by |
| --- | --- | --- |
| `org.mule.tools.versionless:versionless-runtime-tools` (classifier per platform) | `descriptor-gen` + `mule-ast` (build tools); `mule-server` + runtime connector libs on the linux-amd64 classifier only | `setup.sh` → `resolve-runtime-tools.sh` |
| `org.mule.tools.versionless:versionless-validator:0.0.1-SNAPSHOT` | switch-validator fat jar (bakes its own connector `dsl`/`xsd`) | the plugin's `validate-switch` goal, by GAV, at the `validate` phase |
| `org.mule.versionless.connectors:mule-<name>-connector` (classifier `connector-versionless`) | per-connector bundle (`extension-model.json` + `release-manifest.json`) | the plugin's `process-sources`, by Maven coordinate |

### Why the plugin is still vendored

`mule-maven-plugin:4.11.0-SNAPSHOT` is **not** on any remote Maven repository —
it exists only as a local `mvn install` from the plugin's feature branch
(`tzeree/versionless-core-runtime-provided` = PR #1151 HEAD: the switch-gate
commit `998925e5` plus the core fix `8b62aa54`, which stops the plugin shelling
out to `descriptor-gen core` — the Nexus `descriptor-gen` no longer has that
subcommand). A versionless `mvn package` therefore fails on any machine that
hasn't installed it. `setup.sh` copies the bundled jar+pom set into the user's
`~/.m2` so the build resolves it locally; it writes only under
`~/.m2/repository/org/mule/tools/maven/` and is idempotent. See
`m2-plugin/PROVENANCE.txt` for exact commits/sha256. Once PR #1151 merges and the
plugin releases, this set drops too and `setup.sh` resolves the plugin from Nexus
like everything else.

## Prerequisites

```bash
java -version   # needs JDK 17
mvn -version    # needs Maven 3.8+
```

Nexus access — required for `setup.sh` (build tools) and `build.sh` (validator +
connectors):

- On the **Salesforce VPN**.
- `NEXUS_USERNAME` / `NEXUS_PASSWORD` exported (or a `~/.netrc` entry for
  `nexus-proxy.repo.local.sfdc.net`). These are **local credentials** — never
  commit, echo, or bake them into any file; the scripts pass them to Maven via
  `${env.*}` in a generated settings.xml and never write them to disk.

Env overrides (all optional):

- `RUNTIME_TOOLS_VERSION` — the pinned `versionless-runtime-tools` snapshot to
  pull (snapshots have no "latest"; `setup.sh` and `build.sh` share the default).
  Browse the GAV dir under the Nexus snapshots repo to find the current build.
- `NEXUS_SNAPSHOTS_URL` — the snapshots repo base (default: the internal
  nexus-proxy snapshots group).
- `RUNTIME_TOOLS_ZIP` — path to a locally built runtime-tools ZIP, to set up the
  build tools **offline** without touching Nexus.
- `MAVEN_SETTINGS` — path to YOUR `settings.xml`, used verbatim by `build.sh`
  instead of its generated one. **Set this if your org mirrors Maven Central**
  (a `<mirror><mirrorOf>*</mirrorOf>` would otherwise intercept the Nexus repos):
  add `<server>` entries with ids `versionless-connectors` and
  `versionless-validator` to your settings so the two Nexus repos still
  authenticate while your Central mirror keeps working.

## Scripts

Invoke them by the **absolute path** given in the "skill is now active" message —
do not construct relative `../scripts/...` paths (the working directory shifts
between turns). Each script locates its assets relative to its own location, so
they work from any CWD.

| Script | Purpose |
| --- | --- |
| `scripts/setup.sh` | Install the bundled plugin into `~/.m2`; pull `descriptor-gen` + `mule-ast` from Nexus and cache them; verify they run + the toolchain. Run once per machine. |
| `scripts/build.sh <project-dir>` | `mvn clean package` driving the Nexus-pulled build tools; the plugin resolves the switch validator + each connector from Nexus by GAV. Runs the switch gate, then produces the versionless jar. |
| `scripts/deploy-run.sh {start\|stop\|deploy <jar>\|run <app>/<flow> [body]\|list\|undeploy <app>}` | (linux-amd64) Drive the host-lane `mule-server`. |
| `scripts/resolve-runtime-tools.sh` | Shared Nexus fetcher: picks this host's classifier, sha256-verifies, caches the ZIP, unpacks into `--out-dir`. Called by `setup.sh`; not run directly. |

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
   one route table per app. `deploy-run.sh deploy` sends `{"name","path"}` to
   `POST /apps`. The name defaults to the jar's file stem, sanitized to 1–128
   characters of `A-Za-z0-9._-`. Pass a second argument to choose another name.
   Every request to port 8081 must then carry `x-muleversionless-appname: <name>`.
   `deploy-run.sh run` adds it for you. For any other client, such as `curl`, add it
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

> **No project of your own?** Use the bundled demo: copy `example-app/` to a
> writable directory and build that. It is a one-flow app whose `<choice>`
> branches on `payload.msg`, ideal for proving the loop.

### Step 2: Build

```bash
<skill-dir>/scripts/build.sh <project-dir>
```

Watch the Maven log for the markers — they confirm each stage fired, in order:

- `Validating versionless switchability (profile 'strict')…` then `… passed` —
  the switch gate (validator jar resolved from Nexus). If the app **cannot**
  switch, the build **stops here** with `The application cannot switch to a
  versionless Mule runtime` and no jar is produced (see
  [Troubleshooting](#troubleshooting)).
- `Fetching connector '…' org.mule.versionless.connectors:…` — each declared
  connector resolved from Nexus.
- `'versionlessMode' enabled: … generating the AST via the mule-ast binary …`
- `Generated artifact.ast at …/target/META-INF/mule-artifact/artifact.ast`
- `Building zip: …-mule-application-versionless.jar`

On success the script prints the jar path and confirms
`META-INF/mule-artifact/artifact.ast  ✓`. That file is the deploy contract — if
the check fails, deploy will fail; see [Troubleshooting](#troubleshooting).

**For the "until the build" handover, Step 2 is the finish line.** Steps 3–4 need
the linux-amd64 host-lane runtime (see [the boundary](#the-until-the-build-boundary)).

### Step 3: Start the runtime  *(linux-amd64)*

```bash
<skill-dir>/scripts/deploy-run.sh start
```

Starts `mule-server` in the background: **control** server on `127.0.0.1:9090`
(deploy/undeploy/list, localhost-only) and **app** server on `0.0.0.0:8081`
(flow traffic). If either port is taken, set `MULE_CONTROL_PORT` /
`MULE_APP_PORT` (the script and server both honor them) and re-run. On start it
also prints the `connectors:` directory it will `dlopen` native connector
libraries from — the `connectors/` dir alongside the resolved `mule-server` by
default; override it with `MULE_CONNECTOR_DIR` to point at a different set. The
server keeps running until `deploy-run.sh stop`.

> On a darwin host this step stops immediately: the cross runtime-tools ZIP has no
> `mule-server`. Run on linux-amd64, or point `MULE_CONNECTOR_DIR` + a locally
> built `mule-server`.

### Step 4: Deploy and run  *(linux-amd64)*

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
- **Keep both the coordinate and `name` in the manifest.** ✅ Every
  `project-manifest.json` connector entry carries `groupId`/`artifactId` (for the
  build) *and* `name` (for the deploy). ❌ Don't trim it to just the coordinate —
  the build passes but the deploy fails on the missing `name` (Rule 5).

## Troubleshooting

**`grep` shows packaging `mule-application` (not versionless):** this is a
classic app; this skill does not build it. Use
**skill switch-classic-mule-to-versionless** to convert it first.

**`setup.sh` or `build.sh` fails with `401`/`Unauthorized` resolving from Nexus:**
a Nexus-auth problem, not a skill defect. Confirm you are on the Salesforce VPN and
`NEXUS_USERNAME`/`NEXUS_PASSWORD` are exported (or `~/.netrc` has an entry for
`nexus-proxy.repo.local.sfdc.net`). For an offline setup, set `RUNTIME_TOOLS_ZIP`
to a locally built runtime-tools ZIP (that covers the build tools; the validator +
connectors still need Nexus unless you supply them another way).

**Build fails resolving `mule-maven-plugin:4.11.0-SNAPSHOT`:** `setup.sh` was not
run (or ran against a different `~/.m2`). Re-run `scripts/setup.sh` and confirm it
prints "installed mule-maven-plugin".

**Build can't find `descriptor-gen` / `mule-ast`:** the Nexus fetch didn't
populate the tools cache. Re-run `setup.sh` (it pulls + caches them); confirm it
ends with the two binary paths printed.

**Build resolves the wrong repo / the Nexus repos are ignored:** your `~/.m2`
settings likely mirror Maven Central (`<mirrorOf>*</mirrorOf>`), which intercepts
the plugin's Nexus requests. Point `MAVEN_SETTINGS` at your own settings.xml with
the two `<server>` ids (`versionless-connectors`, `versionless-validator`) added
(see Prerequisites).

**Build fails at `validate`, `The application cannot switch to a versionless Mule
runtime`:** this is the switch gate doing its job — the app uses something the
versionless runtime can't honor. The validator writes a report (path printed in
the log) listing the blockers. This is a real finding about the app, not a skill
defect; fix the flagged constructs (or run
**skill switch-classic-mule-to-versionless** for guidance) and rebuild. The
build stops before packaging, so no jar is produced.

**Build fails, `entries with only a 'name' are no longer supported`:** a
`project-manifest.json` connector entry is missing its Maven coordinate. Add
`groupId`/`artifactId` alongside the `name` (Rule 5).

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

**Deploy fails parsing the manifest, `missing field \`name\``:** the build
succeeded but the jar's `project-manifest.json` has a connector entry with only a
Maven coordinate and no `name`. The runtime reads `name` for its connector
lookup. Add `name` to the entry (keeping the coordinate) and rebuild (Rule 5).

**Deploy `400`, `app requires connectors not installed on this host: <name>`:** the
runtime could not load a connector the app's `project-manifest.json` declares. Either
(a) the connector library is missing from the runtime's connectors dir — you are on a
classifier whose ZIP has no runtime connector libs (only the linux-amd64 host-lane ZIP
ships them); (b) the manifest `artifactId` does not match the connector coordinate the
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

**`start` fails, `no mule-server in …`:** you are on a non-linux-amd64 host. The
build tools pulled for your classifier don't include `mule-server` — deploy/run is
linux-amd64 only (see [the boundary](#the-until-the-build-boundary)).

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
cargo build --offline --release -p mule_server         --bin mule-server   # linux-amd64 deploy/run only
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
