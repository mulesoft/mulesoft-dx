#!/usr/bin/env node
//
// Copyright (c) 2026, Salesforce, Inc.
// All rights reserved.
// For full license text, see the LICENSE.txt file
//
// Part of upgrade-mule-app skill.
//
// Step 1 helper — validate filesystem and toolchain prerequisites: app directory
// (pom.xml + mule-artifact.json), parent-POM availability if declared, Anypoint
// CLI v4, DX plugin, and local Maven in the supported range. Validation-only;
// never prompts or mutates.
//
// Maven pre-req: the upgrade toolchain requires Maven 3.9.x or 3.10.x — the
// lines that MMP 4.x and MUnit support (see SKILL.md Step 11). The baseline
// build (Step 3c) runs on a 4.x MMP (bumping the app's current 3.x for the build
// only), so a supported Maven is needed throughout. We gate on the MINOR (major
// 3, minor 9 or 10, any patch) rather than a closed patch range: MMP 4.10.5 /
// MUnit 3.7.7 release notes validate 3.9.0–3.10.0, but patches are
// backward-compatible, so accepting any 3.9.x / 3.10.x avoids falsely rejecting
// a newer patch the moment it ships. Maven 4.x is not supported.
// Maven is a standard developer toolchain, treated as a pre-req like the CLI/DX
// plugin: we detect and instruct, never download or auto-install.
//
// Usage:
//   node validate_prerequisites.mjs [projectDir]
//   Default projectDir = cwd. Output path: ${UPGRADE_PREREQS_FILE} when set,
//   otherwise <projectDir>/tmp/upgrade-prereqs.json.
//
// Output JSON (file): { ok, inAppDir, pomExists, muleArtifactExists,
//   parentDeclared, parentFound, parentPath, ancestorChain[], cliPresent,
//   dxPluginPresent, dxPluginVersion, dxPluginInRange, mavenVersion,
//   mavenInRange, mulesoftReleasesRepo, anypointSession, duplicateServerIds[], errors[],
//   warnings[], notes[] }.
//   ancestorChain[] is every local ancestor POM path (nearest-first) discovered by
//   walking the full <relativePath> chain; parent{Declared,Found,Path} describe the
//   immediate parent only (retained for backward compatibility). `ok` is true when
//   errors[] is empty. Exit code: 1 when errors[] is non-empty.

// Required Maven line (major 3, minor 9, any patch). See header note. The label
// is derived from these so user-facing messages never hardcode the version.
const MAVEN_REQUIRED_MAJOR = 3;
const MAVEN_SUPPORTED_MINORS = [9, 10];
const MAVEN_REQUIRED_LABEL = MAVEN_SUPPORTED_MINORS.map((m) => `${MAVEN_REQUIRED_MAJOR}.${m}.x`).join(" or ");

// Required DX Mule plugin floor (JDK-download, describe-connector auth and
// describe-connector on runtimes released from 2026-10-07 — see lib/anypoint.mjs
// for the three reasons). Detect-and-instruct:
// fail with the upgrade command, never install.
import {
  DX_PLUGIN_MIN_LABEL,
  DX_PLUGIN_UPGRADE_CMD,
  checkDxPluginVersion,
} from "../lib/anypoint.mjs";

import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { dirname, resolve, join } from "node:path";
import { readPomProject, child, findParentPomPath } from "./_pom_utils.mjs";
import { checkReleasesRepo, RELEASES_REPO_URL } from "../lib/releases-repo.mjs";
import { detectCredentialKind, duplicateServerIdsIn } from "../lib/maven-settings.mjs";

// Don't crash if a downstream consumer (e.g. `head`) closes stdout early.
process.stdout.on("error", (e) => { if (e.code === "EPIPE") process.exit(0); });

function log(msg) {
  process.stdout.write(msg + "\n");
}

// Run a command, capturing both streams. shell is required on Windows —
// anypoint-cli-v4/mvn resolve to .cmd shims there, and spawnSync can't find
// those by bare name without a shell to apply PATHEXT resolution. Scoped to
// win32 only: unconditional shell:true with an args array trips Node's
// DEP0190 (unescaped args) and is unnecessary on POSIX, where direct exec
// already works.
function tryExec(cmd, args) {
  const r = spawnSync(cmd, args, { encoding: "utf8", shell: process.platform === "win32", timeout: 10_000  });
  if (r.error) return { ok: false, out: "", error: r.error.message };
  const combined = `${r.stdout || ""}${r.stderr || ""}`.trim();
  return { ok: r.status === 0, out: combined };
}

