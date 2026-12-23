---
name: switch-classic-mule-to-versionless
description: >
  Switch a classic (versioned) Mule application to a versionless app: it edits the
  project's pom.xml and writes a project-manifest.json that declares the app's connectors
  by their Maven groupId/artifactId. By default it edits the source tree in place; pass --stage to switch
  NON-DESTRUCTIVELY into a staged copy of the project under target/versionless-staging/
  instead, leaving the source untouched. First gates on switchability by running the
  switch validator and refuses to switch while any blocker remains. When the prompt also
  asks to build a jar, it builds the app into a deployable versionless jar (and
  otherwise offers to). TRIGGER when: user asks to "switch/convert/upgrade/migrate a Mule app to
  versionless", "make my Mule project versionless", "create a project-manifest.json",
  "move connectors to the manifest", or "switch and build a versionless jar"; the project
  has a pom.xml with mule-plugin connector dependencies. Trigger phrases include "switch
  to versionless", "versionless app", "classic to versionless". DO NOT TRIGGER when: the
  user wants to upgrade connector/runtime VERSIONS or Java compatibility (that is skill
  upgrade-mule-app), or to build a new integration (skill build-mule-integration).
license: Apache-2.0
compatibility: >
  Requires Node.js 18+ for the switch itself, and JDK 17+ for the switchability gate
  (the validator in the sibling validate-versionless-switch skill, which gets its jar
  from the versionless-validator release on the public Nexus). A Mule 4 application (a pom.xml with mule-application
  packaging). If JDK 17+ or the validator is unavailable, the gate cannot run and the
  switch stops unless the user explicitly opts to skip it.
allowed-tools: Bash Read Write Edit AskUserQuestion
metadata:
  author: mule-dx-tooling
  version: "1.0.0"
---

# Switch a Classic Mule App to Versionless

You are a MuleSoft tooling specialist converting a classic (versioned connector usage) Mule 4
application into a **versionless** application.

Switching to versionless means the app no longer pins each connector to a *versioned*
Maven coordinate in `pom.xml`. Instead, a `project-manifest.json` sibling of `pom.xml`
declares the connectors by their (version-free) groupId/artifactId, and the versionless
runtime resolves them. This
skill performs that switch standalone — no IDE, no platform connection, no network.

**By default the switch edits your source tree in place** — it rewrites `pom.xml` and
writes `project-manifest.json` next to it. The switch is idempotent, so re-running a
fully-migrated app is a no-op: an already-versionless pom stops right after the gate step
with `already-versionless` and writes nothing (it is **not** re-gated — add new connectors
to the manifest by hand, or switch from the classic pom again).

**Pass `--stage` for a non-destructive switch.** With `--stage`, the script never edits
your source tree: it stages a full copy of the project under `target/versionless-staging/`
and writes the versionless `pom.xml` and `project-manifest.json` **there**. The staged copy
is recreated fresh from source on every run, so it is deterministic and safe to re-run, and
your original `pom.xml` and `src/` are left byte-for-byte untouched. The staging dir sits
inside `target/` (which has an ancestor `pom.xml`) so the versionless runtime can still
discover the manifest when you build and deploy the staged jar. Use `--stage` when the user
asks to keep the source tree clean or wants a reversible switch.

When the prompt also asks for a jar — e.g. "switch and build a versionless jar" — this
skill builds the app via the sibling **build-run-versionless-app** skill (building the staging
dir when the switch was staged); otherwise it offers to after switching.

## When to Use This Skill

**Use this skill when the user asks to:**

- "Switch this Mule app to versionless"
- "Migrate my classic Mule project to a versionless app"
- "Create the project-manifest.json and move my connectors into it"

**Trigger keywords:** switch · migrate · versionless · project-manifest.json · classic-to-versionless.

**Do NOT use this skill when:** the user wants to upgrade connector or runtime
**versions** or fix Java compatibility → use **skill upgrade-mule-app**; or to
scaffold a new integration → use **skill build-mule-integration**.

## What this skill does

