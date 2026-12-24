---
name: validate-versionless-switch
description: >
  Check whether a classic (versioned) Mule 4 application can switch to a
  versionless app. Runs the versionless switch validator offline on src/main/mule,
  pom.xml and mule-artifact.json (or on a packaged *-mule-application.jar), writes a JSON report, and gives a switchable
  verdict. TRIGGER when: the user asks to "check/validate if a Mule app can go
  versionless", "will this app switch to versionless", "run the versionless switch
  validator / compatibility check", "what blocks my app from being versionless", or
  "pre-check before switching to versionless". DO NOT TRIGGER when: the user wants
  to do the switch and write project-manifest.json (skill
  switch-classic-mule-to-versionless), build or run a versionless app (skill
  build-run-versionless-app), or upgrade connector or runtime versions (skill
  upgrade-mule-app).
license: Apache-2.0
compatibility: >
  Requires a JDK 17+ (no Node.js needed; found through JAVA_HOME, a standard install root, or PATH) and
  a Mule 4 project root (a dir with pom.xml and src/main/mule) or a packaged
  *-mule-application.jar. One portable jar; no
  per-OS binaries. The jar is the org.mule.tools.versionless:versionless-validator
  release on the public MuleSoft Nexus (network access on first use; no credentials, no VPN).
  Works on macOS, Linux and Windows (Windows: needs Git Bash (Git for Windows) — WSL's bash cannot open `C:\` paths, and
  `bash.exe` in System32 is WSL's, so run from a Git Bash shell; install a JDK 17+ and set JAVA_HOME or put java on PATH).
allowed-tools: Bash Read
metadata:
  author: mule-versionless
  version: "0.1.0"
---

# Validate a Mule App's Versionless Switch

This skill runs the versionless switch validator on a classic Mule 4 app. It tells
whether the app can switch to versionless, and if not, what blocks it. It is a
**read-only pre-check**: it reads the app and runs the validator jar. The jar writes one
JSON report file; this skill adds no report logic of its own. It does not
change the app.

The validator jar holds its capability data: the versionless runtime's supported
elements, its connector extension models, the DataWeave capabilities and the
runtime flag registry. All of it comes from the mule-versionless commit that built
the jar. The validator needs no network and no IDE. `validate.sh` uses the network
only to get the latest released jar.

## When to use this skill

- "Check / validate whether this Mule app can switch to versionless"
- "Run the versionless switch validator (or compatibility check) on my app"
- "What blocks my app from being versionless?"
- "Pre-check before I switch to versionless"

**Do not use this skill** to do the switch (skill
switch-classic-mule-to-versionless; it runs this validator first), to build or run
a versionless app (skill build-run-versionless-app), or to upgrade versions (skill
upgrade-mule-app).

## What the validator checks

| Category | Can BLOCK | Examples |
| --- | --- | --- |
| `dataweave` | yes | readers, writers and modules the versionless DataWeave engine does not support; `java!` imports |
| `flow` | yes | core and connector elements the versionless runtime does not run (for example `until-successful`; `scatter-gather` is supported); connector elements that do not match the bundled XSD (`flow.xsd.invalid`) |
| `connector` | yes | a Mule namespace with no versionless connector (one finding per namespace); a global element the connector does not have; OAuth grants; `<os:*>` is INFO |
| `config` | yes | `${secure::…}`, `<secure-properties:config>` (BLOCK); prefix dispatchers, dynamic property file names (INFO) |
| `project` | yes | multi-module pom, in-tree parent pom, `mule-domain` / `mule-policy` packaging, top-level `<import>` |
| `security` | yes | `<tls:context>` with key or trust stores, `<api-gateway:autodiscovery>`, `http-policy:*` |
| `state` | yes | `<redelivery-policy>`, `<idempotent-message-validator>` |
| `devx` | no (INFO) | MUnit tests, custom `log4j2.xml`, tracking, notifications, OpenTelemetry, explicit streaming |

Each finding is **BLOCK** or **INFO**. A BLOCK stops the switch. An INFO is a
behavior difference; the app still runs.

The report also lists **flipped runtime flags**: flags whose value on the classic
runtime (from `minMuleVersion` in mule-artifact.json and from `-D` overrides) is
different on versionless. Flipped flags do not block.

`currentAppSetup` in the report shows what the app uses today: `minMuleVersion` and
`javaSpecificationVersions` from mule-artifact.json, the connectors in pom.xml (the
`mule-plugin` dependencies), and a count of each element in the Mule configs.

### Profiles

| Profile | Categories that gate | Use |
| --- | --- | --- |
| `strict` (default) | all | offline switch |
| `acb` | `dataweave`, `flow`, `connector` | the same gate as the ACB "Upgrade to Versionless" wizard |

The report holds the verdict of both profiles in `verdicts`. `blockerCount` and the
exit code follow the selected profile.

## Bundled files

| Path | What |
| --- | --- |
| `scripts/validate.sh` | finds a JDK 17+, gets the validator jar and runs it |

The jar is not in the skill folder. The validator is its own artifact,
`org.mule.tools.versionless:versionless-validator`, released from mule-versionless
(`release/<x.y.z>` branches) to the public MuleSoft Nexus releases repository
(`repository.mulesoft.org`). It is not part of `mule-maven-plugin`, and its version is
independent of the plugin's. On each run, `validate.sh` reads the newest release from the
repository metadata (or uses `VERSIONLESS_VALIDATOR_VERSION`), downloads that jar once,
checks it against its `.sha1`, and keeps it in `~/.cache/mule-versionless/` (or
`$XDG_CACHE_HOME/mule-versionless/`). Releases do not change, so a cached version is not
downloaded again. When public Nexus is not reachable, it uses the newest cached release (highest version) and
prints a warning. A newer release published later is downloaded automatically on the next
run; older cached jars are kept and can be deleted by hand. It needs only `curl`, not Maven.

Environment overrides:

| Variable | Effect |
| --- | --- |
| `VERSIONLESS_VALIDATOR_VERSION` | pin a released version (default: newest release) |
| `VERSIONLESS_VALIDATOR_REPO` | releases repository base URL (default: public MuleSoft releases) |
| `VERSIONLESS_VALIDATOR_JAR` | run this local jar and skip Nexus |

## Workflow

Use the **absolute path** of `scripts/validate.sh` under the skill's base directory (the "skill is now active" message in Cline/Vibes; "Base directory for this skill" in Claude Code). Do not make relative `../scripts/...` paths; the working directory can
change between turns.

### Step 1: Find the project root or the app jar

Use the dir the user names, else the current working dir. It must hold `pom.xml`
and `src/main/mule`:

```bash
ls <project-dir>/pom.xml <project-dir>/src/main/mule
```

When the user names a deployed or built app (`*-mule-application.jar`, for example
in `target/`), give the jar path instead of `<project-dir>`. The validator then reads
the Mule files the jar lists in `META-INF/mule-artifact/mule-artifact.json`.

If the pom has `<packaging>mule-application-versionless</packaging>`, the app is
already versionless. `validate.sh` detects this itself for a project dir: it prints
`ALREADY VERSIONLESS`, writes no report and exits 0. Tell the user and stop.

### Step 2: Run the validator

```bash
<skill-dir>/scripts/validate.sh <project-dir|app.jar>
```

Options (all pass through to the jar):

| Option | Effect |
| --- | --- |
| `--out <file>` | report path; default `<project-dir>/target/<dir-name>-versionless-validation-report.json` (under `target/` so the check leaves no untracked file in the source tree), or `<jar-dir>/<jar-name>-versionless-validation-report.json` for a jar |
| `--profile strict\|acb` | gate profile; default `strict` |
| `--include-info` | also write INFO findings to the report; the gate does not change |
| `--app-id <id>` | put an app id in the report, for pipelines that collect many reports |
| `-D<key>=<value>` | a classic runtime `-D` override, for the flag check |
| `--capabilities <dir\|zip>` | use other capability data than the embedded data |

Use the **exit code** to decide, not the text:

| Exit | Meaning |
| --- | --- |
| `0` | SWITCHABLE: no blockers (also: the project is already versionless, nothing to validate) |
| `3` | NOT SWITCHABLE: one or more blockers |
| `1` | FAIL-CLOSED: the app could not be validated (malformed XML, bad capability data, no JDK) |
| `2` | usage error (bad arguments, no `src/main/mule`, or a jar with no `mule-artifact.json`) |

### Step 3: Report to the user

Give **three things only**, in prose: the verdict, the blocker count and the report
path.

> **Not switchable — 8 blockers.** Full report: `<path>/<app>-versionless-validation-report.json`

> **Switchable — 0 blockers.** Full report: `<path>/<app>-versionless-validation-report.json`

**Do not show the findings in chat.** No tables, no lists of findings, no
remediation section. The findings are in the JSON report. Show finding details only
when the user asks for them (for example "show me the blockers"). Each finding has
`category`, `ruleId`, `symbol`, `severity`, `message`, `fileUri` (relative to the
project root, or to the jar root) and `startLine` / `startColumn`.

If the exit code is 1, say that the app could not be validated and give
`failureReason` from the report. Do not say that the app is switchable.

When the user is ready to switch, hand off to skill
switch-classic-mule-to-versionless.

## Troubleshooting

**`could not read ...maven-metadata.xml and no cached validator jar exists`:** public Nexus is
not reachable and nothing is cached. Check network or proxy access to
`repository.mulesoft.org`, or set `VERSIONLESS_VALIDATOR_JAR` to a local jar.

**`could not download ...` with `VERSIONLESS_VALIDATOR_VERSION` set:** that version is not
released. Unset it to take the newest release, or pick a released version.

**`does not match its .sha1`:** the download is damaged. Delete the jar from the cache and run again.

**Windows: `bad interpreter` or `$'\r': command not found`:** the script was checked out with CRLF
line endings. Run `git config core.autocrlf input`, then re-checkout the skill (the repo's
`.gitattributes` forces LF for `*.sh`). Use Git Bash only: run the scripts from a Git Bash shell. WSL bash (often `C:\Windows\System32\bash.exe`, found first on PATH from PowerShell) cannot open `C:\` paths and looks for the JDK under `/mnt/c`, so the scripts fail there.

**Exit 2, `no src/main/mule`:** the path is not the project root. Give the dir that
holds `pom.xml`, not a file or `src/main/mule`.

**Exit 2, `no META-INF/mule-artifact/mule-artifact.json`:** the jar is not a packaged
Mule app. Give the `*-mule-application.jar` (or the `*-mule-application-light-package.jar`), not a library jar.

**Exit 2, `is a plugin`:** the jar is a connector or XML SDK plugin. Give the app that uses it.

**`no JDK 17+ found`:** set `JAVA_HOME` to a JDK 17+ install, or install one
(`brew install openjdk@17`; a temurin or openjdk 17 package on Linux;
`winget install EclipseAdoptium.Temurin.17.JDK` on Windows, then reopen the shell). On some
machines the PATH `java` is a wrapper stub; `JAVA_HOME` has priority.

**`ARTIFACT_MALFORMED`:** `mule-artifact.json` is not valid JSON, or the jar's
`mule-artifact.json` has no `configs` list, an empty one, or an entry that is not a file name. Rebuild the jar with the Mule Maven plugin.

**`XML_MALFORMED`:** a file under `src/main/mule` (or `pom.xml`) is not well-formed
XML. `failureReason` gives the file and the position.

**`IO_ERROR`:** a file can not be read, for example a jar with no read permission.

**`CAPABILITIES_UNAVAILABLE`:** the capability data is missing or its sha256 does
not match `bundle.json`. With the embedded data, the jar is damaged: delete it from the cache and run again.
With `--capabilities`, check the dir or zip.
