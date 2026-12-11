---
name: build-run-versionless-app
description: >
  Build a versionless Mule application to a deployable jar and run it on the
  versionless runtime — no IDE, no platform connection, no network. Bundles the
  native build/runtime binaries (descriptor-gen, mule-ast, mule-server), the
  mule-maven-plugin snapshot, the versionless switch validator, and a connector
  repository, so `mvn package` gates switchability, generates connector schemas +
  the artifact AST, and the runtime deploys and serves the flows over HTTP.
  TRIGGER when: user asks to "build/package a
  versionless Mule app", "run/deploy a versionless app", "test the versionless
  build end-to-end", "generate the artifact.ast", or "start the versionless
  runtime". DO NOT TRIGGER when: the user wants to convert a classic app to
  versionless (skill switch-classic-mule-to-versionless), upgrade connector or
  runtime versions (skill upgrade-mule-app), or scaffold a brand-new integration
  (skill build-mule-integration).
license: Apache-2.0
compatibility: >
  Requires JDK 17 and Maven 3.8+. Bundled native binaries are per-OS/arch
  (currently darwin-arm64); other platforms must be rebuilt from the
  mule-versionless repo (see "Unsupported platform").
allowed-tools: Bash Read Write Edit AskUserQuestion
metadata:
  author: mule-dx-tooling
  version: "1.0.0"
---

# Build & Run a Versionless Mule App

You are a MuleSoft tooling specialist taking a **versionless** Mule application
from source to a running flow, entirely offline.

A versionless app declares its connectors by Maven coordinate
(`groupId`/`artifactId`/`version`) in `project-manifest.json` (not by dependency
in `pom.xml`) and uses `<packaging>mule-application-versionless</packaging>`.
Building one is not a plain `mvn package`: the build first gates the app's
switchability with the versionless validator, then shells out to two native
binaries and resolves connector schemas from a Maven repository, and the result
runs on a native runtime, not the JVM Mule runtime. This skill bundles everything
those steps need, so the whole loop runs with no network and no
separately-installed toolchain beyond a JDK and Maven.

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

## What this skill does

Given a versionless Mule project root (a `pom.xml` with
`<packaging>mule-application-versionless</packaging>`), it:

1. **Sets up** the local toolchain once: installs the bundled
   `mule-maven-plugin:4.11.0-SNAPSHOT` and the bundled
   `versionless-validator:0.0.1-SNAPSHOT` into `~/.m2`, and verifies the bundled
   native binaries run on this host.
2. **Builds** the app with `mvn package`. The plugin first runs the switch
   validator at the `validate` phase and **fails the build** if the app cannot
   switch to a versionless runtime; on a clean app it then drives the bundled
   `descriptor-gen` (connector `dsl.json` + `schema.xsd`, and the baked mule-core
   descriptor) and `mule-ast` (the app's flow XML →
   `META-INF/mule-artifact/artifact.ast`), with each connector's
   `extension-model.json` resolved by Maven coordinate from the bundled `file://`
   connector repository. Output: a `*-mule-application-versionless.jar`.
3. **Deploys and runs** the jar on the bundled `mule-server`: the runtime reads
   only `META-INF/mule-artifact/artifact.ast` from the jar, `dlopen`s each connector
   the app's `project-manifest.json` declares from the bundled
   `bin/<os>-<arch>/connectors/` directory, builds the flows, and registers one
   HTTP route per flow at `/<app>/<flow>`.

The three phases correspond to the three bundled scripts (`setup.sh`,
`build.sh`, `deploy-run.sh`).

## What's bundled

| Path | What | Why |
| --- | --- | --- |
| `bin/<os>-<arch>/{descriptor-gen,mule-ast,mule-server}` | native build + runtime binaries | the build and runtime cannot run without them; they are not on any package registry |
| `bin/<os>-<arch>/connectors/*.dylib` (`.so` on Linux) | native runtime connector libraries (e.g. `libmule_connector_http`) | `mule-server` `dlopen`s connectors at deploy time from `MULE_CONNECTOR_DIR`; `deploy-run.sh` points that here. Without it, any app that declares a connector fails to deploy. Must be ABI-compatible with the bundled `mule-server` (build both from the same ref) |
| `m2-plugin/org/mule/tools/maven/**` | `mule-maven-plugin:4.11.0-SNAPSHOT` (5 modules, jar+pom) | the versionless build path lives in this snapshot, published to no remote repo (see "Why bundle the plugin") |
| `m2-validator/org/mule/tools/versionless/**` | `versionless-validator:0.0.1-SNAPSHOT` (fat jar + pom) | the plugin's `validate-switch` goal resolves this by GAV and shells out to it to gate switchability; it is on no remote repo the skill can reach offline |
| `connector-repo/org/mule/versionless/connectors/**` | a `file://` Maven repo of connector bundles (`connector-versionless.zip` + `release-manifest.json` per connector) | the build resolves each connector the app declares by Maven coordinate from here; shipping the bundles removes any network/Exchange dependency |
| `example-app/` | a ready-to-build versionless demo app | a self-contained target to prove the loop end-to-end |