Given a Mule project root (the directory containing `pom.xml`), it **always gates on
switchability** — it runs the switch validator (the sibling
`validate-versionless-switch` skill) and, when blockers are found, stops before writing
anything. The gate is **enforced by the script itself**: `switch_to_versionless.mjs`
runs the sibling `validate.sh` before planning or writing, and exits `3` (blocked) or `1`
(validator could not run) with nothing written. The result is in the printed result's `validation.status`
(`passed` / `blocked` / `failed`, or `already-versionless` when the pom is already switched — `validate.sh` runs but only reports `ALREADY VERSIONLESS` (no findings, no report), so the run stops there and writes nothing; if the pom has uncommented mule-plugin dependencies that may be new connectors, a warning lists them) and in the headline `result`. **There is no override — the switch is never
performed without the validator running first.** The validator jar writes its own **validation report**
(`target/<projectDir>-versionless-validation-report.json`, git-ignored), which holds the connectors, components, feature
flags and findings. The switch script writes a separate **switch report**
(`target/<projectDir>-versionless-switch-report.json`) with what the switch did, plus a short `validation` section that
points to the validation report as `validation.validatorReport`.

By default the edits below land **in the source tree**. With `--stage`, the script instead
copies the project into `target/versionless-staging/` (excluding `target/` and `.git/`) and
writes everything into that staged copy, leaving source untouched. Either way, once the gate
passes it:

1. Reads `pom.xml` (and its local parent chain) and collects every **candidate** —
   a `<dependency>` with `<classifier>mule-plugin</classifier>` that is **not**
   test-scoped. **The `<classifier>` does NOT tell a connector from a non-connector**: a
   Mule application or domain published to Exchange is consumed with the *same*
   `<classifier>mule-plugin</classifier>` as a real connector. So each candidate is then
   **classified by its own artifact `<packaging>`**, read from the dependency's `.pom` in
   the local Maven repo (`~/.m2/repository`, or `$MAVEN_LOCAL_REPO`):
   - `mule-extension` → a **connector**.
   - `mule-application` / `mule-domain` → a Mule app/domain packaged as a plugin (consumed
     via `<import>`/`<flow-ref>`, contributing no namespace) — **not a connector**: left in
     place in the pom and never written to `project-manifest.json` (reported under
     `needsReview.appsAndDomains[]`).
   - pom **not resolvable** in the local repo → packaging unknown → **fall back** to the
     XML used-in-code heuristic (below). If still unresolved it is left in place and
     reported under `needsReview.unknownPackaging[]` for manual review — never commented out.

   A confirmed connector is written to the manifest only when it is **actually used in the
   app's Mule code** (its XML namespace appears in `src/main/mule`). A confirmed connector
   that is declared but **not** referenced is dropped from the manifest; if it is in the
   **child** pom it is also commented out there (recorded in `needsReview.unusedConnectors[]`), while a
   parent-pom one is left in place (parent POMs are never edited). Test-scoped mule-plugins
   (MUnit tooling) are skipped. **Runtime-provided modules** — APIkit,
   validation, json-logger and the others listed in the validator's `runtime-provided.json`
   (extracted by `validate.sh` to `~/.cache/mule-versionless/capabilities/runtime/runtime-provided.json`;
   override the path with `VERSIONLESS_RUNTIME_PROVIDED`; a module with no `groupId` there matches any
   group), plus `org.mule.modules:mule-ee-core` (the artifact behind the runtime-provided `ee`
   namespace, which that file lists without a coordinate) — are a special case: their
   `<dependency>` is commented out of the child pom like a migrated connector, but they
   are deliberately **not** written to the manifest, because the versionless runtime
   supplies them itself. A `mule-domain` *classifier* on a block is also a belt-and-braces
   guard in the pom rewriter: such a block is never commented out even if its GA coincides
   with a migrated connector's.
2. Derives each connector's Mule XML namespace / prefix (e.g. `http`, `salesforce`,
   `os`) and cross-checks it against the namespaces actually declared in the app's Mule
   XML — this is the **used-in-code gate** (Step 1). The prefix is used only to decide
   whether a connector is used; it is **not** written to the manifest.
