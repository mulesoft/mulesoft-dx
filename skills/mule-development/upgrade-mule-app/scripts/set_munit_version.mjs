#!/usr/bin/env node
//
// Copyright (c) 2026, Salesforce, Inc.
// All rights reserved.
// For full license text, see the LICENSE.txt file
//
// Part of upgrade-mule-app skill.
//
// Step 3c helper — deterministically switch every MUnit version site in the app's
// pom.xml to <version>, in place, so the baseline build can run its tests on an MUnit
// that works on Maven 3.9.x (MUnit 2.x cannot; see detect_current_munit_version.mjs).
// A throwaway edit: Step 3c backs up pom.xml first and ALWAYS reverts it after the
// baseline build. The real MUnit bump happens in Phase 2 (apply_runtime_bump.mjs).
//
// A thin wrapper over applyMunitVersion() in lib/munit-swap.mjs — the same writer Step 14
// uses (apply_runtime_bump.mjs) — which rewrites the `<munit.version>` property, the
// munit-maven-plugin and munit-runner / munit-tools literals, and any property those blocks
// reference. It is used instead of a -D flag because a real pom mixes property and literal
// sites, and a -D cannot change a literal.
//
// Which sites count: per artifact, the one Maven actually uses (see lib/munit-version.mjs).
// A literal in an ancestor pom that the app's own declaration shadows does not matter.
//
// Ancestor poms: a `${property}` declared only in a shared parent/grandparent pom is
// overridden by declaring the property in the app pom (Maven nearest-wins), so the
// shared ancestor is never written. An EFFECTIVE LITERAL version in an ancestor (or a
// composite `${a}.${b}` expression) cannot be switched that way: the script then changes
// nothing and exits 1 — `swappable: false` in tmp/current-munit.json says so up front, and
// Step 3c falls back to a packaging-only baseline instead.
//
// Usage:
//   node scripts/set_munit_version.mjs <version> [<project-dir>]
//   e.g. set_munit_version.mjs 3.7.6 .
//
// Output (stdout, every exit): JSON `{ version, edits[] }`; each edit is
// `{ file, status, reason?, ... }`. On every exit-1 path the failure is an `edits[]` entry
// with `status: 'error'` and a `reason`.
//
// Exit 0 when versions were written OR were already at the target (no-op) OR the app has
// no MUnit; exit 1 on bad arguments, a target below 3.x, a missing pom, an unswappable
// site, or a write error. A refusal writes nothing. Step 3c restores the pom itself when
// this exits 1.
import { argv, exit, stderr, stdout } from 'node:process';
import path from 'node:path';
import { applyMunitVersion } from '../lib/munit-swap.mjs';
import { collectMunitSites, majorOf, MUNIT_MIN_MAJOR_FOR_MAVEN_39 } from '../lib/munit-version.mjs';

const [version, rawProjectDir] = argv.slice(2);
const projectDir = rawProjectDir || '.';
const pomPath = path.join(projectDir, 'pom.xml');

const log = [];
function finish() {
  stdout.write(JSON.stringify({ version: version || null, edits: log }, null, 2) + '\n');
  // Only an `error` fails the swap; a `warn` is reported in the JSON but must not
  // send Step 3c to the packaging-only fallback (which drops the baseline tests).
  exit(log.some((e) => e.status === 'error') ? 1 : 0);
}
function refuse(reason, file = pomPath) {
  log.push({ file, status: 'error', reason });
  finish();
}

if (!version) {
  stderr.write(`Usage: ${path.basename(argv[1])} <version> [<project-dir>]\n`);
  stderr.write('  e.g. set_munit_version.mjs 3.7.6 .\n');
  refuse('no MUnit version argument given (usage: set_munit_version.mjs <version> [<project-dir>]) — nothing changed');
}
// The swap exists to leave an MUnit that runs on Maven 3.9.x; refuse a target that does not.
const major = majorOf(version);
if (major === null || major < MUNIT_MIN_MAJOR_FOR_MAVEN_39) {
  stderr.write(`MUnit ${version} cannot run on Maven 3.9.x (needs ${MUNIT_MIN_MAJOR_FOR_MAVEN_39}.x or later) — not changing the pom.\n`);
  refuse(`MUnit ${version} cannot run on Maven 3.9.x (needs ${MUNIT_MIN_MAJOR_FOR_MAVEN_39}.x or later) — nothing changed`);
}

const found = collectMunitSites(projectDir);
if (found.errors.length > 0) {
  for (const reason of found.errors) log.push({ file: pomPath, status: 'error', reason });
} else if (!found.munitPresent) {
  log.push({ file: pomPath, status: 'no-op', reason: 'no MUnit version declared in the pom or its local parent chain', changes: [] });
} else if (!found.swappable) {
  const blocked = found.sites.filter((x) => x.effective && !x.swappable);
  if (blocked.length === 0) {
    log.push({ file: pomPath, status: 'error', reason: 'MUnit is declared, but no version site is declared in the local poms (managed by a remote parent or BOM); nothing to switch' });
  }
  for (const s of blocked) {
    log.push({ file: s.pom, status: 'error', reason: `cannot switch ${s.artifactId}: ${s.reason}` });
  }
} else {
  applyMunitVersion(projectDir, version, log, found);
}
finish();