### Why bundle the plugin and validator

`mule-maven-plugin:4.11.0-SNAPSHOT` is **not** on any remote Maven repository —
it exists only as a local `mvn install` from the plugin's feature branch. A
versionless `mvn package` therefore fails on any machine that hasn't installed
it. The same is true of `versionless-validator:0.0.1-SNAPSHOT`, which the
plugin's `validate-switch` goal resolves by GAV from `~/.m2` and runs as the
switch gate. `setup.sh` copies both bundled jar+pom sets into the user's `~/.m2`
so the build resolves them locally, offline. It writes only under
`~/.m2/repository/org/mule/tools/maven/` and
`~/.m2/repository/org/mule/tools/versionless/`, and is idempotent.

Connectors are **not** seeded into `~/.m2`: `build.sh` points the plugin at the
bundled `connector-repo/` as a `file://` repository (`-D` flags), and Maven
Resolver reads a `file://` repo directly — no install step, no `~/.m2` pollution.

## Prerequisites

```bash
java -version   # needs JDK 17
mvn -version    # needs Maven 3.8+
```

The bundled binaries are **per-OS/arch**. Check that a directory matching this
host exists under `bin/` (e.g. `bin/darwin-arm64/`). If not, see
[Unsupported platform](#unsupported-platform).

## Bundled scripts

Invoke them by the **absolute path** given in the "skill is now active" message —
do not construct relative `../scripts/...` paths (the working directory shifts
between turns). Each script locates the bundled assets relative to its own
location, so they work from any CWD.

| Script | Purpose |
| --- | --- |
| `scripts/setup.sh` | Install the bundled plugin + switch validator into `~/.m2`; verify binaries + toolchain. Run once per machine. |
| `scripts/build.sh <project-dir>` | `mvn clean package` with the bundled binaries + `file://` connector repo; runs the switch gate, then produces the versionless jar. |
| `scripts/deploy-run.sh {start\|stop\|deploy <jar>\|run <app>/<flow> [body]\|list\|undeploy <app>}` | Drive the bundled runtime. |

## Workflow

### Rules that always apply

1. **Confirm the packaging first.** This skill only builds
   `mule-application-versionless` projects. If the pom's packaging is
   `mule-application` (classic), stop and point the user at
   **skill switch-classic-mule-to-versionless**.
2. **Run `setup.sh` before the first build on a machine.** It is idempotent — a
   redundant run is harmless — but skipping it on a fresh machine makes the build
   fail resolving the plugin or the switch validator.
3. **Never mutate the user's app to make it build.** The binaries and the
   connector-repo URL are passed to Maven as `-D` flags by `build.sh`; do not edit
   the pom to hardcode paths.
4. **Deploy the jar in-tree — never copy it out of the project.** At deploy time
   the runtime discovers the app's `project-manifest.json` by walking up from the
   jar's location to an ancestor `pom.xml`; only then does it load the connectors
   the app declares (e.g. HTTP). Deploy
   `<project-dir>/target/*-mule-application-versionless.jar` by its **absolute
   path**. Copying the jar to `/tmp` (or any directory with no ancestor `pom.xml`)
   severs that discovery — the connectors never load and a connector-dependent app
   silently falls back to builtin behavior (e.g. an APIkit
   `<http:listener path="/api/*">` fails to mount at `/api/*`), with no deploy
   error to warn you. The route prefix is the jar's file stem, so an in-tree
   deploy yields a long `/<artifact-name>/<flow>` route — that is expected; copy
   the exact route from the deploy response rather than shortening the jar name.
5. **Each `project-manifest.json` connector entry needs BOTH a Maven coordinate
   and a `name` — they feed two different steps.** The build-time plugin resolves
   the connector bundle by `groupId`/`artifactId`/`version`; the runtime then does
   an exact, case-sensitive `name` lookup against the loaded library at deploy
   time. An entry is therefore
   `{ "name": "HTTP", "groupId": "…", "artifactId": "mule-http-connector", "version": "1.0.0" }`.
   Drop the coordinate and the **build** fails (`entries with only a 'name' are no
   longer supported`); drop `name` (or get its case wrong — `HTTP`, not `http`) and
   the **build still passes** but **deploy** fails (`missing field 'name'`, or
   `app requires connectors not installed on this host`), because the plugin copies
   the manifest into the jar untouched and the runtime reads `name` from it there.

### Step 1: Confirm the project and set up the toolchain

Determine the project root — the directory containing `pom.xml`. If the user did
not name one, use the current working directory. Confirm the packaging:

```bash
grep -m1 '<packaging>' <project-dir>/pom.xml   # expect mule-application-versionless
```

If it is not versionless, stop (see Rule 1). Otherwise run setup (safe to repeat):

```bash
<skill-dir>/scripts/setup.sh
```

This installs the plugin + switch validator and smoke-tests the binaries. If
setup reports an unsupported platform or a binary that won't run, resolve that
first ([Unsupported platform](#unsupported-platform)) — the build can't succeed
otherwise.

> **No project of your own?** Use the bundled demo: copy `example-app/` to a
> writable directory and build that. It is a one-flow app whose `<choice>`
> branches on `payload.msg`, ideal for proving the loop.

### Step 2: Build

```bash
<skill-dir>/scripts/build.sh <project-dir>
```

Watch the Maven log for the markers — they confirm each stage fired, in order:

- `Validating versionless switchability (profile 'strict')…` then `… passed` —
  the switch gate. If the app **cannot** switch, the build **stops here** with
  `The application cannot switch to a versionless Mule runtime` and no jar is
  produced (see [Troubleshooting](#troubleshooting)).
- `Fetching connector '…' org.mule.versionless.connectors:…` — each declared
  connector resolved from the bundled `file://` repo.
- `'versionlessMode' enabled: … generating the AST via the mule-ast binary …`
- `Generated artifact.ast at …/target/META-INF/mule-artifact/artifact.ast`
- `Building zip: …-mule-application-versionless.jar`

On success the script prints the jar path and confirms
`META-INF/mule-artifact/artifact.ast  ✓`. That file is the deploy contract — if
the check fails, deploy will fail; see [Troubleshooting](#troubleshooting).

### Step 3: Start the runtime

```bash
<skill-dir>/scripts/deploy-run.sh start
```

Starts `mule-server` in the background: **control** server on `127.0.0.1:9090`
(deploy/undeploy/list, localhost-only) and **app** server on `0.0.0.0:8081`
(flow traffic). If either port is taken, set `MULE_CONTROL_PORT` /
`MULE_APP_PORT` (the script and server both honor them) and re-run. On start it
also prints the `connectors:` directory it will `dlopen` native connector
libraries from — the bundled `bin/<os>-<arch>/connectors/` by default; override
it with `MULE_CONNECTOR_DIR` to point at a different set. The server keeps
running until `deploy-run.sh stop`.

### Step 4: Deploy and run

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
registered, and the flow responses observed. If anything needed manual
follow-up (a port override, a platform rebuild), state it plainly.

## Best Practices

- **Set up once, build many.** ✅ Run `setup.sh` a single time per machine, then
  iterate with `build.sh`. ❌ Don't re-install the plugin before every build.
- **Deploy in-tree, never from `/tmp`.** ✅ Deploy
  `target/*-mule-application-versionless.jar` by absolute path so
  `project-manifest.json` stays discoverable and connectors load. ❌ Copying the
  jar to `/tmp` (or anywhere with no ancestor `pom.xml`) stops connectors from
  loading and silently masks connector-dependent routing (e.g. APIkit `/api/*`).
  The long route name is the price of a correct deploy.
- **One app name at a time.** ✅ `undeploy` before redeploying the same app —
  the runtime rejects a duplicate name with `409`. ❌ Don't expect a second
  `deploy` of the same name to replace the first.
- **Leave the app's files alone.** ✅ Everything the build needs is passed as
  `-D` flags. ❌ Don't hardcode binary paths or the connector-repo URL into the pom.
- **Keep both the coordinate and `name` in the manifest.** ✅ Every
  `project-manifest.json` connector entry carries `groupId`/`artifactId`/`version`
  (for the build) *and* `name` (for the deploy). ❌ Don't trim it to just the
  coordinate — the build passes but the deploy fails on the missing `name` (Rule 5).

## Troubleshooting

**`grep` shows packaging `mule-application` (not versionless):** this is a
classic app; this skill does not build it. Use
**skill switch-classic-mule-to-versionless** to convert it first.

**Build fails resolving `mule-maven-plugin:4.11.0-SNAPSHOT` or
`versionless-validator:0.0.1-SNAPSHOT`:** `setup.sh` was not run (or ran against
a different `~/.m2`). Re-run `scripts/setup.sh` and confirm it prints "installed
mule-maven-plugin" and "installed versionless-validator".

**Build fails at `validate`, `The application cannot switch to a versionless Mule
runtime`:** this is the switch gate doing its job — the app uses something the
versionless runtime can't honor. The validator writes a report (path printed in
the log) listing the blockers. This is a real finding about the app, not a skill
defect; fix the flagged constructs (or run
**skill switch-classic-mule-to-versionless** for guidance) and rebuild. The
build stops before packaging, so no jar is produced.

**Build fails, `entries with only a 'name' are no longer supported`:** a
`project-manifest.json` connector entry is missing its Maven coordinate. Add
`groupId`/`artifactId`/`version` alongside the `name` (Rule 5).

**Build fails fetching a connector (`… has no connector bundle`, `missing
<model>`, or a verify/sha256 error):** the declared coordinate isn't in the
bundled `connector-repo/`, or its `release-manifest.json` doesn't match the zip.
Confirm the app declares a connector the repo ships (`mule-http-connector`,
`mule-salesforce-connector`, `mule-twilio-connector`) with `version` `1.0.0`, or
add the connector to the repo (see `connector-repo/PROVENANCE.txt`).

**Build fails: `Cannot run program "…/descriptor-gen"` or `mule-ast`:** the
binary for this OS/arch is missing or not executable. See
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
(a) the connector library is missing from `bin/<os>-<arch>/connectors/` — rebuild it
per [Unsupported platform](#unsupported-platform) or run **skill
update-runtime-binaries**; (b) the manifest `name`'s **case** is wrong (use `HTTP`, not
`http` — see Rule 5); or (c) the connector library and `mule-server` were built from
different refs, so their ABI versions differ — the server log shows
`'mule_extension' library version mismatch`. Rebuild both from the same ref.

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

### Unsupported platform

The bundled binaries are compiled per OS/arch. If `bin/<os>-<arch>/` for this
host is absent, build the three binaries from the `mule-versionless` repo and
drop them in:

```bash
# in a mule-versionless checkout (workspace vendors crates → build offline):
cargo build --offline --release -p mule_descriptor_gen --bin descriptor-gen
cargo build --offline --release -p cli                 --bin mule-ast
cargo build --offline --release -p mule_server         --bin mule-server
# then copy target/release/{descriptor-gen,mule-ast,mule-server}
#   into this skill's bin/<os>-<arch>/  (e.g. bin/linux-x86_64/)

# Runtime connector libraries load separately — build one cdylib per connector the
# runtime must serve, FROM THE SAME REF AS mule-server so the ABI matches:
cargo build --offline --release -p mule_connector_http   # -> target/release/libmule_connector_http.{dylib,so}
# then copy the library into this skill's bin/<os>-<arch>/connectors/
```

> **`descriptor-gen` is not on `master`** — build it from
> `feat/versionless-descriptor-generation`; `mule-ast` and `mule-server` come from
> `master`. Full runbook: **skill update-runtime-binaries**.

> **Prefer the automated path:** **skill update-runtime-binaries** does this whole
> runbook in one self-contained run (builds from the right branches, backs up,
> swaps into this skill's `bin/`, writes provenance, and verifies end-to-end). Use
> it instead of the manual `cargo` steps above whenever you have a
> `mule-versionless` checkout.

Re-run `setup.sh`; its smoke test will confirm the new binaries run.

## Related Skills

- **skill update-runtime-binaries**: rebuild and refresh the native binaries (`descriptor-gen`, `mule-ast`, `mule-server`) this skill ships in `bin/` — use it when they're stale or missing for your platform.
- **skill switch-classic-mule-to-versionless**: convert a classic Mule app to versionless (writes `project-manifest.json`, moves connectors) — run it *before* this skill if the app is still classic.
- **skill upgrade-mule-app**: upgrade connector/runtime versions and Java compatibility.
- **skill build-mule-integration**: scaffold a new Mule integration from scratch.