3. **Writes** `project-manifest.json` next to `pom.xml` (in the staged copy under
   `--stage`), merging in any manifest already present. Each connector is written as
   `{ groupId, artifactId }` — the `artifactId` is the connector's **Maven artifactId**,
   taken verbatim from its pom `<dependency>` (the same coordinate commented out of the
   pom), under the fixed groupId `org.mule.versionless.connectors`:
   ```json
   {
     "version": "1.0.0",
     "connectors": [
       { "groupId": "org.mule.versionless.connectors", "artifactId": "mule-http-connector" },
       { "groupId": "org.mule.versionless.connectors", "artifactId": "mule-salesforce-connector" }
     ]
   }
   ```
   For example, a pom dependency with `<artifactId>mule-http-connector</artifactId>` and
   `<classifier>mule-plugin</classifier>` becomes
   `{ "groupId": "org.mule.versionless.connectors", "artifactId": "mule-http-connector" }`.
   A source manifest's connectors are **retained**; only genuinely-new connectors
   (used in code and still uncommented in the pom) are appended. A core-only app (no
   connectors) still becomes versionless — the manifest is written with an empty
   `connectors` array.
4. **Comments out** each newly-migrated connector `<dependency>` block in the
   `pom.xml` (the staged copy under `--stage`), so the coordinates are no longer active but stay recoverable
   (`<!-- [versionless] moved to project-manifest.json ... -->`). Runtime-provided
   modules that are excluded from the manifest get a distinct note instead
   (`<!-- [versionless] removed (runtime-provided; not in project-manifest.json) ... -->`).
   Connectors inherited from a parent pom are added to the manifest but their dependency
   is left in place (the script never edits a parent pom).
5. **Makes the pom itself versionless**: flips
   `<packaging>mule-application</packaging>` to
   `<packaging>mule-application-versionless</packaging>` and raises the
   `mule-maven-plugin` version (inline or via its `${property}`) to one that
   understands the versionless build path (`4.11.0-SNAPSHOT`). Both are required — a
   versionless `<packaging>` is unknown to a pre-versionless plugin and the build fails
   with `Unknown packaging: mule-application-versionless`. This is why a core-only app
   still has its pom rewritten even though no connector deps are commented out.

The switch is **deterministic and idempotent**: re-running a fully-migrated app leaves
`pom.xml` and `project-manifest.json` byte-identical (the parser strips comments, so
already-migrated deps are invisible on re-run). Under `--stage` it is additionally
**non-destructive**: each run recreates the staged copy from pristine source, the source
tree is only read, and there is nothing to revert if you decide not to go versionless —
just delete `target/versionless-staging/`. Without `--stage`, the source `pom.xml` is
rewritten in place, so commit or stash first if you want an easy way back.

## Prerequisites

```bash
node --version    # needs 18+ (the switch itself; the script warns on older Node). The validator gate needs no Node, only a JDK
java -version     # needs JDK 17+ (the switchability gate, Step 2) — or set JAVA_HOME
```

Node is assumed present; if `node --version` shows older than 18, tell the user to upgrade to
Node 18+ before running the switch. Only the switch script needs Node; the gate needs only a JDK.