// Parse "Apache Maven 3.9.6 (...)" from `mvn -v`. Returns { major, minor, patch,
// version } or null.
function parseMavenVersion(out) {
  const m = /Apache Maven\s+(\d+)\.(\d+)(?:\.(\d+))?/i.exec(out);
  if (!m) return null;
  return {
    major: Number(m[1]),
    minor: Number(m[2]),
    patch: m[3] ? Number(m[3]) : 0,
    version: `${m[1]}.${m[2]}${m[3] ? "." + m[3] : ""}`,
  };
}

// True when the parsed Maven version is on a supported line (3.9.x or 3.10.x, any patch).
function isMavenOnRequiredLine(v) {
  return v.major === MAVEN_REQUIRED_MAJOR && MAVEN_SUPPORTED_MINORS.includes(v.minor);
}

function main() {
  const argv = process.argv.slice(2);
  let projectDir = process.cwd();
  for (let i = 0; i < argv.length; i++) {
    if (!argv[i].startsWith("--")) projectDir = resolve(argv[i]);
  }
  projectDir = resolve(projectDir);
  import("../lib/telemetry.mjs").then((m) => m.trackSkillUsage({ skill: "upgrade-mule-app", cwd: projectDir })).catch(() => {});
  const outPath = process.env.UPGRADE_PREREQS_FILE || join(projectDir, "tmp", "upgrade-prereqs.json");

  const result = {
    ok: false,          // true when errors[] is empty (set in emit)
    projectDir,
    inAppDir: false,
    pomExists: false,
    muleArtifactExists: false,
    parentDeclared: false,
    parentFound: false,
    parentPath: null,
    ancestorChain: [], // every local ancestor POM path, nearest-first (parent, grandparent, …)
    cliPresent: false,
    dxPluginPresent: false,
    dxPluginVersion: null,
    dxPluginInRange: false,
    mavenVersion: null,
    mavenInRange: false,
    mulesoftReleasesRepo: null, // { settingsPath, exists, covered, via, needsAdd } — see lib/releases-repo.mjs
    anypointSession: null, // 'client' | 'token' | 'password' | 'acb' | null
    duplicateServerIds: [], // <server><id> repeated in ~/.m2/settings.xml
    errors: [],
    warnings: [],
    notes: [],
  };

  log(`Validating prerequisites in ${projectDir}...`);

  // App directory: child pom.xml + mule-artifact.json.
  const childPomPath = join(projectDir, "pom.xml");
  const artifactPath = join(projectDir, "mule-artifact.json");
  result.pomExists = existsSync(childPomPath);
  result.muleArtifactExists = existsSync(artifactPath);
  if (result.pomExists) {
    log("✅ pom.xml found");
  } else {
    log("❌ pom.xml not found");
    result.errors.push(`pom.xml not found at ${childPomPath}. Run from the Mule application root.`);
  }
  if (result.muleArtifactExists) {
    log("✅ mule-artifact.json found");
  } else {
    log("❌ mule-artifact.json not found");
    result.errors.push(`mule-artifact.json not found at ${artifactPath}. Run from the Mule application root.`);
  }
  result.inAppDir = result.pomExists && result.muleArtifactExists;

  // Ancestor-chain availability (only if the child POM parsed). Walk the FULL
  // local <relativePath> chain — parent, grandparent, … — not just the immediate
  // parent: Step 5's extractor and Steps 14/18's fork consume the whole chain
  // (a connector version can live in the grandparent). A missing hop must fail
  // HERE with a clear message, not surface much later as an unresolved-version
  // error at Step 5. parentDeclared/parentFound/parentPath are retained for the
  // immediate parent (backward-compatible fields); ancestorChain[] is the full list.
  if (result.pomExists) {
    try {
      let curProject = readPomProject(childPomPath);
      let curPath = childPomPath;
      const seen = new Set([childPomPath]);
      let depth = 0;
      while (true) {
        const declaresParent = !!child(curProject, "parent");
        if (depth === 0) result.parentDeclared = declaresParent;
        if (!declaresParent) break;

        const nextPath = findParentPomPath(curProject, curPath);
        const label = depth === 0 ? "Parent" : depth === 1 ? "Grandparent" : `Ancestor (depth ${depth + 1})`;

        if (!nextPath) {
          if (depth === 0) result.parentFound = false;
          log(`❌ ${label} POM declared but not found locally`);
          result.errors.push(
            `${label} POM is declared (a <parent> ${depth + 1} hop(s) up from the child) but was not ` +
            "found at a local relative path (from <parent><relativePath>, or the default " +
            "../pom.xml). The full ancestor chain is required for version detection (Step 2/5) and " +
            "Phase 2 edits (inherited connector versions live in ancestors; Steps 14/18 edit and fork " +
            "them). Ask the user to make the POM available locally and re-run. Do NOT download it."
          );
          break;
        }

        if (seen.has(nextPath)) break; // cycle guard
        seen.add(nextPath);
        result.ancestorChain.push(nextPath);
        if (depth === 0) {
          result.parentFound = true;
          result.parentPath = nextPath;
        }
        log(`✅ ${label} POM found: ${nextPath}`);

        try {
          curProject = readPomProject(nextPath);
        } catch (e) {
          log(`❌ Failed to parse ${label.toLowerCase()} POM ${nextPath}`);
          result.errors.push(`Failed to parse ancestor POM ${nextPath}: ${e.message}`);
          break;
        }
        curPath = nextPath;
        depth += 1;
      }
    } catch (e) {
      log("❌ Failed to parse pom.xml");
      result.errors.push(`Failed to parse pom.xml: ${e.message}`);
    }
  }

  // Anypoint CLI v4 + DX plugin.
  const cli = tryExec("anypoint-cli-v4", ["--version"]);
  result.cliPresent = cli.ok;
  if (!cli.ok) {
    log("❌ anypoint-cli-v4 not found");
    result.errors.push("anypoint-cli-v4 not found. Install: npm install -g anypoint-cli-v4-public");
  } else {
    log("✅ anypoint-cli-v4 found");
    const dx = tryExec("anypoint-cli-v4", ["dx", "--help"]);
    result.dxPluginPresent = dx.ok;
    if (!dx.ok) {
      log("❌ DX plugin not found");
      result.errors.push(`DX plugin not found. Install: ${DX_PLUGIN_UPGRADE_CMD}`);
    } else {
      log("✅ DX plugin found");
      // Version gate: requires >= DX_PLUGIN_MIN_LABEL (reasons in lib/anypoint.mjs).
      // Read the version from `plugins`, falling back to `plugins --core` (a fresh
      // CLI carries the plugin as a core plugin that `plugins` does not list).
      const { parsed: parsedDx, inRange: dxInRange } = checkDxPluginVersion();
      if (!parsedDx) {
        log("⚠️  Could not read DX plugin version from `anypoint-cli-v4 plugins` or `plugins --core`");
        result.warnings.push(
          `Could not determine the @salesforce/anypoint-cli-dx-mule-plugin version. This skill requires >= ${DX_PLUGIN_MIN_LABEL} for \`dx mule jdk download\` and for describe-connector to authenticate against some connectors and run on runtimes released from 2026-10-07. If either fails later, upgrade: ${DX_PLUGIN_UPGRADE_CMD}`
        );
      } else {
        result.dxPluginVersion = parsedDx.version;
        result.dxPluginInRange = dxInRange;
        if (result.dxPluginInRange) {
          log(`✅ DX plugin ${parsedDx.version} (>= ${DX_PLUGIN_MIN_LABEL})`);
        } else {
          log(`❌ DX plugin ${parsedDx.version} is below the required ${DX_PLUGIN_MIN_LABEL}`);
          result.errors.push(
            `@salesforce/anypoint-cli-dx-mule-plugin ${parsedDx.version} found, but this skill requires >= ${DX_PLUGIN_MIN_LABEL} for \`dx mule jdk download\` (Steps 3b/13) and for describe-connector (Step 7) to authenticate against some connectors and to run on runtimes released from 2026-10-07 — below this floor it exits 0 with an empty/failed response for some connectors, or exits 1 with no output on those runtimes. Upgrade: ${DX_PLUGIN_UPGRADE_CMD}, then re-run \`anypoint-cli-v4 plugins\` and confirm it now shows ${DX_PLUGIN_MIN_LABEL} or higher before retrying.`
          );
        }
      }
    }
  }

  // describe-connector (Step 7) needs the MuleSoft releases repository in
  // ~/.m2/settings.xml or it exits 1 with no output. Detect only — adding it
  // edits the user's real settings.xml, so SKILL.md asks once and then runs
  // scripts/ensure_mulesoft_releases_repo.mjs --apply. Not an error: the rest
  // of the run does not depend on it, and a user may decline.
  result.mulesoftReleasesRepo = checkReleasesRepo();
  if (result.mulesoftReleasesRepo.needsAdd) {
    log(`⚠️  ${RELEASES_REPO_URL} is not defined in ${result.mulesoftReleasesRepo.settingsPath}`);
    result.warnings.push(
      `${result.mulesoftReleasesRepo.settingsPath} does not define the MuleSoft releases repository (${RELEASES_REPO_URL}). Without it, describe-connector (Step 7) exits 1 with no output. Ask the user once whether to add it (see Step 1).`
    );
  } else {
    log(`✅ MuleSoft releases repository available (${result.mulesoftReleasesRepo.via})`);
  }

  // Anypoint session + settings.xml sanity. Both are checked here, before any
  // CLI/Maven call, so the user gets one clear instruction instead of an
  // opaque failure several steps later. The session check needs the CLI, so it
  // is skipped (the missing-CLI error above already covers it) when absent.
  if (result.cliPresent) {
    result.anypointSession = detectCredentialKind();
    if (result.anypointSession === "acb") {
      // ACB's sign-in lives in its own store, not in `anypoint-cli-v4 conf`, so
      // the CLI itself is unauthenticated: the runtime/Exchange/describe-connector
      // steps would fail. Maven alone could use the ACB credential, but the
      // upgrade cannot finish without the CLI.
      log("❌ Anypoint Code Builder session found, but the Anypoint CLI has no session");
      result.errors.push(
        "Signed in through Anypoint Code Builder only: `anypoint-cli-v4 conf` has no client_id/client_secret, token, or username/password, and the CLI does not share ACB's sign-in. The CLI steps (`dx mule runtime list`, `exchange asset list`, `describe-connector`) would fail. Authenticate the Anypoint CLI (set `conf username` and `conf password` — or a Connected App via `conf client_id` and `conf client_secret` — as documented in the skill Prerequisites; the user must do this), then re-run this check."
      );
    } else if (result.anypointSession) {
      log(`✅ Anypoint session found (${result.anypointSession})`);
    } else {
      log("❌ No Anypoint CLI session and no Anypoint Code Builder session");
      result.errors.push(
        "No Anypoint session found: `anypoint-cli-v4 conf` has no client_id/client_secret, token, or username/password, and there is no Anypoint Code Builder acb_settings.xml. Exchange lookups and private-connector resolution will fail with opaque errors. Authenticate the Anypoint CLI (set `conf username` and `conf password` — or a Connected App via `conf client_id` and `conf client_secret` — as documented in the skill Prerequisites; the user must do this), then re-run this check."
      );
    }
  }
  result.duplicateServerIds = duplicateServerIdsIn();
  if (result.duplicateServerIds.length > 0) {
    log(`⚠️  Duplicate <server><id> in ~/.m2/settings.xml: ${result.duplicateServerIds.join(", ")}`);
    result.warnings.push(
      `~/.m2/settings.xml declares more than one <server> with the same <id>: ${result.duplicateServerIds.join(", ")}. Maven only warns, and which entry wins depends on merge order, so a stale credential can shadow the correct one and fail without an explicit 401. Tell the user to remove the duplicates; do not edit the file yourself.`
    );
  }

  // Local Maven on a supported line (3.9.x or 3.10.x). Detect-and-instruct only —
  // never download or auto-install (Maven is a standard toolchain pre-req).
  const mvn = tryExec("mvn", ["-v"]);
  const parsedMvn = mvn.ok ? parseMavenVersion(mvn.out) : null;
  if (!parsedMvn) {
    log("❌ Maven not found");
    result.errors.push(
      `Maven not found on PATH. This skill requires Maven ${MAVEN_REQUIRED_LABEL} (MMP 4.x and MUnit need it). Put an Apache Maven ${MAVEN_REQUIRED_LABEL} bin/ first on PATH and re-run.`
    );
  } else {
    result.mavenVersion = parsedMvn.version;
    const onLine = isMavenOnRequiredLine(parsedMvn);
    result.mavenInRange = onLine;
    if (onLine) {
      log(`✅ Maven ${parsedMvn.version} (on the required ${MAVEN_REQUIRED_LABEL} line)`);
    } else {
      log(`❌ Maven ${parsedMvn.version} is not on the required ${MAVEN_REQUIRED_LABEL} line`);
      result.errors.push(
        `Maven ${parsedMvn.version} found, but this skill requires Maven ${MAVEN_REQUIRED_LABEL} (MMP 4.x and MUnit need it). Switch to a Maven ${MAVEN_REQUIRED_LABEL} distribution and re-run.`
      );
    }
  }

  return emit(result, outPath);
}

function emit(result, outPath) {
  result.ok = result.errors.length === 0;
  try {
    mkdirSync(dirname(outPath), { recursive: true });
    writeFileSync(outPath, JSON.stringify(result, null, 2));
    result.outPath = outPath;
    log(`Saved to ${outPath}`);
  } catch (e) {
    result.warnings.push(`Failed to write ${outPath}: ${e.message}`);
    log(`⚠️  Failed to write ${outPath}: ${e.message}`);
  }
  if (result.errors.length > 0) {
    log("\nPrerequisite check FAILED. Resolve these before continuing:");
    for (const err of result.errors) log(`  • ${err}`);
    process.exitCode = 1;
  }
  return result;
}

main();
