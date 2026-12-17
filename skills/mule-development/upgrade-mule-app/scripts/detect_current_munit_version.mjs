#!/usr/bin/env node
//
// Copyright (c) 2026, Salesforce, Inc.
// All rights reserved.
// For full license text, see the LICENSE.txt file
//
// Part of upgrade-mule-app skill.
//
// Step 3c helper — detect the app's CURRENT MUnit version so Step 3c can decide whether
// to swap it for the baseline build. Validation-only: never prompts, downloads, or
// mutates the project.
//
// Why: the baseline build must run on Maven 3.9.0–3.9.15 (checked as a pre-req in
// Step 1). MUnit 2.x cannot: `munit-maven-plugin:2.x:test` crashes on Maven 3.9 with
//   NullPointerException: modelCacheFactory cannot be null
//   [ERROR] Failed to execute goal com.mulesoft.munit.tools:munit-maven-plugin:2.3.9:test
//           ... Fail to create application structure: NullPointerException
// (its embedded Aether service was built against Maven 3.8). The fix is NOT to downgrade
// Maven to the EOL 3.8 line — it is to run the baseline's tests on the latest MUnit for
// the baseline build only (Step 3c). This script reports the current MUnit version +
// major so Step 3c knows whether a swap is needed:
//   munitMajor < 3  → 2.x, swap to the latest MUnit for the baseline (see Step 3c)
//   munitMajor >= 3 → already 3.x+, build as-is
//   no MUnit        → nothing to do (needsMunitBump false, munitPresent false)
//   MUnit present, version not resolvable locally (munitPresent true, munitVersion null:
//                     the plugin's version is managed by a remote parent / BOM) → build
//                     as-is; a 2.x crash is then classified as `munit-maven-incompat` and
//                     handled by the packaging-only fallback (Step 3c)
//
// Usage:
//   node detect_current_munit_version.mjs [projectDir]
//   Default projectDir = cwd. Output path: ${CURRENT_MUNIT_FILE} when set,
//   otherwise <projectDir>/tmp/current-munit.json.
//
// Output JSON (file): { projectDir, munitVersion, munitMajor, munitDefinedIn,
//   munitPresent, needsMunitBump, swappable, sites[], errors[], warnings[], notes[] }.
//   `sites[]` has one entry per MUnit <version> declaration (munit-maven-plugin in
//   build/plugins and pluginManagement; munit-runner / munit-tools dependencies):
//   { artifactId, kind, section, pom, definedIn ("child"|"parent"|"ancestor"),
//     versionExpr, versionKind ("literal"|"property"|"composite"), property,
//     propertyPom, version, effective, shadowedBy, swappable, reason }.
//   `effective` marks the declaration Maven uses for that artifact (a version on the plugin /
//   dependency itself beats pluginManagement / dependencyManagement; the nearest pom wins);
//   the others have `shadowedBy`. munitVersion / swappable look at effective sites only.
//   `swappable` — every effective site can be switched by editing the CHILD pom alone (see
//   lib/munit-version.mjs); when false and needsMunitBump is true, Step 3c uses the
//   packaging-only fallback.
//   Exit code: 1 only when a hard error occurs (no pom.xml). Version-not-resolvable is a
//   warning, not a block.

import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve, join } from 'node:path';
import { collectMunitSites } from '../lib/munit-version.mjs';

// Don't crash if a downstream consumer (e.g. `head`) closes stdout early.
process.stdout.on('error', (e) => { if (e.code === 'EPIPE') process.exit(0); });

function log(msg) {
  process.stdout.write(msg + '\n');
}

function main() {
  const argv = process.argv.slice(2);
  let projectDir = process.cwd();
  for (let i = 0; i < argv.length; i++) {
    if (!argv[i].startsWith('--')) projectDir = resolve(argv[i]);
  }
  projectDir = resolve(projectDir);
  const outPath = process.env.CURRENT_MUNIT_FILE || join(projectDir, 'tmp', 'current-munit.json');

  const { chain: _chain, ...found } = collectMunitSites(projectDir);
  const result = { projectDir, ...found };
  return emit(result, outPath);
}

function emit(result, outPath) {
  if (result.errors.length === 0) {
    if (result.munitVersion) {
      const verdict = result.needsMunitBump
        ? '2.x — Step 3c will run the baseline tests on the latest MUnit'
        : '3.x or later — baseline builds as-is';
      log(`✅ Current MUnit ${result.munitVersion} (${verdict}).`);
    } else if (!result.munitPresent) {
      log('✅ No MUnit in the app — nothing to swap for the baseline.');
    } else {
      log('⚠️  MUnit is present, but its version is not resolvable locally — baseline builds as-is; see warnings.');
    }
  }
  for (const w of result.warnings) log(`   • ${w}`);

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
    log('\nMUnit version detection FAILED:');
    for (const err of result.errors) log(`  • ${err}`);
    process.exitCode = 1;
  }
  return result;
}

main();