**Windows.** The scripts need `bash` on PATH (use **Git Bash only** — WSL's bash, often found first as `System32\bash.exe`, cannot open `C:\` paths); run them from Git Bash. The switch and
the gate work there. **Building the jar does not** — see Step 5. If a script fails with
`$'\r': command not found`, it was checked out with CRLF line endings: set
`git config core.autocrlf input` and re-checkout (the repo's `.gitattributes` forces LF for `*.sh`).
A CRLF `pom.xml` is fine: the switch keeps its line endings.

The current working directory (or the path you pass) must be a Mule application
root — it must contain a `pom.xml`. The gate also needs the sibling
`validate-versionless-switch` skill present alongside this one (it runs the
validator; both ship in the same `mule-development` plugin — if it is absent, install the
plugin rather than copying single skills), and network access to the public Nexus (no credentials) or a cached validator jar. If the JDK,
the sibling or the jar is missing, the gate cannot run — see Step 2 for how that is
handled.

## Bundled scripts

This skill ships scripts under `scripts/`. Invoke them by the **absolute path**
under the skill's base directory (the "skill is now active" message in Cline/Vibes; "Base directory for this skill" in Claude Code) — do not construct relative
`../scripts/...` paths (the working directory shifts between turns).

| Script | Purpose | Output |
| --- | --- | --- |
| `scripts/switch_to_versionless.mjs [projectDir] [--stage] [--dry-run]` | The whole switch (**always** gated on the validator — no override): reads the pom + Mule XML and writes the `project-manifest.json` + versionless `pom.xml` (comments out connector deps, sets versionless packaging + mule-maven-plugin version). By default it edits the source tree in place. `--stage` writes into a copy under `target/versionless-staging/` instead, leaving source untouched. `--dry-run` plans only, writes nothing. | JSON result on stdout, saved as `target/<projectDir>-versionless-switch-report.json` only when `result` is `switched` (and, then, the rewritten pom + manifest — in source, or under `target/versionless-staging/` with `--stage`) |

To build the app into a jar, this skill calls the sibling **build-run-versionless-app**
skill's `scripts/build.sh <dir>`. `build.sh` takes only a directory (it has no `--stage` option):
pass the project root for an in-place switch, or the staging dir (`outputDir`, i.e.
`<projectDir>/target/versionless-staging`) when the switch was run with `--stage`.

## Workflow

### Rules that always apply

0. **Artifact packaging is the discriminator — a rigid rule.** The `<classifier>`
   (always `mule-plugin`) only decides candidacy; what a dependency actually *is* comes
   from its own artifact `<packaging>`, read from its `.pom` in the local Maven repo:
   `mule-extension` = connector (migrated); `mule-application` / `mule-domain` = a Mule
   app/domain packaged as a plugin, which is **never** a connector — never written to
   `project-manifest.json` and never commented out of the pom. When the dependency pom is
   not in the local repo the packaging is unknown and the script falls back to the XML
   used-in-code heuristic; a candidate it still cannot confirm is **left in place** and
   reported under `needsReview.unknownPackaging[]`, never commented out. (A `mule-domain` *classifier* on a
   block is also a belt-and-braces guard: such a block is never commented out even on a GA
   collision with a migrated connector.)
1. **The manifest artifactId is the pom's, never invented.** Each connector's manifest
   `artifactId` is copied verbatim from its pom `<dependency>` — never hand-write a
   different value. The XML prefix is derived purely to decide whether a *confirmed*
   connector is used; a confirmed connector whose prefix is not found lands in
   `needsReview.unusedConnectors[]` and is **dropped** from the manifest. If such a connector really
   is used (its real XML prefix differs from what the artifactId implied), that is a false
   drop — reconcile it against the app's XML before accepting the result, rather than
   assuming the drop was correct.
2. **Merge, never lose entries.** A pre-existing `project-manifest.json` is read and
   its connectors are retained; this run only appends connectors that are still
   uncommented in the pom. If a same-named file exists but isn't a valid manifest, the
   script refuses to overwrite it and exits — don't force past that; fix the file.
3. **Default edits source in place; `--stage` writes only the staged tree.** Without
   `--stage`, the source `pom.xml` and `project-manifest.json` are rewritten directly.
   With `--stage`, all edits land under `target/versionless-staging/` and source is left
   untouched. Either way, connectors inherited from a parent POM are written to the
   manifest but their dependency is left declared in the parent (the script warns); and
   under `--stage`, a parent POM outside the project root is not copied into the staged
   tree, so a staged build may not resolve it — the script warns when that happens.
4. **Confirm before writing** (see the gate in Step 4).
5. **Always validate before switching.** The switch **always** runs the switch validator
   first (Step 2, which gates on all seven axes) and never switches while it reports
   blockers. Switching a non-switchable app produces a versionless project that fails to
   build or deploys broken. **There is no override** — the only way past a blocker is to
   fix it in the app and re-run; the switch is never performed without the validator
   running first.

### Step 1: Confirm the project root

Determine the Mule project root — the directory containing `pom.xml`. If the user
did not name one, use the current working directory. Confirm `pom.xml` exists; if
not, tell the user this is not a Mule application root and stop.

### Step 2: Gate on switchability (run the validator)

Before planning any change, run the read-only switch validator from the sibling
`validate-versionless-switch` skill. It is the same seven-axis check the Anypoint
Code Builder "Upgrade to Versionless" wizard runs, and it never edits the app. The
validator reports and gates on the **full** seven-axis set by default (see the scope
note below for why):

```bash
<validate-skill-dir>/scripts/validate.sh <projectDir>
```

`<validate-skill-dir>` is the sibling skill folder (…/mule-versionless/`validate-versionless-switch`).
Branch on the **exit code** — do not parse the text:

| Exit | Meaning | Action |
| --- | --- | --- |
| `0` | SWITCHABLE — no blockers | Proceed to Step 3. |
| `3` | NOT SWITCHABLE — one or more blockers | **STOP.** Follow the validate skill's reporting rule: tell the user the blocker count and the report path, without pasting the findings, and offer to list them. When the user asks (or to help fix the app), read the blockers from the report (`category` / `symbol` / `ruleId` / `fileUri:startLine:startColumn`). Do **not** write the manifest or touch the pom. |
| `1` | FAIL-CLOSED — validator could not run (malformed app XML, bad capability data, no JDK 17+, the jar could not be downloaded) | **STOP.** Report that switchability could not be verified; do not switch. |
| `2` | usage error (bad project dir) | Fix the path and re-run. |

**Why gate on all seven axes, not the wizard's three.** The ACB wizard gates on
`dataweave` + `flow` + `connector` only, treating `config`/`security`/`state`/`project`
as *advisory* — because online it has platform fallbacks (RDS, the mesh/gateway that
terminates TLS and runs policies). **This skill switches offline**, with no such
fallback, so those four axes are genuine deploy/runtime failures here, not advisory —
empirically confirmed by driving each construct through the real versionless runtime
builder:

- An unsupported construct **inside a flow** fails the versionless build outright
  (`BuildError::UnexpectedChild` — *"expected Source|Processor|ErrorHandler"*).
- An unsupported **top-level** config (`<tls:context>`, `<secure-properties:config>`,
  `<os:object-store>`) is **silently dropped** by the builder — the capability just
  disappears, so mutual TLS / secret decryption / object-store writes stop happening
  with no error.
- A `${secure::…}` reference has no decryption subsystem; resolution fails with
  `PropertyError::Missing` (*"property '…' was not found"*).

The validator reports all seven axes by default, so a plain run blocks an app that
would compile-fail or deploy broken. This is deliberately **stricter than the ACB
wizard**.

**`.properties` config files do not block.** The versionless runtime loads both `.yaml`
and `.properties` (full Java-properties parity, mule-versionless PR #124), so a
`<configuration-properties file="x.properties">` is fully supported and the config axis
treats it exactly like a `.yaml` file. (An earlier bundle raised a stale
`config.properties.unsupported` BLOCK here on the false premise the runtime "loads YAML
only"; that rule was removed upstream and is gone from the current validator.) Every
extended-axis BLOCK the gate now reports is real — do not wave any through; the only path
past one is to fix the app and re-run (there is no override).

Two reports, both under `<projectDir>/target/` (git-ignored, excluded from the staged copy):

- **Validation report** — `<app>-versionless-validation-report.json`, written by the validator jar. It holds the
  connectors, components, feature flags, verdicts and every finding.
- **Switch report** — `<app>-versionless-switch-report.json`, written by the switch script only when it actually switched (not for `--dry-run`, blocked, failed, error or already-versionless runs),
  with a `generatedAt` timestamp. Its `validation` section is short — `summary` (e.g. "Validation passed: 0 blocker(s), app is
  switchable."), `status`, `verdict`, `blockerCount`, `validatedAt` and `validatorReport` (the path to the validation
  report). When the gate blocks, read the blocker detail from the validation report.

**If the validator sibling, a JDK 17+ or the validator jar is absent**, the gate cannot
run. State that plainly and stop — the switch is **never** performed without the validator
running first, and there is **no override**. Fix the environment (install the sibling
`validate-versionless-switch` skill / the full `mule-development` plugin, a JDK 17+, or
restore network access to the public Nexus for the validator jar) and re-run.

### Step 3: Plan the switch (dry run)

**First decide the mode.** By default the switch edits the source tree in place. Add
`--stage` only when the user wants a non-destructive switch — to keep the source tree
clean, preview the result, or keep an easy way back. If in doubt, confirm with the user.
Pass the same flag to the dry run so the plan reflects the mode you will use.

Run the script in dry-run mode to see exactly what will change, writing nothing:

```bash
node <skill-dir>/scripts/switch_to_versionless.mjs <projectDir> [--stage] --dry-run
```

Read the JSON result the script prints on stdout (the same content is saved as the switch report, whose path is `switchReport`, only when the result is `switched`):

- **`result`** — the headline outcome: `switched`, `already-versionless`, `validated` (`--dry-run`: validator passed, nothing written), `not-switchable` (validator blockers), `validator-failed`, or `error`.
- **`mode`** — `in-place`, `staged` (`--stage`) or `dry-run`. **`projectDir`** — the project the switch ran on. **`outputDir`** — where `pom.xml` and `project-manifest.json` are written (the project root, or `<projectDir>/target/versionless-staging` with `--stage`). 
- **`generatedAt`** — timestamp of this report.
- **`validation`** — a short gate summary: `summary` (one line, e.g. "Validation passed"), `status`, `verdict`, `blockerCount`, `validatedAt` (the validator run's timestamp) and `validatorReport` (path of the validation report, which holds the connectors, components, flags and findings).
- **`manifest.connectors[]`** — artifactIds in the final `project-manifest.json`; **`manifest.added[]`** — the ones moved in on this run, as `artifactId@version` (the manifest itself drops versions) (empty means the source declares no new connectors).

Sections below appear **only when they have entries**:

- **`manifestExclusion[]`** — runtime-provided modules (e.g. `mule-apikit-module`, `mule-validation-module`, `json-logger`) removed from the pom but intentionally **not** written to the manifest; the runtime supplies them.
- **`needsReview`** — dependencies to check by hand: **`unusedConnectors[]`** (real connectors whose namespace is not used in `src/main/mule`; dropped from the manifest, child-pom ones commented out), **`appsAndDomains[]`** (a Mule app/domain packaged as a `mule-plugin`; not a connector, left in the pom) and **`unknownPackaging[]`** (pom not in the local Maven repo and namespace unused; left in place — run `mvn dependency:resolve` and re-run).
- **`skipped[]`** — test-scoped mule-plugins (MUnit tooling) left alone; check it when a connector you expected is missing. **`xmlPrefixes[]`** (with `needsReview.unusedConnectors[]`) — the namespace prefixes the app really uses, to reconcile false "unused" drops. **`runtimeProvidedSource`** — the `runtime-provided.json` that decided `manifestExclusion[]`.
- **`pomChanges[]`** — dependency blocks commented out, plus the packaging and mule-maven-plugin version edits.
- **`warnings[]`** — unresolved versions, parent-declared connectors, unused deps, a parent pom outside the project root (under `--stage`), or a packaging/plugin edit that must be done manually (e.g. the plugin version lives in a parent pom).

Review **`needsReview.unusedConnectors[]`**: each entry is a *confirmed* connector (packaging
`mule-extension`) whose namespace was not found in `src/main/mule` — either genuinely
unused, or used under an XML prefix that differs from the one derived from its artifactId
(a false "unused" reading). It has been dropped from the manifest and (child pom) commented
out. Cross-check against the namespaces used in `src/main/mule`; if a listed entry IS used, add it to the manifest
manually (as `{ groupId: "org.mule.versionless.connectors", artifactId: "<its-pom-artifactId>" }`)
and restore its dependency. Also review **`needsReview.unknownPackaging[]`** (packaging unknown — resolve
dependencies and re-run) and confirm **`needsReview.appsAndDomains[]`** entries really are
app/domain-as-plugin deps, which correctly stay as ordinary pom dependencies.

### Step 4: Get confirmation, then switch

**[GATE] Show the user the plan from Step 3 — the connectors to migrate, the manifest
that will be written, the pom dependencies that will be commented out, the
packaging / plugin-version edits (`pomChanges[]`), and whether it writes to the
source tree or stages (`mode` / `outputDir`) — and WAIT for explicit approval before
writing anything.** This gate matters most in the default (in-place) mode, where the
source `pom.xml` is rewritten; under `--stage` it mainly guards against a surprise staged
build, since source is never touched.

On approval, run the script for real with the mode you chose in Step 3:

```bash
node <skill-dir>/scripts/switch_to_versionless.mjs <projectDir> [--stage]
```

This writes `project-manifest.json` and the versionless `pom.xml` (comments out the
newly-migrated connector `<dependency>` blocks, flips `<packaging>` to
`mule-application-versionless`, and bumps the `mule-maven-plugin` version). Without
`--stage` these edits land in the source tree; with `--stage` the project is copied into
`target/versionless-staging/` and the edits land in that staged copy, leaving source
untouched.

### Step 5: Verify, then build if asked

Confirm the result against the tree the switch wrote. In the default mode that is the
**source** tree; under `--stage` it is the staged tree at `outputDir`. Below,
`<outDir>` means the source root by default, or `outputDir` with `--stage`:

- Read `<outDir>/project-manifest.json` and check it matches the planned connectors.
- Read `<outDir>/pom.xml` and confirm: each migrated connector block is wrapped in
  `<!-- [versionless] moved to project-manifest.json ... -->`, `<packaging>` is
  `mule-application-versionless`, and the `mule-maven-plugin` version is
  `4.11.0-SNAPSHOT`.
- Under `--stage`, also confirm the **source** `pom.xml` is unchanged and no
  `project-manifest.json` was written to the source root.
- Re-run the script; the `pom.xml` and `project-manifest.json` come out byte-identical
  (the switch is idempotent; under `--stage` the staged copy is rebuilt from pristine source).

**Then handle the build:**

- **If the prompt asked to build** (e.g. "switch **and build** a versionless jar"), build
  the app now by invoking the sibling **build-run-versionless-app** skill. Point its
  `scripts/build.sh` at `<outDir>` — the project root, or the staging dir if you switched with
  `--stage`:

  ```bash
  <build-skill-dir>/scripts/build.sh <outDir>
  ```

  **Windows:** that build skill does not support Windows (no `windows-amd64` build tools are
  published). Do not attempt it there; tell the user the switch succeeded and that the jar must be
  built on macOS/Linux or in WSL. The same applies when its prerequisites are missing (the
  `mule-maven-plugin` 4.11.0 release, network access to public Nexus and Anypoint Exchange).

  The jar lands at `<outDir>/target/*-mule-application-versionless.jar`. Per **skill
  build-run-versionless-app** (Rule 4), deploy it **in-tree** from that `target/`
  by absolute path: at deploy time the runtime resolves the app's connectors from the
  on-disk `project-manifest.json` it finds by walking up from the jar to an ancestor
  `pom.xml`, so a jar copied to a directory with no ancestor `pom.xml` can silently fail
  to load its connectors. See that skill for setup (`scripts/setup.sh`) and deploy/run.

- **If the prompt did not ask to build**, offer it: tell the user the app is ready
  and ask whether to build the versionless jar. Only build on a yes.

Report concisely: where the switch wrote (source, or the staging dir), how many connectors
were moved, which were skipped and why, any connector whose version could not be resolved
(written as `version: null`), any parent-declared connectors left in place, and — if you
built — the jar path. State plainly if anything needs manual follow-up.

Both reports live under `<projectDir>/target/` (git-ignored, excluded from the staged copy), so there is
nothing to clean up: the validator jar's `<app>-versionless-validation-report.json`, and, after a real
switch, `<app>-versionless-switch-report.json`. The gate always runs against the source `projectDir`, so they sit under the
source `target/` even with `--stage`. A later `mvn clean` (which `build.sh` runs) deletes both.

## Best Practices

- **Keep a way back.** ✅ In the default in-place mode, commit or stash before switching
  so the source rewrite is easy to revert. ✅ Or use `--stage` for a non-destructive
  switch: it only writes under `target/versionless-staging/`, so no commit is needed — to
  discard it, just delete that dir (keep `target/` in `.gitignore`, usually already there).
  ❌ Don't hand-edit the pom to "make it versionless" — let the script flip packaging and
  the plugin version so both stay consistent.
- **Resolve dependencies first for authoritative classification.** The connector/non-connector
  call is made from each dependency's own `.pom` in the local Maven repo. ✅ Run the app's
  build or `mvn dependency:resolve` before switching so every `mule-plugin` dep's pom is
  present — then nothing lands in `needsReview.unknownPackaging[]`. ❌ Don't trust a run with a large
  `needsReview.unknownPackaging[]`; those deps fell back to the XML heuristic and were left in place.
- **Reconcile false drops.** ✅ When a connector in `needsReview.unusedConnectors[]` IS actually used
  (its real XML prefix differs from the one derived from its artifactId, e.g.
  `mule-objectstore-connector` → `os`), add `{ groupId:
  "org.mule.versionless.connectors", artifactId: "<its-pom-artifactId>" }` to the manifest
  and restore its (commented-out) dependency. ❌ Don't accept a drop without checking
  the namespaces used in `src/main/mule`. ✅ Leave `needsReview.appsAndDomains[]` entries as ordinary pom dependencies —
  they are correctly not manifest entries.
- **Empty is valid.** ✅ A core-only app correctly produces an empty `connectors`
  array — it is still versionless. Don't treat that as an error.

## Troubleshooting

**"No pom.xml found ... not a Mule project root":** you ran the script against the
wrong directory. Pass the folder that contains `pom.xml`.

**A connector has `version: null` in the manifest:** its version lives in a parent
POM or BOM not readable on disk. This is fine for versionless resolution (the version is
dropped anyway — only the groupId/artifactId are recorded), but make the parent available
and re-run if you want the version resolved.

**A connector is missing from the manifest:** first confirm it is declared with
`<classifier>mule-plugin</classifier>` and is not `<scope>test</scope>` (test-scoped
plugins are intentionally skipped). Check `manifestExclusion[]` — runtime-provided
modules such as `mule-apikit-module`, `mule-validation-module` or `json-logger` are commented out of the pom but intentionally kept
out of the manifest (the runtime supplies them), so this is expected. Check
`needsReview.appsAndDomains[]` — if it is a Mule app/domain packaged as a `mule-plugin`
(`<packaging>mule-application</packaging>`/`mule-domain`, consumed via `<import>`/`<flow-ref>`),
it is correctly absent from the manifest. Check `needsReview.unknownPackaging[]` — its `.pom` was not in the
local Maven repo, so it fell back to the XML heuristic and was left in place; run
`mvn dependency:resolve` and re-run. Otherwise check `needsReview.unusedConnectors[]` — it is a
confirmed connector whose namespace was not found in `src/main/mule`, so it was dropped
(and, if in the child pom, commented out). If it really is used, its XML prefix differs
from the one derived from its artifactId; add it to the manifest manually
(`{ "groupId": "org.mule.versionless.connectors", "artifactId": "<its-pom-artifactId>" }`)
and restore the dependency. For a genuine app/domain-as-plugin, leave it as an
ordinary pom dependency.

**A dependency was not commented out:** it is declared in a parent POM (the script only
edits the child pom), it is an `needsReview.appsAndDomains[]` or `needsReview.unknownPackaging[]` entry
(deliberately left in place), or the block contained a nested comment — check `warnings[]`.
Comment it out manually only once you have confirmed it is a used connector (not a Mule
app/domain-as-plugin dependency).

**Packaging or plugin version was not changed (a warning says so):** the child pom has
no `<packaging>` element, its packaging is something other than `mule-application`, or
the `mule-maven-plugin` version is carried by a property defined in a **parent** pom
(the script only edits the child). Apply the change by hand where it lives:
`<packaging>mule-application-versionless</packaging>` and `mule-maven-plugin`
`4.11.0-SNAPSHOT`.

**Build fails `Unknown packaging: mule-application-versionless`:** the pom now declares
versionless packaging but the resolved `mule-maven-plugin` is a pre-versionless version
(e.g. `4.10.0`) — the version bump landed in a parent pom the script didn't edit, or was
skipped. Set the plugin to `4.11.0-SNAPSHOT` and rebuild.

**"refusing to overwrite" and the script exits:** a file named `project-manifest.json`
exists but isn't a valid manifest (bad JSON, or no `connectors` array). The script will
not clobber it. Inspect and fix or remove the file, then re-run.

**Later, deploy fails `app requires connectors not installed on this host: <name>`:**
this script writes each connector's `artifactId` as its **Maven artifactId** taken from
the pom dependency (e.g. `mule-http-connector`). The versionless runtime resolves each
manifest connector by its `groupId`/`artifactId`, case-sensitively. If a converted app
fails to deploy with this error even though the connector is present, confirm the
`artifactId` in `project-manifest.json` exactly matches the coordinate the runtime
resolves against. See **skill build-run-versionless-app** (Rule 5) for the runtime-side
detail.

## Related Skills

- **skill validate-versionless-switch**: the read-only switchability pre-check this skill
  runs as its Step 2 gate. Invoke it directly to check an app *without* switching it.
- **skill upgrade-mule-app**: upgrade connector/runtime versions and Java compatibility for a Mule app — use it for version bumps, not for the versionless switch.
- **skill build-mule-integration**: scaffold a new Mule integration from scratch.
- **skill secure-mule-app**: encrypt sensitive properties in a Mule app.
